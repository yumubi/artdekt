import crypto from 'node:crypto';

import type { DocumentQuestion } from '../../shared/document-questions';
import {
  type FeedbackConnection,
  type FeedbackQuestionInput,
  type FeedbackTask,
  MAX_QUESTION_ANSWER_LENGTH,
} from '../../shared/feedback';
import { matchesFeedbackArtifact } from './artifact';
import { assertAskOpen, draftOf, latestAsk, leftByOldSend, liveDraft, writeDraft } from './asks';
import { type FeedbackData, feedbackError, hash, type LocalQuestionSubmission } from './store';
import { enqueueTask } from './tasks';

interface QuestionWrite {
  answer: string;
  id: string;
  version: string;
}

function canWithdraw(task: FeedbackTask): boolean {
  return (
    !task.operation &&
    !task.questionResult &&
    (task.state === 'queued' || task.state === 'running' || task.state === 'needs_attention')
  );
}

function taskOf(data: FeedbackData, artifact: string, id: string, address?: string | null) {
  return data.tasks.find(
    (task) =>
      matchesFeedbackArtifact(task, artifact, address) &&
      task.questionId === id &&
      task.state !== 'cancelled',
  );
}

function activeLocalSubmission(
  data: FeedbackData,
  artifact: string,
  id: string,
  address?: string | null,
) {
  return data.localQuestions?.find(
    (row) =>
      row.state !== 'cancelled' &&
      row.input.definition.id === id &&
      matchesFeedbackArtifact(row, artifact, address),
  );
}

function questionItem(
  data: FeedbackData,
  artifact: string,
  definition: DocumentQuestion,
  address?: string | null,
): FeedbackQuestionInput {
  const draft = draftOf(data, artifact, definition.id, address);
  const task = taskOf(data, artifact, definition.id, address);
  const local = activeLocalSubmission(data, artifact, definition.id, address);
  // A page submission waiting on an agent, then a draft, then a settled page submission, then an
  // answer sent the old way, one question at a time.
  const ask = latestAsk(data, artifact, definition.id, address);
  // A draft the old send left behind shows as that send, as it did before.
  const ownDraft = draft && !leftByOldSend(data, artifact, draft, address) ? draft : undefined;
  const shown =
    ask && (!ask.entry.note || !ownDraft?.answer)
      ? { answer: ask.entry.answer, definition: ask.entry.definition, by: ask.entry.answeredBy }
      : ownDraft?.answer !== undefined
        ? { answer: ownDraft.answer, definition: ownDraft.definition, by: ownDraft.by }
        : (task?.questionContext ?? local?.input ?? draft);
  const fromDraft = !!liveDraft(data, artifact, definition, address) && !(ask && !ask.entry.note);
  const saved = shown;
  const answer = saved?.answer;
  const by = shown && 'by' in shown ? shown.by : undefined;
  const previousDefinition =
    answer !== undefined && saved && hash(saved.definition) !== hash(definition)
      ? saved.definition
      : undefined;
  return {
    id: definition.id,
    definition,
    version: hash({
      definition,
      draftVersion: draft?.version ?? null,
      ...(ask ? { ask: [ask.submission.id, ask.entry.note?.at ?? null] } : {}),
      ...(address ? { address } : {}),
    }),
    ...(answer !== undefined ? { answer } : {}),
    ...(answer !== undefined && by ? { by } : {}),
    ...(fromDraft ? { draft: true as const } : {}),
    ...(previousDefinition ? { previousDefinition } : {}),
    ...(ask && (!ask.entry.note || !draft?.answer)
      ? {
          submission: {
            id: ask.submission.id,
            state: ask.entry.note ? ('settled' as const) : ('submitted' as const),
            ...(ask.entry.note ? { note: ask.entry.note } : {}),
          },
        }
      : {}),
    ...(local && local.state !== 'cancelled'
      ? {
          localSubmission: {
            id: local.id,
            state: local.state,
            withdrawable: canWithdrawLocalQuestion(local),
          },
        }
      : {}),
    ...(task
      ? {
          task: {
            id: task.id,
            state: task.state,
            withdrawable: canWithdraw(task),
            ...(task.questionResult ? { reply: task.questionResult.reply } : {}),
          },
        }
      : {}),
  };
}

export function questionItems(
  data: FeedbackData,
  artifact: string,
  definitions: readonly DocumentQuestion[],
  address?: string | null,
): FeedbackQuestionInput[] {
  return definitions.map((definition) => questionItem(data, artifact, definition, address));
}

function writableQuestion(
  data: FeedbackData,
  artifact: string,
  definitions: readonly DocumentQuestion[],
  input: QuestionWrite,
  address?: string | null,
  legacy = false,
): DocumentQuestion {
  assertAskOpen(data, artifact, input.id, address);
  // Answers sent the old way no longer lock a question for drafting; they still stop a second
  // old-style send of the same question.
  if (
    legacy &&
    (taskOf(data, artifact, input.id, address) ||
      activeLocalSubmission(data, artifact, input.id, address))
  )
    feedbackError('question_already_submitted');
  const definition = definitions.find(({ id }) => id === input.id);
  if (!definition || questionItem(data, artifact, definition, address).version !== input.version)
    return feedbackError('feedback_changed');
  return definition;
}

function answerText(value: unknown): string {
  if (typeof value !== 'string') return feedbackError('invalid_question_answer', undefined, 400);
  const answer = value.trim();
  if (answer.length > MAX_QUESTION_ANSWER_LENGTH)
    return feedbackError('invalid_question_answer', undefined, 400);
  return answer;
}

