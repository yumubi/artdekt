import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import {
  applyBoardAgentOp,
  applyBoardHumanOp,
  type BoardAgentOp,
  type BoardAnchor,
  type BoardCommentsFile,
  type BoardHumanOp,
  type BoardThread,
  emptyBoardComments,
  mergeBoardComments,
  readBoardAnchor,
  savedBoardComments,
} from '../shared/board-comments';
import { isChoiceRecord } from '../shared/choices';
import { type Person, unreadThreads, waitingOn } from '../shared/comments';
import type { ServerMessage } from '../shared/types';
import { groupVerdict } from '../shared/verdicts';
import {
  agentChoiceAnchor,
  agentSubmitAnchor,
  checkHumanRecord,
  choiceContext,
  choiceGroups,
  isDraft,
  roundViews,
} from './board-choices';
import { roundRecords } from './board-round-summary';
import { createCommentCursors } from './comment-cursors';
import type { CommentNames } from './comment-names';
import { type CommentReader, createCommentReceipts } from './comment-receipts';
import {
  asHumanOp,
  type CommentAdmission,
  createStore,
  isId,
  isText,
  type Store,
} from './document-comments';
import { type ListeningHost, listeningOn } from './listening';
import { resolveBoardFile } from './paths';
import { writeJsonFiles } from './storage/json-files';

type BoardStore = Store<BoardCommentsFile, BoardHumanOp, BoardAgentOp>;

const boardRules = {
  empty: emptyBoardComments,
  saved: savedBoardComments,
  merge: mergeBoardComments,
  human: (
    file: BoardCommentsFile,
    op: BoardHumanOp,
    now: string,
    newId: () => string,
    who?: Person,
  ) => applyBoardHumanOp(file, op, now, newId, who),
  agent: applyBoardAgentOp,
};

const withoutHashes = ({ hashes: _hashes, ...anchor }: BoardAnchor): BoardAnchor => anchor;
const withoutVerdict = ({
  hashes: _hashes,
  group: _group,
  verdict: _verdict,
  choice: _choice,
  round: _round,
  submit: _submit,
  ...anchor
}: BoardAnchor): BoardAnchor => anchor;

export function asBoardHumanOp(value: unknown): BoardHumanOp | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (v.op !== 'create') {
    const op = asHumanOp(value);
    return op && op.op !== 'create' ? op : null;
  }
  const anchor = readBoardAnchor(v.anchor);
  return anchor && isText(v.text) && v.text.length > 0
    ? { op: 'create', anchor: withoutHashes(anchor), text: v.text }
    : null;
}

export function asBoardAgentOp(value: unknown): BoardAgentOp | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (v.op === 'add') {
    const anchor = readBoardAnchor(v.anchor);
    return anchor && isText(v.text) && v.text.length > 0
      ? { op: 'add', anchor: withoutVerdict(anchor), text: v.text }
      : null;
  }
  if (v.op === 'reply')
    return isId(v.threadId) && isText(v.text) && v.text.length > 0
      ? { op: 'reply', threadId: v.threadId, text: v.text }
      : null;
  if (v.op === 'resolve') return isId(v.threadId) ? { op: 'resolve', threadId: v.threadId } : null;
  return null;
}

export interface BoardSpec {
  file: string;
  page: string;
  w: number;
}

export interface GroupSpec {
  boards: string[];
  title?: string;
  verify: boolean;
}

type RawCanvas = {
  boards?: Record<
    string,
    { type?: unknown; file?: unknown; src?: unknown; page?: unknown; w?: unknown }
  >;
  groups?: Record<string, { title?: unknown; boards?: unknown; verify?: unknown }>;
};

function readCanvasJson(dir: string): RawCanvas {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, 'canvas.json'), 'utf8')) as RawCanvas;
  } catch {
    return {};
  }
}

export function boardSpecs(dir: string): Record<string, BoardSpec> {
  return Object.fromEntries(
    Object.entries(readCanvasJson(dir).boards ?? {}).flatMap(([id, board]) => {
      const file = board?.type === 'image' || board?.type === 'video' ? board.src : board?.file;
      return typeof file === 'string'
        ? [
            [
              id,
              {
                file,
                page: typeof board.page === 'string' ? board.page : '',
                w: typeof board.w === 'number' ? board.w : 0,
              },
            ],
          ]
        : [];
    }),
  );
}

