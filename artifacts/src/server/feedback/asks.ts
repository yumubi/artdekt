import crypto from 'node:crypto';

import type { DocumentQuestion } from '../../shared/document-questions';
import { type AskActor, type AskNote, MAX_QUESTION_ANSWER_LENGTH } from '../../shared/feedback';
import { matchesFeedbackArtifact } from './artifact';
import {
  type AskSubmission,
  type FeedbackData,
  feedbackError,
  hash,
  type QuestionDraft,
} from './store';

/** Where one ask stands on its page: the answer it shows, who wrote it, and the submission holding it. */
export interface AskState {
  answer?: string;
  answeredBy?: AskActor;
  /** The question as submitted, when the document has reworded it since. */
  changed?: DocumentQuestion;
  definition: DocumentQuestion;
  id: string;
  note?: AskNote;
  /** The question left the document after its answer was submitted. */
  removed?: true;
  state: 'unanswered' | 'draft' | 'submitted' | 'settled';
  submission?: string;
}

type Entry = AskSubmission['answers'][number];

export function draftOf(data: FeedbackData, artifact: string, id: string, address?: string | null) {
  return data.questionDrafts?.find(
    (draft) => matchesFeedbackArtifact(draft, artifact, address) && draft.definition.id === id,
  );
}

/** The old one-question send left its answer behind as a draft with no author. */
export function leftByOldSend(
  data: FeedbackData,
  artifact: string,
  draft: QuestionDraft,
  address?: string | null,
) {
  const id = draft.definition.id;
  return (
    !draft.by &&
    (data.tasks.some(
      (task) =>
        task.questionId === id &&
        task.state !== 'cancelled' &&
        matchesFeedbackArtifact(task, artifact, address),
    ) ||
      !!data.localQuestions?.some(
        (row) =>
          row.state !== 'cancelled' &&
          row.input.definition.id === id &&
          matchesFeedbackArtifact(row, artifact, address),
      ))
  );
}

/**
 * A draft the next page submission takes: answered for the question as it reads now, with an
 * answer that is still one of its options, and not an answer already sent the old way.
 */
export function liveDraft(
  data: FeedbackData,
  artifact: string,
  definition: DocumentQuestion,
  address?: string | null,
) {
  const draft = draftOf(data, artifact, definition.id, address);
  if (
    !draft?.answer ||
    hash(draft.definition) !== hash(definition) ||
    (definition.options && !definition.options.some(({ id }) => id === draft.answer)) ||
    leftByOldSend(data, artifact, draft, address)
  )
    return undefined;
  return draft;
}

export function writeDraft(
  data: FeedbackData,
  artifact: string,
  definition: DocumentQuestion,
  answer: string,
  address?: string | null,
  by?: AskActor,
) {
  const draft: QuestionDraft = {
    artifact,
    ...(address ? { artifactAddress: address } : {}),
    definition: structuredClone(definition),
    ...(answer ? { answer } : {}),
    ...(answer && by ? { by } : {}),
    version: crypto.randomUUID(),
  };
  const drafts = (data.questionDrafts ??= []);
  const index = drafts.findIndex(
    (row) => matchesFeedbackArtifact(row, artifact, address) && row.definition.id === definition.id,
  );
  if (index === -1) drafts.push(draft);
  else drafts[index] = draft;
}

function removeDraft(data: FeedbackData, artifact: string, id: string, address?: string | null) {
  data.questionDrafts = data.questionDrafts?.filter(
    (draft) => !(matchesFeedbackArtifact(draft, artifact, address) && draft.definition.id === id),
  );
}

/** The latest submitted (not withdrawn) answer for one ask on this page. */
export function latestAsk(
  data: FeedbackData,
  artifact: string,
  id: string,
  address?: string | null,
): { submission: AskSubmission; entry: Entry } | undefined {
  const rows = data.askSubmissions ?? [];
  for (let i = rows.length - 1; i >= 0; i--) {
    const submission = rows[i]!;
    if (submission.state !== 'submitted' || !matchesFeedbackArtifact(submission, artifact, address))
      continue;
    const entry = submission.answers.find((answer) => answer.definition.id === id);
    if (entry) return { submission, entry };
  }
  return undefined;
}