function checkOption(definition: DocumentQuestion, answer: string) {
  if (answer && definition.options && !definition.options.some(({ id }) => id === answer))
    feedbackError('invalid_question_answer', undefined, 400);
}

export function saveQuestionDraft(
  data: FeedbackData,
  artifact: string,
  definitions: readonly DocumentQuestion[],
  input: QuestionWrite,
  address?: string | null,
): FeedbackQuestionInput {
  const definition = writableQuestion(data, artifact, definitions, input, address);
  const answer = answerText(input.answer);
  checkOption(definition, answer);
  writeDraft(data, artifact, definition, answer, address, { kind: 'human' });
  return questionItem(data, artifact, definition, address);
}

function submissionHash(
  destination: { connectionId: string } | { recipient: string },
  artifact: string,
  input: QuestionWrite,
) {
  return hash({
    ...destination,
    artifact,
    question: { id: input.id, version: input.version, answer: answerText(input.answer) },
  });
}

export function replayQuestionSubmission(
  data: FeedbackData,
  connection: FeedbackConnection,
  artifact: string,
  key: string,
  input: QuestionWrite,
  address?: string | null,
): FeedbackTask | undefined {
  if (data.localQuestions?.some((row) => row.submissionKey === key))
    feedbackError('idempotency_conflict');
  const previous = data.tasks.find((task) => task.submissionKey === key);
  if (!previous) return;
  if (
    !matchesFeedbackArtifact(previous, artifact, address) ||
    previous.submissionHash !== submissionHash({ connectionId: connection.id }, artifact, input)
  )
    feedbackError('idempotency_conflict');
  return previous;
}

export function submitQuestion(
  data: FeedbackData,
  connection: FeedbackConnection,
  artifact: string,
  key: string,
  input: QuestionWrite,
  definitions: readonly DocumentQuestion[],
  revision: string,
  now: number,
  address?: string | null,
): FeedbackTask {
  if (!connection.artifacts.includes(artifact)) feedbackError('connection_unavailable');
  const replay = replayQuestionSubmission(data, connection, artifact, key, input, address);
  if (replay) return replay;
  const { definition, answer } = prepareSubmission(data, artifact, definitions, input, address);
  const task = enqueueTask(
    data,
    connection,
    artifact,
    key,
    submissionHash({ connectionId: connection.id }, artifact, input),
    [],
    revision,
    now,
  );
  if (address) task.artifactAddress = address;
  task.questionId = definition.id;
  task.questionContext = { definition: structuredClone(definition), answer };
  return task;
}

function prepareSubmission(
  data: FeedbackData,
  artifact: string,
  definitions: readonly DocumentQuestion[],
  input: QuestionWrite,
  address?: string | null,
) {
  const definition = writableQuestion(data, artifact, definitions, input, address, true);
  const answer = answerText(input.answer);
  if (!answer) feedbackError('invalid_question_answer', undefined, 400);
  checkOption(definition, answer);
  writeDraft(data, artifact, definition, answer, address);
  return { definition, answer };
}

interface LocalQuestionTarget {
  address: string;
  artifact: string;
  recipient: string;
}

export function replayLocalQuestion(
  data: FeedbackData,
  target: LocalQuestionTarget,
  key: string,
  input: QuestionWrite,
): LocalQuestionSubmission | undefined {
  if (data.tasks.some((task) => task.submissionKey === key)) feedbackError('idempotency_conflict');
  const previous = data.localQuestions?.find((row) => row.submissionKey === key);
  if (
    previous &&
    (!matchesFeedbackArtifact(previous, target.artifact, target.address) ||
      previous.submissionHash !==
        submissionHash({ recipient: target.recipient }, target.artifact, input))
  )
    feedbackError('idempotency_conflict');
  return previous;
}

export function submitLocalQuestion(
  data: FeedbackData,
  target: LocalQuestionTarget,
  key: string,
  input: QuestionWrite,
  definitions: readonly DocumentQuestion[],
  revision: string,
): LocalQuestionSubmission {
  const replay = replayLocalQuestion(data, target, key, input);
  if (replay) return replay;
  const { artifact, address, recipient } = target;
  if (definitions.find((item) => item.id === input.id)?.approve)
    feedbackError('invalid_question_action', undefined, 400);
  const question = prepareSubmission(data, artifact, definitions, input, address);
  const submission: LocalQuestionSubmission = {
    artifact,
    artifactAddress: address,
    recipient,
    revision,
    id: crypto.randomUUID(),
    input: structuredClone(question),
    state: 'queued',
    submissionKey: key,
    submissionHash: submissionHash({ recipient }, artifact, input),
  };
  (data.localQuestions ??= []).push(submission);
  return submission;
}

function canWithdrawLocalQuestion(row: LocalQuestionSubmission) {
  return row.state === 'queued' && (row.offer?.until ?? 0) <= Date.now();
}

export function withdrawLocalQuestion(
  data: FeedbackData,
  artifact: string,
  address: string,
  id: string,
): void {
  const submission = data.localQuestions?.find(
    (row) => row.id === id && matchesFeedbackArtifact(row, artifact, address),
  );
  if (!submission || (submission.state !== 'cancelled' && !canWithdrawLocalQuestion(submission)))
    return feedbackError('invalid_task_transition');
  submission.state = 'cancelled';
}

export function withdrawQuestion(task: FeedbackTask, now: number): void {
  if (task.questionId === undefined) feedbackError('invalid_task_transition');
  if (task.state === 'cancelled') return;
  if (!canWithdraw(task)) feedbackError('invalid_task_transition');
  task.state = 'cancelled';
  task.attempt++;
  task.updatedAt = now;
}
