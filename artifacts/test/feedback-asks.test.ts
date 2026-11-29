import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, expect, test } from 'vitest';

import {
  answerAsk,
  askStates,
  askSummary,
  noteAsk,
  submitAsks,
  withdrawAsks,
} from '../src/server/feedback/asks';
import {
  questionItems,
  saveQuestionDraft,
  submitLocalQuestion,
} from '../src/server/feedback/questions';
import { feedbackStore } from '../src/server/feedback/store';
import type { DocumentQuestion } from '../src/shared/document-questions';
import type { AskActor } from '../src/shared/feedback';

const artifact = 'document/plan';
const address = 'A'.repeat(21);
const revision = 'sha256:' + 'd'.repeat(64);
const cadence: DocumentQuestion = {
  id: 'cadence',
  prompt: 'How often do we release?',
  options: [
    { id: 'weekly', label: 'Weekly' },
    { id: 'monthly', label: 'Monthly' },
  ],
};
const notes: DocumentQuestion = { id: 'notes', prompt: 'Anything before launch?' };
const approve: DocumentQuestion = {
  id: 'ship',
  prompt: 'Ship this design?',
  options: [
    { id: 'yes', label: 'Approve' },
    { id: 'no', label: 'Request changes' },
  ],
  approve: 'yes',
};
const all = [cadence, notes, approve];
const human: AskActor = { kind: 'human' };
const claude: AskActor = { kind: 'agent', name: 'Claude Code', session: 'claude:abc' };
const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true });
});

function fixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'feedback-asks-'));
  homes.push(home);
  const store = feedbackStore(home, 'a'.repeat(32));
  return { store, data: store.load() };
}

/** Feedback errors carry their code apart from a readable message. */
const code = (value: string) => expect.objectContaining({ code: value });

const stateOf = (states: ReturnType<typeof askStates>, id: string) =>
  states.find((state) => state.id === id);

test('a page is answered, submitted as one, locked, settled by a note and reopened by a new answer', () => {
  const { store, data } = fixture();
  expect(askStates(data, artifact, all, address).map(({ id, state }) => [id, state])).toEqual([
    ['cadence', 'unanswered'],
    ['notes', 'unanswered'],
    ['ship', 'unanswered'],
  ]);
  answerAsk(data, artifact, all, { id: 'cadence', answer: 'monthly', by: claude }, address);
  answerAsk(
    data,
    artifact,
    all,
    { id: 'notes', answer: 'Run a week in staging', by: human },
    address,
  );
  expect(stateOf(askStates(data, artifact, all, address), 'cadence')).toMatchObject({
    state: 'draft',
    answer: 'monthly',
    answeredBy: claude,
  });

  const submission = submitAsks(data, artifact, all, { revision, by: claude, now: 10 }, address);
  expect(submission).toMatchObject({
    artifact,
    artifactAddress: address,
    revision,
    state: 'submitted',
    submittedAt: 10,
    submittedBy: claude,
    answers: [
      { definition: cadence, answer: 'monthly', answeredBy: claude },
      { definition: notes, answer: 'Run a week in staging', answeredBy: human },
    ],
  });
  store.save(data, () => {});
  const reloaded = store.load();
  expect(stateOf(askStates(reloaded, artifact, all, address), 'cadence')).toMatchObject({
    state: 'submitted',
    answer: 'monthly',
    submission: submission.id,
  });
  expect(() =>
    answerAsk(reloaded, artifact, all, { id: 'cadence', answer: 'weekly', by: human }, address),
  ).toThrow(code('ask_already_submitted'));
  expect(() =>
    saveQuestionDraft(
      reloaded,
      artifact,
      all,
      { ...questionItems(reloaded, artifact, all, address)[0]!, answer: 'weekly' },
      address,
    ),
  ).toThrow(code('ask_already_submitted'));
  expect(() =>
    submitAsks(reloaded, artifact, all, { revision, by: human, now: 11 }, address),
  ).toThrow(code('asks_nothing_to_submit'));

  const settled = noteAsk(
    reloaded,
    artifact,
    all,
    { id: 'cadence', text: 'Release is monthly now', by: claude, now: 12 },
    address,
  );
  expect(settled).toMatchObject({
    state: 'settled',
    note: { text: 'Release is monthly now', by: claude, at: 12 },
  });
  expect(() =>
    noteAsk(reloaded, artifact, all, { id: 'cadence', text: 'again', by: human, now: 13 }, address),
  ).toThrow(code('ask_settled'));
  expect(() =>
    noteAsk(reloaded, artifact, all, { id: 'ship', text: 'x', by: claude, now: 13 }, address),
  ).toThrow(code('ask_approval_only'));
  expect(() => withdrawAsks(reloaded, artifact, address)).toThrow(code('asks_not_withdrawable'));

  answerAsk(reloaded, artifact, all, { id: 'cadence', answer: 'weekly', by: human }, address);
  expect(stateOf(askStates(reloaded, artifact, all, address), 'cadence')).toMatchObject({
    state: 'draft',
    answer: 'weekly',
    answeredBy: human,
  });
  expect(stateOf(askStates(reloaded, artifact, all, address), 'notes')?.state).toBe('submitted');
});

test('a withdrawn page returns its answers to drafts', () => {
  const { data } = fixture();
  answerAsk(data, artifact, all, { id: 'notes', answer: 'Later', by: human }, address);
  expect(() => withdrawAsks(data, artifact, address)).toThrow(code('asks_not_withdrawable'));
  const submission = submitAsks(data, artifact, all, { revision, by: human, now: 1 }, address);
  expect(withdrawAsks(data, artifact, address)).toMatchObject({
    id: submission.id,
    state: 'withdrawn',
  });
  expect(stateOf(askStates(data, artifact, all, address), 'notes')).toMatchObject({
    state: 'draft',
    answer: 'Later',
    answeredBy: human,
  });
  expect(() =>
    noteAsk(data, artifact, all, { id: 'notes', text: 'done', by: claude, now: 2 }, address),
  ).toThrow(code('ask_not_submitted'));
});