/** A submitted answer nobody has settled yet keeps the ask closed to new answers. */
export function assertAskOpen(
  data: FeedbackData,
  artifact: string,
  id: string,
  address?: string | null,
) {
  const latest = latestAsk(data, artifact, id, address);
  if (latest && !latest.entry.note) feedbackError('ask_already_submitted');
}

function stateOf(
  data: FeedbackData,
  artifact: string,
  definition: DocumentQuestion,
  address?: string | null,
): AskState {
  const latest = latestAsk(data, artifact, definition.id, address);
  const draft = liveDraft(data, artifact, definition, address);
  const base = { id: definition.id, definition };
  if (latest && !latest.entry.note) return fromEntry(base, latest, definition, 'submitted');
  if (draft?.answer)
    return {
      ...base,
      state: 'draft',
      answer: draft.answer,
      ...(draft.by ? { answeredBy: draft.by } : {}),
    };
  if (latest) return fromEntry(base, latest, definition, 'settled');
  return { ...base, state: 'unanswered' };
}

function fromEntry(
  base: { id: string; definition: DocumentQuestion },
  { submission, entry }: { submission: AskSubmission; entry: Entry },
  current: DocumentQuestion | null,
  state: 'submitted' | 'settled',
): AskState {
  return {
    ...base,
    state,
    answer: entry.answer,
    answeredBy: entry.answeredBy,
    submission: submission.id,
    ...(entry.note ? { note: entry.note } : {}),
    ...(current && hash(current) !== hash(entry.definition) ? { changed: entry.definition } : {}),
    ...(current ? {} : { removed: true as const }),
  };
}

/**
 * Every plain ask in the document, then any submitted answer still waiting
 * whose question has since left the document.
 */
export function askStates(
  data: FeedbackData,
  artifact: string,
  definitions: readonly DocumentQuestion[],
  address?: string | null,
): AskState[] {
  const states = definitions.map((definition) => stateOf(data, artifact, definition, address));
  const present = new Set(definitions.map(({ id }) => id));
  const orphans = new Set<string>();
  for (const submission of data.askSubmissions ?? [])
    if (submission.state === 'submitted' && matchesFeedbackArtifact(submission, artifact, address))
      for (const entry of submission.answers)
        if (!present.has(entry.definition.id)) orphans.add(entry.definition.id);
  for (const id of orphans) {
    const latest = latestAsk(data, artifact, id, address)!;
    if (latest.entry.note) continue;
    states.push(fromEntry({ id, definition: latest.entry.definition }, latest, null, 'submitted'));
  }
  return states;
}

function plainAsk(definitions: readonly DocumentQuestion[], id: string) {
  const definition = definitions.find((item) => item.id === id);
  if (!definition) return feedbackError('ask_not_found', `No ask ${id} in this document`, 404);
  if (definition.approve)
    feedbackError('ask_approval_only', 'This ask needs the human to decide on the page', 400);
  return definition;
}

/** Write or clear (empty answer) one ask's draft, naming who wrote it. */
export function answerAsk(
  data: FeedbackData,
  artifact: string,
  definitions: readonly DocumentQuestion[],
  input: { id: string; answer: string; by: AskActor },
  address?: string | null,
): AskState {
  const definition = plainAsk(definitions, input.id);
  assertAskOpen(data, artifact, definition.id, address);
  const answer = input.answer.trim();
  if (
    answer.length > MAX_QUESTION_ANSWER_LENGTH ||
    (answer && definition.options && !definition.options.some(({ id }) => id === answer))
  )
    feedbackError('invalid_question_answer', undefined, 400);
  writeDraft(data, artifact, definition, answer, address, input.by);
  return stateOf(data, artifact, definition, address);
}

