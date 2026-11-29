// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { DocumentQuestion } from '../src/shared/document-questions';
import type { FeedbackQuestionInput } from '../src/shared/feedback';
import { DocumentQuestionCard } from '../src/viewer/document/DocumentQuestionCard';
import { DocumentQuestions } from '../src/viewer/document/DocumentQuestions';
import { FeedbackProvider } from '../src/viewer/feedback/FeedbackProvider';
import { feedbackApi } from '../src/viewer/feedback/localApi';

vi.mock('@stylexjs/stylex', () => ({ create: (value: unknown) => value, props: () => ({}) }));
vi.mock('@lobehub/ui/stylex/cssVar.stylex', () => ({ cssVar: {} }));
vi.mock('../src/viewer/tokens.stylex', () => ({ brand: {}, color: {} }));

const first: DocumentQuestion = {
  id: 'direction',
  prompt: 'Original direction?',
  options: [
    { id: 'one', label: 'Original choice' },
    { id: 'two', label: 'Another choice' },
  ],
};
const updated: DocumentQuestion = {
  ...first,
  prompt: 'New direction?',
  options: [{ id: 'one', label: 'Replacement choice' }, first.options![1]!],
};

const approvalQuestion: DocumentQuestion = {
  ...updated,
  approve: 'one',
  recommended: 'one',
};

let root: Root;
let visibleVersion: string;
const getViewVersion = () => visibleVersion;
const getAssetsRevision = () => 'loaded-assets';
let snapshot: FeedbackQuestionInput;
let asks: { draft: number; submitted: number; settled: number; withdrawable: boolean };
const fetchMock = vi.fn((..._args: Parameters<typeof fetch>) =>
  Promise.resolve(
    Response.json({
      items: [snapshot],
      asks,
      connections: [{ id: 'agent', displayName: 'Agent', enabled: true, authorized: true }],
    }),
  ),
);
const render = (definition: DocumentQuestion, artifact: string | null = 'document/test') =>
  act(async () => {
    root.render(
      <FeedbackProvider createApi={feedbackApi}>
        <DocumentQuestions
          artifact={artifact}
          getAssetsRevision={getAssetsRevision}
          getViewVersion={getViewVersion}
        >
          <DocumentQuestionCard definition={definition} />
        </DocumentQuestions>
      </FeedbackProvider>,
    );
  });
const firstRadio = () => document.querySelector<HTMLInputElement>('input[type=radio]')!;
const submit = () => document.querySelector<HTMLButtonElement>('[data-ask-bar] button')!;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockClear();
  visibleVersion = 'first-view';
  root = createRoot(document.body.appendChild(document.createElement('div')));
  snapshot = { id: updated.id, definition: updated, version: 'new', answer: 'one', draft: true };
  asks = { draft: 1, submitted: 0, settled: 0, withdrawable: false };
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

test('a newer feedback snapshot cannot submit an answer against the older visible question', async () => {
  await render(first);
  expect(document.body.textContent).toContain(first.prompt);
  expect(firstRadio().disabled).toBe(true);
  expect(submit().disabled).toBe(true);
  await act(async () => submit().click());
  expect(fetchMock).toHaveBeenCalledTimes(1);

  await render(updated);
  expect(firstRadio().disabled).toBe(false);
  expect(submit().disabled).toBe(false);
});

test('an earlier answer is labelled from its own question and does not select a reused option', async () => {
  snapshot.previousDefinition = first;
  await render(updated);
  expect(document.body.textContent).toContain('Original choice');
  expect(firstRadio().checked).toBe(false);
});

test('the page submits every saved answer at once and no card sends its own', async () => {
  await render(updated);
  expect(document.querySelectorAll('section button')).toHaveLength(1);
  expect(submit().textContent).toBe('Submit all answers (1)');
  fetchMock.mockResolvedValueOnce(
    Response.json({
      items: [{ ...snapshot, draft: undefined, submission: { id: 's1', state: 'submitted' } }],
      asks: { draft: 0, submitted: 1, settled: 0, withdrawable: true },
    }),
  );
  await act(async () => submit().click());
  expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({
    method: 'POST',
    body: JSON.stringify({ action: 'submit-page', versions: { direction: 'new' } }),
  });
  expect(document.querySelector('[data-ask-bar]')?.textContent).toContain('Submitted');
  expect(firstRadio().disabled).toBe(true);
  const withdraw = document.querySelector<HTMLButtonElement>('[data-ask-bar] button')!;
  expect(withdraw.textContent).toBe('Withdraw submission');
  fetchMock.mockResolvedValueOnce(Response.json({ items: [snapshot], asks }));
  await act(async () => withdraw.click());
  expect(fetchMock.mock.calls[2]?.[1]).toMatchObject({
    body: JSON.stringify({ action: 'withdraw-page' }),
  });
});

test('an unsaved edit holds the page submission until it is saved', async () => {
  snapshot = { ...snapshot, definition: { id: 'notes', prompt: 'Anything else?' }, id: 'notes' };
  await render({ id: 'notes', prompt: 'Anything else?' });
  const box = document.querySelector<HTMLTextAreaElement>('textarea')!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    setter.call(box, 'New words');
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(submit().disabled).toBe(true);
  expect(document.querySelector('[data-ask-bar]')?.textContent).toContain('Save the answer');
});

