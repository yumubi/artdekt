import fs from 'node:fs';
import path from 'node:path';

import {
  type AgentOp,
  type CommentsFile,
  type HumanOp,
  type Thread,
  unreadThreads,
  waitingOn,
} from '../shared/comments';
import type { ServerMessage } from '../shared/types';
import { createCommentCursors } from './comment-cursors';
import type { CommentNames } from './comment-names';
import { type CommentReader, createCommentReceipts } from './comment-receipts';
import { boxDrawingDiagrams } from './document-codec';
import { type CommentAdmission, type CommentStore, createCommentStore } from './document-comments';
import {
  createDocumentSession,
  type DocumentOutcome,
  type DocumentSession,
} from './document-session';
import { cumulativeStorageAdmission } from './storage/quota';

export interface DocumentTiming {
  writeDelayMs?: number;
}

export interface DocumentRegistry {
  applyAgentCommentOp: (
    id: string,
    op: AgentOp,
    agent?: string,
    admit?: CommentAdmission,
    messageId?: string,
  ) => { threadId: string; messageId?: string };
  applyCommentOp: (id: string, op: HumanOp, admit?: CommentAdmission) => CommentsFile;
  close: (prepare?: () => Promise<CommentAdmission>) => Promise<void>;
  commentRecovery: (id: string) => ReturnType<CommentStore['recovery']>;
  comments: (id: string) => CommentsFile;
  commentsChanged: (id: string) => void;
  commentWarnings: (id: string) => string[];
  confirmCommentReads: (
    id: string,
    reader: CommentReader,
    tokens: string[],
    admit?: CommentAdmission,
    initialize?: boolean,
  ) => number;
  fileChanged: (id: string) => void;
  hasCommentRecovery: (id: string) => boolean;
  historySnapshot: (id: string) => Promise<Uint8Array | null>;
  listComments: (
    id: string,
    agent: string,
    all: boolean,
    admit?: CommentAdmission,
  ) => AgentThread[];
  open: (id: string) => Promise<DocumentSession | null>;
  quiesce: (prepare?: () => Promise<CommentAdmission>) => Promise<() => void>;
  /** Human messages in a thread that a reader has read in their current version. */
  readMessageIds: (id: string, reader: CommentReader, threadId: string) => string[];
  receiptSnapshot: (
    id: string,
    reader: CommentReader,
    all: boolean,
    admit?: CommentAdmission,
  ) => { threads: AgentThread[]; baseline: string[] | null };
  restoreCommentRecovery: (id: string, revision: string, admit?: CommentAdmission) => boolean;
  restoreComments: (id: string, backup: string, admit?: CommentAdmission) => void;
  viewerComments: (id: string) => CommentsFile;
  warnings: (id: string) => string[];
}

export type AgentThread = Thread & {
  waitingOn: ReturnType<typeof waitingOn>;
  changes?: string[];
  messageIds?: string[];
  receipts?: string[];
  unread?: boolean;
};

const forAgent = <T extends Thread>(thread: T) => ({
  ...thread,
  waitingOn: waitingOn(thread),
  messages: thread.messages.map(({ avatar: _avatar, ...message }) => message),
});

interface RegistryOptions {
  broadcast: (message: ServerMessage) => void;
  enqueueCommentWrite?: (id: string, work: (admit: CommentAdmission) => void) => void;
  enqueueWrite?: (id: string, work: (admit: CommentAdmission) => void) => void;
  log?: (line: string) => void;
  names?: CommentNames;
  onWarningsChange: (id: string) => void;
  root: string;
  stateDir: string;
  timing?: DocumentTiming;
}

const diagramWarnings = (session: DocumentSession) =>
  boxDrawingDiagrams(session.state()).map(
    (id) =>
      `block ${id} draws a diagram with box-drawing characters; this document is rendered, not Markdown, so draw it as <mermaid>`,
  );