/** Submit every answered plain ask on the page as one record; their drafts move into it. */
export function submitAsks(
  data: FeedbackData,
  artifact: string,
  definitions: readonly DocumentQuestion[],
  input: { revision: string; by: AskActor; now: number },
  address?: string | null,
): AskSubmission {
  const answers: Entry[] = [];
  for (const definition of definitions) {
    if (definition.approve) continue;
    const state = stateOf(data, artifact, definition, address);
    if (state.state !== 'draft' || !state.answer) continue;
    answers.push({
      definition: structuredClone(definition),
      answer: state.answer,
      answeredBy: state.answeredBy ?? { kind: 'human' },
    });
  }
  if (!answers.length)
    return feedbackError('asks_nothing_to_submit', 'No answered asks to submit', 400);
  const submission: AskSubmission = {
    id: crypto.randomUUID(),
    artifact,
    ...(address ? { artifactAddress: address } : {}),
    revision: input.revision,
    state: 'submitted',
    submittedAt: input.now,
    submittedBy: input.by,
    answers,
  };
  for (const entry of answers) removeDraft(data, artifact, entry.definition.id, address);
  (data.askSubmissions ??= []).push(submission);
  return submission;
}

/** Withdraw the page's latest submission while nothing in it is settled; its answers become drafts again. */
export function withdrawAsks(
  data: FeedbackData,
  artifact: string,
  address?: string | null,
): AskSubmission {
  const submission = (data.askSubmissions ?? [])
    .filter((row) => row.state === 'submitted' && matchesFeedbackArtifact(row, artifact, address))
    .at(-1);
  if (!submission || submission.answers.some((entry) => entry.note))
    return feedbackError('asks_not_withdrawable', 'Nothing on this page can be withdrawn', 409);
  submission.state = 'withdrawn';
  for (const entry of submission.answers)
    writeDraft(data, artifact, entry.definition, entry.answer, address, entry.answeredBy);
  return submission;
}

/** Settle one submitted answer with what changed; a settled answer is never settled twice. */
export function noteAsk(
  data: FeedbackData,
  artifact: string,
  definitions: readonly DocumentQuestion[],
  input: { id: string; text: string; by: AskActor; now: number },
  address?: string | null,
): AskState {
  if (definitions.find((item) => item.id === input.id)?.approve)
    feedbackError('ask_approval_only', 'This ask needs the human to decide on the page', 400);
  const text = input.text.trim();
  if (!text || text.length > MAX_QUESTION_ANSWER_LENGTH)
    feedbackError('invalid_ask_note', undefined, 400);
  const latest = latestAsk(data, artifact, input.id, address);
  if (!latest) return feedbackError('ask_not_submitted', `Ask ${input.id} has no submitted answer`);
  if (latest.entry.note) {
    const { by, text: existing } = latest.entry.note;
    return feedbackError(
      'ask_settled',
      `Ask ${input.id} is already settled by ${by.kind === 'agent' ? by.name : 'the human'}: ${existing}`,
    );
  }
  latest.entry.note = { text, by: input.by, at: input.now };
  const definition = definitions.find((item) => item.id === input.id);
  return definition
    ? stateOf(data, artifact, definition, address)
    : fromEntry({ id: input.id, definition: latest.entry.definition }, latest, null, 'settled');
}

/** Counts the page shows on its submit bar and the terminal shows in its summary. */
export function askSummary(
  data: FeedbackData,
  artifact: string,
  definitions: readonly DocumentQuestion[],
  address?: string | null,
) {
  const states = askStates(
    data,
    artifact,
    definitions.filter((definition) => !definition.approve),
    address,
  );
  const count = (state: AskState['state']) => states.filter((row) => row.state === state).length;
  const latest = (data.askSubmissions ?? [])
    .filter((row) => row.state === 'submitted' && matchesFeedbackArtifact(row, artifact, address))
    .at(-1);
  return {
    draft: count('draft'),
    submitted: count('submitted'),
    settled: count('settled'),
    withdrawable: !!latest && !latest.answers.some((entry) => entry.note),
  };
}