test('an answer shows which agent recorded it and how the agent settled it', async () => {
  snapshot = {
    ...snapshot,
    draft: undefined,
    by: { kind: 'agent', name: 'Claude Code' },
    submission: {
      id: 's1',
      state: 'settled',
      note: { text: 'Release is monthly now', by: { kind: 'agent', name: 'Codex' }, at: 1 },
    },
  };
  asks = { draft: 0, submitted: 0, settled: 1, withdrawable: false };
  await render(updated);
  const text = document.querySelector('section')!.textContent;
  expect(text).toContain('↳ Recorded by Claude Code');
  expect(text).toContain('↳ Codex: Release is monthly now');
  expect(document.querySelector('[data-ask-bar]')).toBeNull();
});

function approvalSnapshot(): FeedbackQuestionInput {
  return {
    id: approvalQuestion.id,
    definition: approvalQuestion,
    version: 'approval-version',
    approval: {
      state: 'pending',
      currentAssetsRevision: 'loaded-assets',
      currentRevision: 'document-revision',
    },
  };
}

test.each(['one', 'two'])('records the explicitly chosen approval option %s', async (choice) => {
  snapshot = approvalSnapshot();
  fetchMock.mockResolvedValueOnce(Response.json({ items: [snapshot], connections: [] }));
  fetchMock.mockResolvedValueOnce(
    Response.json({
      item: {
        ...snapshot,
        approval: {
          ...snapshot.approval,
          state: choice === approvalQuestion.approve ? 'approved' : 'changes_requested',
          decision: {
            at: 1700000000000,
            by: choice === 'one' ? { id: 'owner' } : { id: 'user-1', login: 'Reviewer' },
            choice,
            documentId: 'doc',
            question: approvalQuestion,
            revision: 'document-revision',
          },
        },
      },
    }),
  );
  await render(approvalQuestion);
  const button = document.querySelector<HTMLButtonElement>('section button')!;
  const radio = document.querySelector<HTMLInputElement>(`input[value="${choice}"]`)!;
  expect(document.querySelectorAll('section button')).toHaveLength(1);
  expect(firstRadio().checked).toBe(false);
  expect(button.disabled).toBe(true);
  await act(async () => radio.click());
  expect(button.disabled).toBe(false);
  await act(async () => button.click());
  expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({
    method: 'POST',
    body: JSON.stringify({
      id: approvalQuestion.id,
      action: 'decide',
      answer: choice,
      assetsRevision: 'loaded-assets',
      revision: 'document-revision',
      version: 'approval-version',
      viewVersion: 'first-view',
    }),
  });
  expect(radio.checked).toBe(false);
  expect(document.body.textContent).toContain(choice === 'one' ? 'Owner' : 'Reviewer');
});

test('an edit after a choice requires picking again without posting the stale approval', async () => {
  snapshot = approvalSnapshot();
  await render(approvalQuestion);
  const button = document.querySelector<HTMLButtonElement>('section button')!;
  await act(async () => firstRadio().click());
  visibleVersion = 'later-view';
  await act(async () => button.click());
  expect(fetchMock.mock.calls.map(([, options]) => options?.method)).toEqual([
    undefined,
    undefined,
  ]);
  expect(firstRadio().checked).toBe(false);
  expect(button.disabled).toBe(true);
});

test('an approval without feedback access displays no controls', async () => {
  snapshot = approvalSnapshot();
  await render(approvalQuestion, null);
  expect(document.body.textContent).toContain(approvalQuestion.prompt);
  expect(document.querySelector('section button, section input')).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
});

test('an attachment change blocks approval until the reader reopens the document', async () => {
  snapshot = approvalSnapshot();
  await render(approvalQuestion);
  const button = document.querySelector<HTMLButtonElement>('section button')!;
  await act(async () => firstRadio().click());
  snapshot.approval!.currentAssetsRevision = 'changed-attachment';
  snapshot.approval!.currentRevision = 'changed-attachment-revision';
  await act(async () => window.dispatchEvent(new Event('focus')));
  await act(async () => button.click());
  expect(fetchMock.mock.calls.map(([, options]) => options?.method)).toEqual([
    undefined,
    undefined,
  ]);
  expect(firstRadio().checked).toBe(false);
  expect(firstRadio().disabled).toBe(true);
  expect(button.disabled).toBe(true);
  expect(document.body.textContent).toContain('Attachments changed. Reopen the document');
  expect(
    [...document.querySelectorAll('section button')].map((entry) => entry.textContent),
  ).toContain('Reopen document');
});

test('a text-only edit with the original assets can be reviewed after picking again', async () => {
  snapshot = approvalSnapshot();
  await render(approvalQuestion);
  const button = document.querySelector<HTMLButtonElement>('section button')!;
  await act(async () => firstRadio().click());
  visibleVersion = 'updated-visible-view';
  snapshot.approval!.currentRevision = 'text-edit-revision';
  await act(async () => window.dispatchEvent(new Event('focus')));
  await act(async () => button.click());
  expect(firstRadio().checked).toBe(false);
  await act(async () => firstRadio().click());
  expect(button.disabled).toBe(false);
});