export function groupSpecs(dir: string): Record<string, GroupSpec> {
  return Object.fromEntries(
    Object.entries(readCanvasJson(dir).groups ?? {}).flatMap(([id, group]) =>
      Array.isArray(group?.boards)
        ? [
            [
              id,
              {
                ...(typeof group.title === 'string' ? { title: group.title } : {}),
                boards: group.boards.filter((b): b is string => typeof b === 'string'),
                verify: group.verify === true,
              },
            ],
          ]
        : [],
    ),
  );
}

export const boardFiles = (dir: string): Record<string, string> =>
  Object.fromEntries(Object.entries(boardSpecs(dir)).map(([id, spec]) => [id, spec.file]));

export function agentAddOnBoard(
  value: unknown,
  specs: Record<string, BoardSpec>,
): BoardAgentOp | { error: string } | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  if (v.op !== 'add' || typeof v.board !== 'string' || v.anchor !== undefined) return null;
  const spec = specs[v.board];
  if (!spec) return { error: `no board ${v.board}` };
  return asBoardAgentOp({
    op: 'add',
    anchor: { page: spec.page, board: v.board, x: v.x ?? spec.w, y: v.y ?? 0 },
    text: v.text,
  });
}

const hashCache = new Map<string, { stamp: string; hash: string }>();

function fileHash(dir: string, relative: string): string | null {
  const file = resolveBoardFile(dir, relative);
  if (!file) return null;
  try {
    const stat = fs.statSync(file);
    const stamp = `${stat.size}:${stat.mtimeMs}`;
    const cached = hashCache.get(file);
    if (cached?.stamp === stamp) return cached.hash;
    const hash = crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex').slice(0, 12);
    hashCache.set(file, { stamp, hash });
    return hash;
  } catch {
    return null;
  }
}

export function boardHashes(dir: string): Record<string, string> {
  return Object.fromEntries(
    Object.entries(boardFiles(dir)).flatMap(([id, file]) => {
      const hash = fileHash(dir, file);
      return hash ? [[id, hash]] : [];
    }),
  );
}

const boardsOf = (anchor: BoardAnchor, groups: Record<string, GroupSpec> = {}) => [
  ...new Set([
    ...(anchor.board ? [anchor.board] : []),
    ...(anchor.nodes ?? []).map((node) => node.board),
    ...(anchor.group ? (groups[anchor.group]?.boards ?? []) : []),
  ]),
];

function stamp(
  anchor: BoardAnchor,
  hashes: Record<string, string>,
  groups: Record<string, GroupSpec> = {},
): BoardAnchor {
  const boards = boardsOf(anchor, groups);
  if (!boards.length) return withoutHashes(anchor);
  return {
    ...withoutHashes(anchor),
    hashes: Object.fromEntries(boards.map((board) => [board, hashes[board] ?? 'missing'])),
  };
}

const sameMembers = (thread: BoardThread, groups: Record<string, GroupSpec>) => {
  const group = thread.anchor.group;
  if (!group) return true;
  return (
    Object.keys(thread.anchor.hashes ?? {})
      .sort()
      .join('\n') === [...(groups[group]?.boards ?? [])].sort().join('\n')
  );
};

const isStale = (
  thread: BoardThread,
  hashes: Record<string, string>,
  groups: Record<string, GroupSpec>,
) =>
  !isChoiceRecord(thread) &&
  (!sameMembers(thread, groups) ||
    Object.entries(thread.anchor.hashes ?? {}).some(([board, hash]) => hashes[board] !== hash));

interface Options {
  broadcast: (message: ServerMessage) => void;
  evidenceHash?: (id: string, board: string, source: string) => string;
  names?: CommentNames;
  root: string;
  stateDir: string;
}

export type BoardCommentRegistry = ReturnType<typeof createBoardCommentRegistry>;

const feedbackHosts: ReadonlyMap<string, ListeningHost> = new Map([
  ['claude code', 'claude'],
  ['claude cowork', 'claude'],
  ['codex', 'codex'],
  ['pi', 'pi'],
  ['antigravity', 'agy'],
]);