function outcomeWarnings(outcome: DocumentOutcome): string[] {
  if (outcome.kind === 'rejected')
    return [`agent edit rejected: ${outcome.message} (doc.xml is left as written; fix it)`];
  if (outcome.kind === 'failed') return [`agent edit failed: ${outcome.message}`];
  return [];
}

export function createDocumentRegistry(options: RegistryOptions): DocumentRegistry {
  let closing = false;
  let quiescing = false;
  let closePromise: Promise<void> | null = null;
  const sessions = new Map<string, Promise<DocumentSession | null>>();
  const incompleteSetups = new Map<string, DocumentSession>();
  const warnings = new Map<string, string[]>();
  const docFile = (id: string) => path.join(options.root, 'document', id, 'doc.xml');
  const commentStores = new Map<string, CommentStore>();
  const cursors = createCommentCursors(options.stateDir);
  const receipts = createCommentReceipts(options.stateDir, 'document');
  const commentStore = (id: string, admit?: CommentAdmission) => {
    let store = commentStores.get(id);
    if (!store) {
      const names = options.names;
      store = createCommentStore(
        path.join(options.root, 'document', id, 'comments.json'),
        names && { human: names.human, agent: () => names.agent({ type: 'document', id }) },
        undefined,
        undefined,
        admit,
        !!options.enqueueCommentWrite,
        {
          root: options.stateDir,
          file: path.join(options.stateDir, 'document', id, 'comment-recovery.json'),
        },
      );
      commentStores.set(id, store);
      if (!admit) queueCommentSync(id);
    }
    return store;
  };
  const viewerComments = (id: string) => receipts.forViewer(id, commentStore(id).current());
  const pushComments = (id: string, receiptOnly = false) =>
    options.broadcast({
      type: 'doc-comments',
      artifact: `document/${id}`,
      comments: viewerComments(id),
      ...(commentStore(id).hasRecovery() ? { recoveryPending: true as const } : {}),
      ...(receiptOnly ? { receiptOnly: true as const } : {}),
    });
  const syncComments = (id: string, admit?: CommentAdmission) => {
    const store = commentStore(id, admit);
    const before = JSON.stringify(store.warnings());
    const changed = store.sync(admit);
    if (!admit) queueCommentSync(id);
    if (!changed) return;
    pushComments(id);
    if (JSON.stringify(store.warnings()) !== before) options.onWarningsChange(id);
  };
  const queueCommentSync = (id: string) =>
    options.enqueueCommentWrite?.(id, (admit) => {
      if (!closing && !quiescing) syncComments(id, admit);
    });

  const create = async (id: string) => {
    if (!fs.existsSync(docFile(id))) return null;
    const session = await createDocumentSession({
      file: docFile(id),
      agentName: () => options.names?.agent({ type: 'document', id }),
      snapshotFile: path.join(options.stateDir, 'document', id, 'doc.loro'),
      stateRoot: options.stateDir,
      ...options.timing,
      enqueueWrite: options.enqueueWrite ? (work) => options.enqueueWrite!(id, work) : undefined,
      log: options.log,
    });
    try {
      const artifact = `document/${id}`;
      const setWarnings = (next: string[]) => {
        if (JSON.stringify(next) === JSON.stringify(warnings.get(id) ?? [])) return;
        warnings.set(id, next);
        options.onWarningsChange(id);
      };
      const currentWarnings = () => {
        if (session.streaming()) return [];
        const outcome = session.outcome();
        return outcome.kind === 'rejected'
          ? outcomeWarnings(outcome)
          : [...outcomeWarnings(outcome), ...diagramWarnings(session)];
      };
      setWarnings(currentWarnings());
      session.subscribe((event) => {
        if (event.type === 'update') {
          options.broadcast({
            type: 'doc-update',
            artifact,
            bytes: Buffer.from(event.bytes).toString('base64'),
          });
        } else if (event.type === 'saved') {
          setWarnings(currentWarnings());
        } else {
          options.broadcast({
            type: 'doc-status',
            artifact,
            streaming: event.streaming,
            outcome: event.outcome,
            agentActiveAt: event.agentActiveAt,
            now: Date.now(),
          });
          setWarnings(currentWarnings());
        }
      });
      return session;
    } catch (error) {
      warnings.delete(id);
      try {
        await session.close();
      } catch {
        incompleteSetups.set(id, session);
      }
      throw error;
    }
  };

  const open = (id: string) => {
    if (closing || incompleteSetups.has(id)) return Promise.resolve(null);
    let session = sessions.get(id);
    if (quiescing && !session) return Promise.resolve(null);
    if (!session) {
      session = create(id).catch((err) => {
        try {
          options.log?.(`document ${id} could not open: ${(err as Error).message}`);
        } catch {
          /* Diagnostic logging cannot orphan the session. */
        }
        return null;
      });
      sessions.set(id, session);
      void session.then(
        (s) => {
          if (!s && sessions.get(id) === session) sessions.delete(id);
        },
        () => {
          /* Retain a rejected open so close reports incomplete drain. */
        },
      );
    }
    return session;
  };

  return {
    open,
    async historySnapshot(id) {
      const active = await sessions.get(id);
      if (active) return active.snapshot();
      try {
        return await fs.promises.readFile(path.join(options.stateDir, 'document', id, 'doc.loro'));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
    },
    fileChanged: (id) => {
      if (quiescing) return;
      const known = sessions.has(id);
      void open(id).then((session) => {
        if (!session || !known) return;
        fs.readFile(docFile(id), 'utf8', (err, text) => {
          if (!err && !closing && !quiescing) session.onFileText(text);
        });
      });
    },
    comments: (id) => commentStore(id).current(),
    viewerComments,
    commentWarnings: (id) => commentStore(id).warnings(),
    commentsChanged: syncComments,
    applyCommentOp: (id, op, admit) => {
      const file = commentStore(id, admit).apply(op, admit);
      pushComments(id);
      return file;
    },
    commentRecovery: (id) => {
      const store = commentStore(id);
      store.sync();
      return store.recovery();
    },
    hasCommentRecovery: (id) => commentStore(id).hasRecovery(),
    restoreCommentRecovery: (id, revision, admit) => {
      const restored = commentStore(id, admit).restoreRecovery(revision, admit);
      if (restored) pushComments(id);
      return restored;
    },
    restoreComments: (id, backup, admit) => {
      commentStore(id, admit).restore(backup, admit);
      pushComments(id);
    },
    applyAgentCommentOp: (id, op, agent, admit, replyId) => {
      const { threadId, messageId } = commentStore(id, admit).applyAgent(op, agent, admit, replyId);
      pushComments(id);
      return { threadId, ...(messageId ? { messageId } : {}) };
    },
    listComments: (id, agent, all, admit) => {
      syncComments(id, admit);
      const file = commentStore(id).current();
      if (all) return file.threads.filter((t) => !t.messages.every((m) => m.deleted)).map(forAgent);
      const { threads, newest } = unreadThreads(file, cursors.get(id, agent));
      if (newest) cursors.set(id, agent, newest, admit);
      return threads.map(forAgent);
    },
    readMessageIds: (id, reader, threadId) => {
      const thread = commentStore(id)
        .current()
        .threads.find((t) => t.id === threadId);
      return thread ? receipts.readMessageIds(id, reader, thread) : [];
    },
    receiptSnapshot: (id, reader, all, admit) => {
      syncComments(id, admit);
      const { threads } = commentStore(id).current();
      const { entries, baseline } = receipts.snapshot(id, reader, threads, all);
      return {
        baseline,
        threads: entries.flatMap(({ thread, ...state }) =>
          all && thread.messages.every((message) => message.deleted)
            ? []
            : [{ ...forAgent(thread), ...state }],
        ),
      };
    },
    confirmCommentReads: (id, reader, tokens, admit, initialize) => {
      syncComments(id, admit);
      const { confirmed, modified } = receipts.confirm(
        id,
        reader,
        commentStore(id).current().threads,
        tokens,
        admit,
        initialize,
      );
      if (modified) pushComments(id, true);
      return confirmed;
    },
    warnings: (id) => [...(warnings.get(id) ?? []), ...commentStore(id).warnings()],
    quiesce: async (prepare) => {
      if (closing || quiescing) throw new Error('Documents are already closing or paused');
      quiescing = true;
      const resumes: Array<() => void> = [];
      const releaseAll = (): unknown[] => {
        const failures: unknown[] = [];
        try {
          for (const resume of resumes) {
            try {
              resume();
            } catch (error) {
              failures.push(error);
            }
          }
        } finally {
          quiescing = false;
        }
        return failures;
      };
      try {
        const opened = await Promise.allSettled(sessions.values());
        const failures: unknown[] = opened
          .filter((result) => result.status === 'rejected')
          .map((result) => result.reason);
        const active = opened.flatMap((result) =>
          result.status === 'fulfilled' && result.value ? [result.value] : [],
        );
        active.push(...incompleteSetups.values());
        if (prepare) {
          // Each preceding flush changes usage; scan again before the next session.
          for (const session of active) {
            try {
              resumes.push(await session.quiesce(cumulativeStorageAdmission(await prepare())));
            } catch (error) {
              failures.push(error);
              break;
            }
          }
        } else {
          const drained = await Promise.allSettled(active.map((session) => session.quiesce()));
          for (const result of drained) {
            if (result.status === 'fulfilled') resumes.push(result.value);
            else failures.push(result.reason);
          }
        }
        if (failures.length)
          throw new AggregateError(failures, 'Documents did not quiesce completely');
        let resumed = false;
        return () => {
          if (resumed) return;
          resumed = true;
          const failures = releaseAll();
          if (failures.length)
            throw new AggregateError(failures, 'Documents did not resume completely');
        };
      } catch (error) {
        const failures = releaseAll();
        if (failures.length)
          throw new AggregateError(
            [error, ...failures],
            'Documents did not quiesce or resume completely',
            { cause: error },
          );
        throw error;
      }
    },
    close: (prepare) => {
      closing = true;
      if (closePromise) return closePromise;
      closePromise = (async () => {
        const closeSessions = async (active: Array<DocumentSession | null>) => {
          if (!prepare) return Promise.allSettled(active.map((session) => session?.close()));
          const results: PromiseSettledResult<void>[] = [];
          for (const session of active) {
            try {
              if (session) await session.close(cumulativeStorageAdmission(await prepare()));
              results.push({ status: 'fulfilled', value: undefined });
            } catch (reason) {
              results.push({ status: 'rejected', reason });
            }
          }
          return results;
        };
        const pending = [...sessions.entries()];
        const opened = await Promise.allSettled(pending.map(([, session]) => session));
        const failures: unknown[] = [];
        const entries = opened.flatMap((result, index) => {
          if (result.status === 'rejected') {
            failures.push(result.reason);
            return [];
          }
          const [id, session] = pending[index]!;
          return [{ id, pending: session, session: result.value }];
        });
        const results = await closeSessions(entries.map(({ session }) => session));
        for (const [index, result] of results.entries()) {
          const { id, pending } = entries[index]!;
          if (result.status === 'rejected') failures.push(result.reason);
          else if (sessions.get(id) === pending) sessions.delete(id);
        }
        const cleanup = [...incompleteSetups.entries()];
        const cleanupResults = await closeSessions(cleanup.map(([, session]) => session));
        for (const [index, result] of cleanupResults.entries()) {
          const [id, session] = cleanup[index]!;
          if (result.status === 'rejected') failures.push(result.reason);
          else if (incompleteSetups.get(id) === session) incompleteSetups.delete(id);
        }
        if (failures.length)
          throw new AggregateError(failures, 'Documents did not close completely');
      })().finally(() => {
        closePromise = null;
      });
      return closePromise;
    },
  };
}
