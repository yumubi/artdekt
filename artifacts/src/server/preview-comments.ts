import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import {
  type AgentThreadOp,
  applyAgentThreadOp,
  applyThreadOp,
  isObject,
  mergeComments,
  openThread,
  savedComments,
  type ThreadOp,
  unreadThreads,
} from '../shared/comments';
import { type PreviewAnchor, previewAnchors, type PreviewComments } from '../shared/preview';
import { createCommentCursors } from './comment-cursors';
import { commentNames } from './comment-names';
import { type CommentReader, createCommentReceipts } from './comment-receipts';
import type { ServerContext } from './context';
import {
  asAgentOp,
  asHumanOp,
  type CommentAdmission,
  createStore,
  isText,
} from './document-comments';
import { previewDir } from './preview-config';

const COMMENTS_FILE = 'comments.json';
const MAX_COMMENTS_BYTES = 8 * 1024 * 1024;

export class PreviewError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

// The anchor stays nested: its `text` is the element's text, not the message.
type CreateComment = { anchor: PreviewAnchor; op: 'create'; text: string };
type AddComment = { anchor: PreviewAnchor; op: 'add'; text: string };
export type PreviewHumanOp = ThreadOp | CreateComment;
export type PreviewAgentOp = AgentThreadOp | AddComment;

export function asPreviewHumanOp(value: unknown): PreviewHumanOp | null {
  if (!isObject(value)) return null;
  if (value.op === 'create') {
    const anchor = previewAnchors.read(value.anchor);
    return anchor && isText(value.text) && value.text.trim()
      ? { anchor, op: 'create', text: value.text }
      : null;
  }
  const raw =
    value.op === 'status' && (value.status === 'open' || value.status === 'resolved')
      ? { ...value, op: value.status === 'open' ? 'reopen' : 'resolve' }
      : value;
  const op = asHumanOp(raw);
  return op && op.op !== 'create' ? op : null;
}

export function asPreviewAgentOp(value: unknown): PreviewAgentOp | null {
  if (!isObject(value)) return null;
  if (value.op !== 'add') {
    const op = asAgentOp(value);
    return op && op.op !== 'add' ? op : null;
  }
  const anchor = previewAnchors.read(value.anchor);
  return anchor && isText(value.text) && value.text.trim()
    ? { anchor, op: 'add', text: value.text }
    : null;
}

function readComments(file: string): string | null {
  let info: fs.Stats;
  try {
    info = fs.lstatSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  if (!info.isFile()) throw new PreviewError(422, 'Unsafe comments.json path');
  if (info.size > MAX_COMMENTS_BYTES) throw new PreviewError(413, 'comments.json is too large');
  return fs.readFileSync(file, 'utf8');
}

/** Comments on one dev server preview, with the same receipts, cursors and recovery as a whiteboard. */
export function createPreviewComments(project: string, stateDir: string, id: string) {
  const dir = previewDir(project, id);
  const file = path.join(dir, COMMENTS_FILE);
  const store = createStore<PreviewComments, PreviewHumanOp, PreviewAgentOp>(
    file,
    {
      empty: () => ({ version: 1, threads: [] }),
      saved: (incoming) => savedComments(incoming, previewAnchors),
      merge: (base, incoming, origin, now, newId, name) =>
        mergeComments(base, incoming, origin, now, newId, name, previewAnchors),
      human: (comments, op, now, newId, who) => {
        if (op.op !== 'create') return applyThreadOp(comments, op, now, newId, who);
        const thread = openThread(op.anchor, 'human', op.text, now, newId, who);
        return { ...comments, threads: [...comments.threads, thread] };
      },
      agent: (comments, op, now, newId, name) => {
        if (op.op !== 'add') return applyAgentThreadOp(comments, op, now, newId, name);
        const thread = openThread(op.anchor, 'agent', op.text, now, newId, { name });
        return {
          file: { ...comments, threads: [...comments.threads, thread] },
          threadId: thread.id,
          messageId: thread.messages[0]!.id,
        };
      },
    },
    commentNames({ agentFile: path.join(stateDir, 'agent'), projectDir: project }),
    undefined,
    undefined,
    undefined,
    (next, admit) => {
      const data = `${JSON.stringify(next, null, 2)}\n`;
      const bytes = Buffer.byteLength(data);
      if (bytes > MAX_COMMENTS_BYTES) throw new PreviewError(413, 'comments.json is too large');
      admit?.(bytes - (fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0));
      fs.mkdirSync(dir, { recursive: true });
      const staged = `${file}.${randomUUID()}.tmp`;
      try {
        fs.writeFileSync(staged, data, { flag: 'wx', mode: 0o600 });
        fs.renameSync(staged, file);
      } catch (error) {
        fs.rmSync(staged, { force: true });
        throw error;
      }
    },
    true,
    () => readComments(file),
    { root: stateDir, file: path.join(stateDir, 'preview', id, 'comment-recovery.json') },
  );
  const cursors = createCommentCursors(stateDir, 'preview');
  const receipts = createCommentReceipts(stateDir, 'preview');
  return {
    current: store.current,
    receiptSnapshot(reader: CommentReader, all: boolean) {
      store.sync();
      const { entries, baseline } = receipts.snapshot(id, reader, store.current().threads, all);
      return {
        baseline,
        entries: entries.filter(({ thread }) => !all || thread.messages.some((m) => !m.deleted)),
      };
    },
    confirmReads(
      reader: CommentReader,
      tokens: string[],
      admit?: CommentAdmission,
      initialize?: boolean,
    ) {
      store.sync();
      return receipts.confirm(id, reader, store.current().threads, tokens, admit, initialize)
        .confirmed;
    },
    readMessageIds(reader: CommentReader, threadId: string) {
      const thread = store.current().threads.find((candidate) => candidate.id === threadId);
      return thread ? receipts.readMessageIds(id, reader, thread) : [];
    },
    sync: store.sync,
    warnings: store.warnings,
    apply: (op: PreviewHumanOp, admit?: CommentAdmission) => store.apply(op, admit),
    applyAgent: (op: PreviewAgentOp, name?: string, admit?: CommentAdmission, messageId?: string) =>
      store.applyAgent(op, name, admit, messageId),
    list(agent: string, all: boolean, admit?: CommentAdmission) {
      store.sync();
      const comments = store.current();
      if (all) return comments.threads.filter((thread) => thread.messages.some((m) => !m.deleted));
      const { threads, newest } = unreadThreads(comments, cursors.get(id, agent));
      if (newest) cursors.set(id, agent, newest, admit);
      return threads;
    },
  };
}

const registries = new WeakMap<
  ServerContext,
  Map<string, ReturnType<typeof createPreviewComments>>
>();

export function previewCommentsOf(ctx: ServerContext, project: string, id: string) {
  let registry = registries.get(ctx);
  if (!registry) registries.set(ctx, (registry = new Map()));
  let entry = registry.get(id);
  if (!entry) registry.set(id, (entry = createPreviewComments(project, ctx.stateDir, id)));
  return entry;
}