export function createBoardCommentRegistry(options: Options) {
  const stores = new Map<string, BoardStore>();
  const hashes = new Map<string, Record<string, string>>();
  const lastStale = new Map<string, string>();
  const lastListening = new Map<string, string>();
  const listening = (id: string) => listeningOn(options.stateDir, `artboard/${id}`);
  const presence = (id: string) => {
    const artifact = `artboard/${id}`;
    const agent = options.names?.agent({ type: 'artboard', id });
    const host = agent && feedbackHosts.get(agent.toLowerCase());
    const submitAgent =
      host && listeningOn(options.stateDir, artifact, Date.now(), host) ? agent : undefined;
    return { listening: Boolean(submitAgent) || listening(id), submitAgent };
  };
  const cursors = createCommentCursors(options.stateDir, 'artboard');
  const receipts = createCommentReceipts(options.stateDir, 'artboard');
  const dirOf = (id: string) => path.join(options.root, 'artboard', id);
  const store = (id: string, admit?: CommentAdmission) => {
    let found = stores.get(id);
    if (!found) {
      const names = options.names;
      found = createStore(
        path.join(dirOf(id), 'comments.json'),
        boardRules,
        names && { human: names.human, agent: () => names.agent({ type: 'artboard', id }) },
        undefined,
        undefined,
        admit,
        (next, admission) => {
          const files: Array<{ file: string; value: unknown }> = [
            { file: path.join(dirOf(id), 'comments.json'), value: next },
          ];
          const context = choiceContext(dirOf(id));
          if (context.canvas) {
            const rounds = roundRecords(roundsFile(id), context, next.threads);
            if (rounds.length || fs.existsSync(roundsFile(id)))
              files.push({ file: roundsFile(id), value: { rounds } });
          }
          writeJsonFiles(options.root, files, admission);
        },
        true,
        undefined,
        {
          root: options.stateDir,
          file: path.join(options.stateDir, 'artboard', id, 'comment-recovery.json'),
          filter: (backup, visible) => {
            const protectedThread = ({ anchor }: BoardThread) =>
              anchor.verdict !== undefined ||
              anchor.round !== undefined ||
              isChoiceRecord({ anchor });
            const protectedIds = new Set(
              visible.threads.filter(protectedThread).map(({ id }) => id),
            );
            return {
              ...backup,
              threads: backup.threads.filter(
                (thread) => !protectedThread(thread) && !protectedIds.has(thread.id),
              ),
            };
          },
        },
      );
      stores.set(id, found);
    }
    return found;
  };
  const currentHashes = (id: string) => {
    let found = hashes.get(id);
    if (!found) {
      found = boardHashes(dirOf(id));
      if (options.evidenceHash) {
        found = Object.fromEntries(
          Object.entries(found).map(([board, hash]) => [
            board,
            options.evidenceHash!(id, board, hash),
          ]),
        );
      }
      hashes.set(id, found);
    }
    return found;
  };
  const stale = (id: string) => {
    const now = currentHashes(id);
    const groups = groupSpecs(dirOf(id));
    return store(id)
      .current()
      .threads.filter((thread) => isStale(thread, now, groups))
      .map((thread) => thread.id);
  };
  const viewerComments = (id: string) => receipts.forViewer(id, store(id).current());
  const push = (id: string, receiptOnly = false) => {
    const ids = stale(id);
    lastStale.set(id, JSON.stringify(ids));
    const heard = presence(id);
    lastListening.set(id, JSON.stringify(heard));
    options.broadcast({
      type: 'board-comments',
      artifact: `artboard/${id}`,
      comments: viewerComments(id),
      ...(receiptOnly ? { receiptOnly: true as const } : {}),
      stale: ids,
      ...heard,
    });
  };
  const fresh = (id: string) => {
    hashes.delete(id);
    return currentHashes(id);
  };
  const roundsFile = (id: string) => path.join(options.stateDir, 'artboard', id, 'rounds.json');
  const writeRounds = (id: string, admit?: CommentAdmission) => {
    const context = choiceContext(dirOf(id));
    if (!context.canvas) return;
    const rounds = roundRecords(roundsFile(id), context, store(id, admit).current().threads);
    if (rounds.length === 0 && !fs.existsSync(roundsFile(id))) return;
    writeJsonFiles(options.root, [{ file: roundsFile(id), value: { rounds } }], admit);
  };
  const forAgent = (id: string, staleIds: Set<string>) => {
    const files = boardFiles(dirOf(id));
    const groups = groupSpecs(dirOf(id));
    const context = choiceContext(dirOf(id));
    const threads = store(id).current().threads;
    return <T extends BoardThread>(thread: T) => ({
      ...thread,
      draft: isDraft(context, thread, threads),
      stale: staleIds.has(thread.id),
      waitingOn: waitingOn(thread),
      files: Object.fromEntries(
        boardsOf(thread.anchor, groups).flatMap((board) =>
          files[board] ? [[board, files[board]]] : [],
        ),
      ),
      messages: thread.messages.map(({ avatar: _avatar, ...message }) => message),
    });
  };

  return {
    comments: (id: string) => store(id).current(),
    commentRecovery(id: string) {
      const comments = store(id);
      comments.sync();
      return comments.recovery();
    },
    restoreComments(id: string, text: string, admit?: CommentAdmission) {
      store(id, admit).restore(text, admit);
      push(id);
    },
    restoreCommentRecovery(id: string, revision: string, admit?: CommentAdmission) {
      const restored = store(id, admit).restoreRecovery(revision, admit);
      if (restored) push(id);
      return restored;
    },
    listening,
    presence,
    refreshListening: () => {
      for (const id of stores.keys()) {
        if (JSON.stringify(presence(id)) !== lastListening.get(id)) push(id);
      }
    },
    stale,
    warnings: (id: string) => store(id).warnings(),
    apply: (id: string, op: BoardHumanOp, admit?: CommentAdmission) => {
      const groups = groupSpecs(dirOf(id));
      if (op.op === 'create' && op.anchor.verdict && !groups[op.anchor.group!]?.verify)
        throw new Error(`no verify group ${op.anchor.group} in artboard/${id}`);
      const target =
        op.op !== 'create'
          ? store(id, admit)
              .current()
              .threads.find((t) => t.id === op.threadId)
          : null;
      if (target && isChoiceRecord(target))
        throw new Error('a choice record changes only through the radios and the submit bar');
      const record = op.op === 'create' && isChoiceRecord(op);
      if (record)
        checkHumanRecord(choiceContext(dirOf(id)), op.anchor, store(id, admit).current().threads);
      const stamped =
        op.op === 'create' && !record ? { ...op, anchor: stamp(op.anchor, fresh(id), groups) } : op;
      store(id, admit).apply(stamped, admit);
      push(id);
      return { comments: viewerComments(id), stale: stale(id), ...presence(id) };
    },
    applyAgent: (
      id: string,
      op: BoardAgentOp,
      agent?: string,
      admit?: CommentAdmission,
      replyId?: string,
    ) => {
      const stamped = op.op === 'add' ? { ...op, anchor: stamp(op.anchor, fresh(id)) } : op;
      const { threadId, messageId } = store(id, admit).applyAgent(stamped, agent, admit, replyId);
      push(id);
      return { threadId, ...(messageId ? { messageId } : {}) };
    },
    agentChoose: (
      id: string,
      group: string,
      board: string | null,
      agent?: string,
      admit?: CommentAdmission,
    ) => {
      const anchor = agentChoiceAnchor(choiceContext(dirOf(id)), group, board);
      const text = board ? `Chose ${board}` : `Cleared the choice in ${group}`;
      const { threadId } = store(id, admit).applyAgent({ op: 'add', anchor, text }, agent, admit);
      push(id);
      return { threadId };
    },
    // A verdict the agent records because its human partner said so: the same thread the page writes.
    agentVerdict: (
      id: string,
      group: string,
      verdict: 'pass' | 'reject',
      text: string,
      agent?: string,
      admit?: CommentAdmission,
    ) => {
      const groups = groupSpecs(dirOf(id));
      if (!groups[group]?.verify) throw new Error(`no verify group ${group} in artboard/${id}`);
      const page = boardSpecs(dirOf(id))[groups[group]!.boards[0]!]?.page;
      if (!page) throw new Error(`verify group ${group} has no board`);
      // Stamped like a page verdict, so the group reads it against the boards as they are now.
      const anchor = stamp({ page, group, verdict, x: 0, y: 0 }, fresh(id), groups);
      const { threadId } = store(id, admit).applyAgent(
        { op: 'add', anchor, text } as BoardAgentOp,
        agent,
        admit,
      );
      push(id);
      return { threadId };
    },
    agentSubmit: (
      id: string,
      round: string,
      submit: boolean,
      agent?: string,
      admit?: CommentAdmission,
    ) => {
      const anchor = agentSubmitAnchor(choiceContext(dirOf(id)), round, submit);
      const text = submit ? `Submitted ${round}` : `Withdrew ${round}`;
      const { threadId } = store(id, admit).applyAgent({ op: 'add', anchor, text }, agent, admit);
      push(id);
      return { threadId };
    },
    rounds: (id: string) =>
      roundViews(choiceContext(dirOf(id)), store(id).current().threads).map(
        ({ boards: _boards, ...round }) => round,
      ),
    list: (id: string, agent: string, all: boolean, admit?: CommentAdmission) => {
      const changed = store(id, admit).sync(admit);
      if (changed) push(id);
      const file = store(id).current();
      const format = forAgent(id, new Set(stale(id)));
      const comment = (t: BoardThread) => !isChoiceRecord(t);
      if (all)
        return file.threads
          .filter((t) => comment(t) && !t.messages.every((m) => m.deleted))
          .map(format);
      const { threads, newest } = unreadThreads(file, cursors.get(id, agent));
      if (newest) cursors.set(id, agent, newest, admit);
      return threads.filter(comment).map(format);
    },
    viewerComments,
    readMessageIds: (id: string, reader: CommentReader, threadId: string) => {
      const thread = store(id)
        .current()
        .threads.find((t) => t.id === threadId);
      return thread ? receipts.readMessageIds(id, reader, thread) : [];
    },
    receiptSnapshot: (
      id: string,
      reader: CommentReader,
      all: boolean,
      admit?: CommentAdmission,
    ) => {
      const found = store(id, admit);
      if (found.sync(admit)) push(id);
      const threads = found.current().threads.filter((thread) => !isChoiceRecord(thread));
      const format = forAgent(id, new Set(stale(id)));
      const { entries, baseline } = receipts.snapshot(id, reader, threads, all);
      return {
        baseline,
        threads: entries.flatMap(({ thread, ...state }) =>
          all && thread.messages.every((message) => message.deleted)
            ? []
            : [{ ...format(thread), ...state }],
        ),
      };
    },
    confirmCommentReads: (
      id: string,
      reader: CommentReader,
      tokens: string[],
      admit?: CommentAdmission,
      initialize?: boolean,
    ) => {
      const found = store(id, admit);
      if (found.sync(admit)) push(id);
      const { confirmed, modified } = receipts.confirm(
        id,
        reader,
        found.current().threads.filter((thread) => !isChoiceRecord(thread)),
        tokens,
        admit,
        initialize,
      );
      if (modified) push(id, true);
      return confirmed;
    },
    groups: (id: string) => {
      const specs = boardSpecs(dirOf(id));
      const threads = store(id).current().threads;
      const staleIds = new Set(stale(id));
      const verify = Object.entries(groupSpecs(dirOf(id)))
        .filter(([, group]) => group.verify)
        .map(([groupId, group]) => {
          const { state, ...verdict } = groupVerdict(threads, groupId, staleIds);
          const page = group.boards.map((board) => specs[board]?.page).find(Boolean) ?? '';
          return {
            id: groupId,
            kind: 'verify' as const,
            page,
            ...(group.title ? { title: group.title } : {}),
            verdict: state,
            ...verdict,
            boards: group.boards,
          };
        });
      return [...verify, ...choiceGroups(choiceContext(dirOf(id)), threads)];
    },
    sync: (id: string, admit?: CommentAdmission) => {
      if (store(id, admit).sync(admit)) push(id);
      writeRounds(id, admit);
    },
    boardsChanged: (id: string, admit?: CommentAdmission) => {
      fresh(id);
      writeRounds(id, admit);
      if (!stores.has(id) && !fs.existsSync(path.join(dirOf(id), 'comments.json'))) return;
      if (JSON.stringify(stale(id)) !== (lastStale.get(id) ?? '[]')) push(id);
    },
  };
}