test('only plain questions take answers, and option questions take an option id', () => {
  const { data } = fixture();
  expect(() =>
    answerAsk(data, artifact, all, { id: 'ship', answer: 'yes', by: claude }, address),
  ).toThrow(code('ask_approval_only'));
  expect(() =>
    answerAsk(data, artifact, all, { id: 'cadence', answer: 'Monthly', by: claude }, address),
  ).toThrow(code('invalid_question_answer'));
  expect(() =>
    answerAsk(data, artifact, all, { id: 'missing', answer: 'x', by: claude }, address),
  ).toThrow(code('ask_not_found'));
  answerAsk(data, artifact, all, { id: 'cadence', answer: 'weekly', by: claude }, address);
  answerAsk(data, artifact, all, { id: 'cadence', answer: '', by: claude }, address);
  expect(stateOf(askStates(data, artifact, all, address), 'cadence')?.state).toBe('unanswered');
});

test('a submitted answer whose question changed or left the document is still there to settle', () => {
  const { data } = fixture();
  answerAsk(data, artifact, all, { id: 'cadence', answer: 'monthly', by: human }, address);
  answerAsk(data, artifact, all, { id: 'notes', answer: 'Later', by: human }, address);
  submitAsks(data, artifact, all, { revision, by: human, now: 1 }, address);
  const reworded = { ...cadence, prompt: 'Release cadence?' };
  const states = askStates(data, artifact, [reworded], address);
  expect(stateOf(states, 'cadence')).toMatchObject({ state: 'submitted', changed: cadence });
  expect(stateOf(states, 'notes')).toMatchObject({
    state: 'submitted',
    removed: true,
    definition: notes,
  });
  expect(
    noteAsk(
      data,
      artifact,
      [reworded],
      { id: 'notes', text: 'Dropped', by: claude, now: 2 },
      address,
    ).state,
  ).toBe('settled');
});

test('a question sent the old way can be answered again', () => {
  const { store, data } = fixture();
  const target = { artifact, address, recipient: 'c'.repeat(43) };
  const initial = questionItems(data, artifact, all, address)[1]!;
  submitLocalQuestion(data, target, 'local', { ...initial, answer: 'Old answer' }, all, revision);
  store.save(data, () => {});
  const reloaded = store.load();
  answerAsk(reloaded, artifact, all, { id: 'notes', answer: 'New answer', by: human }, address);
  expect(questionItems(reloaded, artifact, all, address)[1]).toMatchObject({
    answer: 'New answer',
    by: human,
  });
  submitAsks(reloaded, artifact, all, { revision, by: human, now: 1 }, address);
  store.save(reloaded, () => {});
  expect(stateOf(askStates(store.load(), artifact, all, address), 'notes')?.state).toBe(
    'submitted',
  );
});

test('the store rejects a malformed page submission', () => {
  const { store, data } = fixture();
  answerAsk(data, artifact, all, { id: 'notes', answer: 'Later', by: human }, address);
  const submission = submitAsks(data, artifact, all, { revision, by: human, now: 1 }, address);
  store.save(data, () => {});
  expect(store.load().askSubmissions).toHaveLength(1);
  (submission as { state: string }).state = 'lost';
  expect(() => store.save(data, () => {})).toThrow(code('feedback_store_corrupt'));
  (submission as { state: string }).state = 'submitted';
  submission.answers[0]!.answer = '';
  expect(() => store.save(data, () => {})).toThrow(code('feedback_store_corrupt'));
});

test('an answer sent the old way is not a draft the page would submit again', () => {
  const { store, data } = fixture();
  const target = { artifact, address, recipient: 'c'.repeat(43) };
  const initial = questionItems(data, artifact, all, address)[1]!;
  submitLocalQuestion(data, target, 'local', { ...initial, answer: 'Old answer' }, all, revision);
  store.save(data, () => {});
  const reloaded = store.load();
  expect(stateOf(askStates(reloaded, artifact, all, address), 'notes')?.state).toBe('unanswered');
  expect(askSummary(reloaded, artifact, all, address).draft).toBe(0);
  expect(questionItems(reloaded, artifact, all, address)[1]).not.toHaveProperty('draft');
  expect(() =>
    submitAsks(reloaded, artifact, all, { revision, by: human, now: 1 }, address),
  ).toThrow(code('asks_nothing_to_submit'));
});

test('a draft for a question since reworded or stripped of its option waits for a new answer', () => {
  const { data } = fixture();
  answerAsk(data, artifact, all, { id: 'notes', answer: 'Later', by: human }, address);
  answerAsk(data, artifact, all, { id: 'cadence', answer: 'weekly', by: human }, address);
  const reworded = { ...notes, prompt: 'Anything at all before launch?' };
  const noWeekly = {
    ...cadence,
    options: [
      { id: 'monthly', label: 'Monthly' },
      { id: 'yearly', label: 'Yearly' },
    ],
  };
  const current = [noWeekly, reworded];
  expect(askStates(data, artifact, current, address).map(({ state }) => state)).toEqual([
    'unanswered',
    'unanswered',
  ]);
  expect(askSummary(data, artifact, current, address).draft).toBe(0);
  expect(questionItems(data, artifact, current, address).map((item) => item.draft)).toEqual([
    undefined,
    undefined,
  ]);
  expect(() =>
    submitAsks(data, artifact, current, { revision, by: human, now: 1 }, address),
  ).toThrow(code('asks_nothing_to_submit'));
});
