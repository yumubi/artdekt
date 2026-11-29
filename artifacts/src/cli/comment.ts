import fs from 'node:fs';

import { clientCommentSession } from '../../../skills/artifacts/app/comment-subscriptions.cjs';
import { detectAgent } from '../server/agent';
import { type DiagramAnchor, diagramLabel, parseEdgeRef } from '../shared/mermaid-anchors';
import { isSlideId, type SlideAnchor } from '../shared/slides';
import { isStoryboardId, type StoryboardAnchor } from '../shared/storyboard';
import { isWhiteboardPageId, type WhiteboardAnchor } from '../shared/whiteboard';
import type { CommandSpec } from './command';
import {
  createDelivery,
  deliveryFor,
  readSnapshot,
  saveSnapshot,
  serverInstance,
} from './comment-deliveries';
import { CliError, invocation } from './paths';
import { serverClient } from './server';
import type { Emit } from './start';

export const COMMENT_ACTIONS = [
  'list',
  'read',
  'ack',
  'add',
  'reply',
  'resolve',
  'choose',
  'submit',
  'pass',
  'reject',
  'answer',
  'note',
  'waive',
] as const;
export type CommentAction = (typeof COMMENT_ACTIONS)[number];

export interface CommentOptions {
  action: string | undefined;
  all?: boolean;
  artifact?: string;
  ask?: string;
  block?: string;
  board?: string;
  choice?: string;
  choiceState?: string;
  claim?: string;
  clear?: boolean;
  clip?: string;
  cursor?: string;
  detail?: boolean;
  edge?: string;
  element?: string;
  elements?: string;
  gap?: string;
  group?: string;
  kind?: string;
  limit?: string;
  node?: string;
  page?: string;
  peek?: boolean;
  projectDir: string;
  quote?: string;
  receipt?: string;
  round?: string;
  section?: string;
  sections?: string;
  session?: string;
  slide?: string;
  snapshot?: string;
  status?: string;
  text?: string;
  thread?: string;
  waitingOn?: string;
  withdraw?: boolean;
  x?: string;
  y?: string;
}

const ARTIFACT = /^(?:document|artboard|slides|storyboard|whiteboard|preview)\/[a-z0-9][a-z0-9-]*$/;
const WRITTEN = {
  add: 'comment-added',
  reply: 'comment-replied',
  resolve: 'comment-resolved',
} as const;
const RECORDED = { choose: 'choice-recorded', submit: 'round-submitted' } as const;
// One shared reader for callers that name no session and run outside a known agent host.
const DEFAULT_SESSION = 'local:default';
const SECTIONS = ['threads', 'groups', 'rounds', 'asks'] as const;

function readStdin(): string {
  if (process.stdin.isTTY) return '';
  try {
    return fs.readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function messageText(options: CommentOptions): string {
  const text = (options.text ?? readStdin()).trim();
  if (!text) throw new CliError('The message is empty: pass --text <text> or pipe it on stdin');
  return text;
}

function coordinate(value: string | undefined, flag: string): number | undefined {
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!Number.isFinite(number)) throw new CliError(`${flag} must be a number`);
  return number;
}

function requestOf(
  options: CommentOptions,
  action: CommentAction,
  type: string,
): Record<string, unknown> {
  if (options.clip !== undefined && (action !== 'add' || type !== 'storyboard'))
    throw new CliError('--clip is supported when adding a storyboard comment');
  if (options.slide !== undefined && (action !== 'add' || type !== 'slides'))
    throw new CliError('--slide is supported when adding a slide comment');
  if (options.page !== undefined && (type !== 'whiteboard' || action !== 'add'))
    throw new CliError('--page is supported when adding a whiteboard comment');
  if (action === 'list') {
    if (options.peek && !options.session) throw new CliError('comment list --peek needs --session');
    return options.session
      ? { op: 'receipt-list', session: options.session, all: !!options.all }
      : { op: 'list', all: !!options.all };
  }
  if (action === 'read') {
    if (!options.snapshot) throw new CliError('comment read needs --snapshot <path>');
    const snapshot = JSON.parse(fs.readFileSync(options.snapshot, 'utf8')) as Record<
      string,
      unknown
    >;
    const session = options.session ?? snapshot?.session;
    if (
      snapshot?.type !== 'comments' ||
      snapshot.artifact !== options.artifact ||
      typeof session !== 'string' ||
      snapshot.session !== session ||
      !Array.isArray(snapshot.threads)
    )
      throw new CliError('Use a comment list --json snapshot for this artifact and session');
    const threads = snapshot.threads.filter(
      (thread) => thread && (!options.thread || thread.id === options.thread),
    );
    if (options.thread && threads.length === 0)
      throw new CliError('The requested thread is missing from the snapshot');
    return {
      op: 'confirm-read',
      session,
      receipts: [...tokensOf(threads), ...tokensOf([{ receipts: snapshot.baseline }])],
      initialize: Array.isArray(snapshot.baseline),
    };
  }
  if ((action === 'choose' || action === 'submit') && type !== 'artboard')
    throw new CliError(`comment ${action} works on artboards only`);
  if (action === 'choose') {
    if (!options.group) throw new CliError('comment choose needs --group <groupId>');
    if (!options.clear && !options.board)
      throw new CliError('comment choose needs --board <boardId>, or --clear');
    return { op: 'choose', group: options.group, board: options.clear ? null : options.board };
  }
  if (action === 'submit') {
    if (!options.round) throw new CliError('comment submit needs --round <roundId>');
    return { op: 'submit', round: options.round, submit: !options.withdraw };
  }
  if (action === 'add' && type === 'artboard') {
    if (!options.board) throw new CliError('comment add on an artboard needs --board <boardId>');
    const x = coordinate(options.x, '--x');
    const y = coordinate(options.y, '--y');
    return {
      op: 'add',
      board: options.board,
      ...(x !== undefined ? { x } : {}),
      ...(y !== undefined ? { y } : {}),
      text: messageText(options),
    };
  }
  if (action === 'add' && type === 'storyboard') {
    if (!isStoryboardId(options.clip))
      throw new CliError('comment add on a storyboard needs --clip <clipId>');
    return { op: 'add', clipId: options.clip, text: messageText(options) };
  }
  if (action === 'add' && type === 'slides') {
    if (!isSlideId(options.slide))
      throw new CliError('comment add on slides needs --slide <slideId>');
    return { op: 'add', slideId: options.slide, text: messageText(options) };
  }
  if (action === 'add' && type === 'whiteboard') {
    if (options.element !== undefined && options.elements !== undefined)
      throw new CliError('--element and --elements name the same thing; pass one');
    const elementIds = (options.elements ?? options.element)?.split(',').map((id) => id.trim());
    if (!elementIds?.length || elementIds.some((id) => !id))
      throw new CliError('comment add on a whiteboard needs --elements <id1,id2>');
    if (options.page !== undefined && !isWhiteboardPageId(options.page))
      throw new CliError('--page must be a whiteboard page ID');
    return { op: 'add', elementIds, page: options.page, text: messageText(options) };
  }
  if (action === 'add') {
    if (!options.block) throw new CliError('comment add needs --block <blockId>');
    if (options.node !== undefined && options.edge !== undefined)
      throw new CliError('a comment points at one place: pass --node or --edge, not both');
    let diagram: DiagramAnchor | undefined;
    if (options.node !== undefined) {
      if (!options.node.trim()) throw new CliError('--node needs a Mermaid node id');
      diagram = { kind: 'node', id: options.node.trim() };
    } else if (options.edge !== undefined) {
      const edge = parseEdgeRef(options.edge);
      if (!edge)
        throw new CliError('--edge takes "From->To", or "From->To#2" for the second such edge');
      diagram = { kind: 'edge', ...edge };
    }
    return {
      op: 'add',
      blockId: options.block,
      ...(diagram ? { diagram } : {}),
      ...(options.quote ? { quote: options.quote } : {}),
      text: messageText(options),
    };
  }
  if (!options.thread) throw new CliError(`comment ${action} needs --thread <threadId>`);
  return action === 'reply'
    ? { op: 'reply', threadId: options.thread, text: messageText(options) }
    : { op: 'resolve', threadId: options.thread };
}

function tokensOf(threads: unknown[]) {
  return threads.flatMap((thread) => {
    const tokens = (thread as { receipts?: unknown } | null)?.receipts;
    if (!Array.isArray(tokens)) return [];
    if (!tokens.every((token) => typeof token === 'string' && /^[\w-]{43}$/.test(token)))
      throw new CliError('The snapshot contains invalid comment receipts');
    return tokens as string[];
  });
}

async function confirmReads(
  server: ReturnType<typeof serverClient>,
  endpoint: string,
  session: string,
  receipts: string[],
  initialize: boolean,
) {
  let confirmed = 0;
  const tokens = [...new Set(receipts)];
  // Leave room under the comment endpoint's 64 KiB request limit.
  const batch = 1024;
  for (let i = 0; i < tokens.length || (i === 0 && initialize); i += batch) {
    const { status, json } = await server.call('POST', endpoint, {
      op: 'confirm-read',
      session,
      receipts: tokens.slice(i, i + batch),
      initialize,
    });
    if (status < 200 || status >= 300) throw new CliError(json.error || `HTTP ${status}`);
    confirmed += json.confirmed;
  }
  return confirmed;
}

interface ReceiptThread {
  [key: string]: unknown;
  id: string;
  messages: { author: string; deleted?: boolean; text: string }[];
  receipts?: string[];
  status: string;
  unread?: boolean;
  waitingOn: string | null;
}

interface ReceiptList {
  baseline?: string[] | null;
  groups?: unknown[];
  rounds?: unknown[];
  threads: ReceiptThread[];
}

export const quoted = (value: string) =>
  /^[\w./:@=,-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;

function commandLine(artifact: string, projectDir: string, session: string, ...args: string[]) {
  // invocation() is already a shell-ready prefix; only the arguments after it need quoting.
  return [
    invocation(),
    ...[
      'comment',
      ...args.slice(0, 1),
      '--artifact',
      artifact,
      '--project-dir',
      projectDir,
      '--session',
      session,
      ...args.slice(1),
    ].map(quoted),
  ].join(' ');
}

function threadPreview(thread: ReceiptThread) {
  const live = thread.messages.filter((message) => !message.deleted);
  return {
    id: thread.id,
    status: thread.status,
    waitingOn: thread.waitingOn,
    anchor: thread.anchor,
    preview: clip((live.at(-1)?.text ?? '').replaceAll('\n', ' '), 120),
    messageCount: live.length,
    ...(thread.unread === undefined ? {} : { unread: thread.unread }),
  };
}

const withoutReceipts = ({ receipts: _receipts, ...thread }: ReceiptThread) => thread;

/** The reader a review read belongs to: --session, else the calling agent's session, else a shared default. */
export function readerSession(options: { session?: string }) {
  if (options.session) return options.session;
  try {
    return clientCommentSession(process.env) ?? DEFAULT_SESSION;
  } catch (error) {
    throw new CliError(`${(error as Error).message}, or pass --session explicitly`);
  }
}

export async function comment(options: CommentOptions, emit: Emit): Promise<number> {
  const action = COMMENT_ACTIONS.find((name) => name === options.action);
  if (!action)
    throw new CliError(
      'comment needs an action: list, read, ack, add, reply, resolve, choose, submit, pass, reject, answer, note or waive',
    );
  const artifact = options.artifact;
  if (!artifact || !ARTIFACT.test(artifact))
    throw new CliError(
      '--artifact must be document/<id>, artboard/<id>, slides/<id>, storyboard/<id>, whiteboard/<id> or preview/<id>',
    );
  const [type, id] = artifact.split('/') as [string, string];
  const supportsReceipts =
    type === 'document' || type === 'artboard' || type === 'whiteboard' || type === 'preview';
  if (
    !supportsReceipts &&
    (action === 'read' ||
      action === 'ack' ||
      (action === 'list' &&
        (options.peek || options.session || options.section || options.sections || options.detail)))
  )
    throw new CliError(
      'Session read receipts are supported on documents, artboards and whiteboards',
    );
  // Arguments are checked before the server is looked up, so a bad call says what is wrong with it.
  let connected: ReturnType<typeof serverClient> | undefined;
  const server = () => (connected ??= serverClient(options.projectDir));
  const agent = detectAgent(process.env);
  const endpoint = `/api/agent/${type}/${id}/comments`;
  const call = async (body: Record<string, unknown>) => {
    const { status, json } = await server().call('POST', endpoint, body);
    if (status === 404 && typeof json.error !== 'string') {
      throw new CliError(
        `The running artifacts server is older than this CLI. Run \`${invocation()} start --project-dir ${server().project}\` to replace it, then run this again.`,
      );
    }
    if (status < 200 || status >= 300)
      throw new CliError(json.error || `HTTP ${status}`, json.code ? { code: json.code } : {});
    return json;
  };

  if (type === 'document' && (action === 'answer' || action === 'note' || action === 'submit'))
    return documentAsks(options, action, artifact, call, emit);
  if (action === 'answer' || action === 'note')
    throw new CliError(`comment ${action} answers a document's asks; use --artifact document/<id>`);
  if (type === 'document' && action === 'list' && options.section === 'asks')
    return listAsks(options, artifact, call, emit);
  if (
    type === 'document' &&
    (action === 'waive' ||
      action === 'pass' ||
      action === 'reject' ||
      (action === 'list' && options.kind === 'verify' && !options.section))
  )
    return reportVerdicts(
      options,
      action,
      artifact,
      call,
      (route, body) =>
        server()
          .call('POST', route, body)
          .then(({ status, json }) => {
            if (status < 200 || status >= 300) throw new CliError(json.error || `HTTP ${status}`);
            return json;
          }),
      emit,
      agent,
    );
  if (action === 'waive')
    throw new CliError(
      'comment waive records a waiver on a verify report document; use --artifact document/<id>',
    );

  // The saved JSON list of an older CLI is confirmed exactly as it was before.
  if (action === 'read' && options.snapshot && fs.existsSync(options.snapshot)) {
    const request = requestOf(options, action, type);
    const confirmed = await confirmReads(
      server(),
      endpoint,
      request.session as string,
      request.receipts as string[],
      request.initialize === true,
    );
    emit({ type: 'comment-read', artifact, confirmed });
    return 0;
  }

  // An older CLI's peek: the full list with read tokens, marking nothing read, for read --snapshot.
  if (
    action === 'list' &&
    options.peek &&
    !options.section &&
    !options.sections &&
    !options.detail
  ) {
    const listed = await call({ op: 'receipt-list', session: options.session, all: !!options.all });
    emit({ ...listed, type: 'comments', artifact, session: options.session });
    return 0;
  }

  if (supportsReceipts && (action === 'list' || action === 'read' || action === 'ack')) {
    const session = readerSession(options);
    const projectDir = options.projectDir;
    if (options.section && !(SECTIONS as readonly string[]).includes(options.section))
      throw new CliError(`--section must be one of: ${SECTIONS.join(', ')}`);
    const fetchList = async (all: boolean) =>
      (await call({ op: 'receipt-list', session, all })) as unknown as ReceiptList;
    const deliver = (
      threads: ReceiptThread[],
      baseline: string[] | null | undefined,
      extra: Record<string, unknown> = {},
    ) => {
      const tokens = [...threads.flatMap((thread) => thread.receipts ?? []), ...(baseline ?? [])];
      const receipt = createDelivery(
        projectDir,
        artifact,
        session,
        tokens,
        Array.isArray(baseline),
      );
      emit({
        type: 'comment-delivery',
        artifact,
        session,
        threads: threads.map(withoutReceipts),
        receipt,
        ...extra,
        next: [
          {
            label: 'Acknowledge',
            command: commandLine(artifact, projectDir, session, 'ack', '--receipt', receipt),
          },
        ],
      });
      return 0;
    };

    if (action === 'ack') {
      if (!options.receipt) throw new CliError('comment ack needs --receipt <receipt>');
      const delivery = deliveryFor(projectDir, artifact, session, options.receipt);
      if (delivery.acknowledged) {
        emit({ type: 'comment-ack', artifact, receipt: options.receipt, result: 'unchanged' });
        return 0;
      }
      await confirmReads(server(), endpoint, session, delivery.tokens, delivery.initialize);
      delivery.markAcknowledged();
      emit({ type: 'comment-ack', artifact, receipt: options.receipt, result: 'acknowledged' });
      return 0;
    }

    if (action === 'read') {
      if (!options.thread) throw new CliError('comment read needs --thread <threadId>');
      const listed = await fetchList(true);
      const thread = listed.threads.find((candidate) => candidate.id === options.thread);
      if (!thread) throw new CliError(`No thread ${options.thread} on ${artifact}`);
      return deliver([thread], listed.baseline);
    }

    // list
    type Captured = {
      threads: ReceiptThread[];
      baseline: string[] | null;
      groups?: unknown[];
      rounds?: unknown[];
    };
    const limit = options.limit === undefined ? 10 : Number(options.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      throw new CliError('--limit must be a whole number from 1 to 100');
    if (options.status && !['open', 'resolved'].includes(options.status))
      throw new CliError('--status must be open or resolved');
    if (options.waitingOn && !['agent', 'human', 'any'].includes(options.waitingOn))
      throw new CliError('--waiting-on must be agent, human or any');
    let offset = 0;
    let snapshotId = options.snapshot;
    let instanceOf: Promise<string> | undefined;
    const instance = () => (instanceOf ??= serverInstance(server()));
    if (options.cursor) {
      const position = readSnapshot<{ snapshot: string; offset: number }>(
        projectDir,
        artifact,
        session,
        await instance(),
        options.cursor,
      );
      snapshotId = position.snapshot;
      offset = position.offset;
    }
    const captured: Captured = snapshotId
      ? readSnapshot<Captured>(projectDir, artifact, session, await instance(), snapshotId)
      : await (async () => {
          const listed = await fetchList(!!options.all);
          return {
            threads: listed.threads,
            baseline: listed.baseline ?? null,
            ...(listed.groups ? { groups: listed.groups } : {}),
            ...(listed.rounds ? { rounds: listed.rounds } : {}),
          };
        })();
    const filtered = captured.threads.filter(
      (thread) =>
        (!options.status || thread.status === options.status) &&
        (!options.waitingOn ||
          options.waitingOn === 'any' ||
          thread.waitingOn === options.waitingOn),
    );
    const filtering = !!(options.status || options.waitingOn);
    const page = filtered.slice(offset, offset + limit);
    const hasMore = offset + limit < filtered.length;
    const filterArgs = [
      ...(options.all ? ['--all'] : []),
      ...(options.status ? ['--status', options.status] : []),
      ...(options.waitingOn ? ['--waiting-on', options.waitingOn] : []),
    ];
    const wantsThreads =
      options.sections === 'all' ||
      options.section === 'threads' ||
      (options.sections ?? '').split(',').includes('threads');
    // A document's asks ride along with its threads; an older or remote server without them is skipped.
    const askList = async () =>
      type === 'document' ? await call({ op: 'ask-list' }).catch(() => null) : null;
    if (options.detail && (wantsThreads || snapshotId)) {
      const listed = options.sections ? await askList() : null;
      const waiting = listed ? toApply(listed.items as AskItem[]) : [];
      return deliver(options.sections ? filtered : page, captured.baseline, {
        ...(captured.groups ? { groups: captured.groups } : {}),
        ...(captured.rounds ? { rounds: captured.rounds } : {}),
        ...(waiting.length ? { asks: waiting } : {}),
      });
    }
    if (options.section === 'threads' || (options.section === undefined && options.sections)) {
      const current = await instance();
      const snapshot = snapshotId ?? saveSnapshot(projectDir, artifact, session, current, captured);
      const position = (at: number) =>
        saveSnapshot(projectDir, artifact, session, current, { snapshot, offset: at });
      const readArgs = [
        'list',
        '--section',
        'threads',
        '--detail',
        ...(offset ? ['--cursor', position(offset)] : ['--snapshot', snapshot]),
        '--limit',
        String(limit),
        ...filterArgs,
      ];
      emit({
        type: 'comment-section',
        artifact,
        session,
        section: 'threads',
        items: page.map(threadPreview),
        snapshot,
        page: { returned: page.length, total: filtered.length, hasMore },
        next: [
          ...(hasMore
            ? [
                {
                  label: 'More',
                  command: commandLine(
                    artifact,
                    projectDir,
                    session,
                    'list',
                    '--section',
                    'threads',
                    '--limit',
                    String(limit),
                    '--cursor',
                    position(offset + limit),
                    ...filterArgs,
                  ),
                },
              ]
            : []),
          { label: 'Read', command: commandLine(artifact, projectDir, session, ...readArgs) },
        ],
      });
      return 0;
    }
    if (options.section === 'groups' || options.section === 'rounds') {
      if (options.kind && !['verify', 'choose'].includes(options.kind))
        throw new CliError('--kind must be verify or choose');
      if (options.choiceState && !['chosen', 'empty'].includes(options.choiceState))
        throw new CliError('--choice-state must be chosen or empty');
      const items = (
        (captured[options.section] as Record<string, unknown>[] | undefined) ?? []
      ).filter(
        (item) =>
          options.section !== 'groups' ||
          ((!options.kind || (item.kind ?? 'verify') === options.kind) &&
            (!options.choiceState ||
              (item.kind === 'choose' &&
                (options.choiceState === 'chosen') === (item.choice != null)))),
      );
      emit({ type: 'comment-section', artifact, session, section: options.section, items });
      return 0;
    }
    const unread = filtered.filter((thread) => thread.unread !== false);
    const listedAsks = await askList();
    const askCounts = listedAsks?.summary as AskCounts | undefined;
    emit({
      type: 'comment-summary',
      artifact,
      session,
      // Counts live under summary: threads, groups and rounds stay the arrays older callers read.
      summary: {
        unread: unread.length,
        waitingOnAgent: unread.filter((thread) => thread.waitingOn === 'agent').length,
        ...(options.all ? { total: captured.threads.length } : {}),
        ...(filtering ? { matched: filtered.length } : {}),
        ...(captured.groups ? { groups: captured.groups.length } : {}),
        ...(captured.rounds ? { rounds: captured.rounds.length } : {}),
        ...(askCounts ? { asks: askCounts } : {}),
      },
      next: [
        {
          label: 'Threads',
          command: commandLine(
            artifact,
            projectDir,
            session,
            'list',
            '--section',
            'threads',
            ...filterArgs,
          ),
        },
        ...(askCounts && (askCounts.submitted || askCounts.draft)
          ? [
              {
                label: 'Asks',
                command: commandLine(
                  artifact,
                  projectDir,
                  session,
                  'list',
                  '--section',
                  'asks',
                  '--detail',
                ),
              },
            ]
          : []),
        {
          label: 'Review all',
          command: commandLine(
            artifact,
            projectDir,
            session,
            'list',
            '--sections',
            'all',
            '--detail',
            ...filterArgs,
          ),
        },
      ],
    });
    return 0;
  }

  if (action === 'pass' || action === 'reject') {
    if (type !== 'artboard')
      throw new CliError(
        `comment ${action} records a verdict on an artboard verify group; a verify report's reviews point at those groups`,
      );
    if (action === 'reject' && !options.text?.trim())
      throw new CliError('comment reject needs --text <the reason>');
    if (!options.group && !(action === 'pass' && options.all))
      throw new CliError(
        `comment ${action} needs --group <groupId>${action === 'pass' ? ', or --all' : ''}`,
      );
    const groups = options.group
      ? [options.group]
      : (
          ((await call({ op: 'list', all: true })).groups as
            { id: string; kind?: string; verdict?: string }[] | undefined) ?? []
        )
          .filter((group) => (group.kind ?? 'verify') === 'verify' && group.verdict !== 'pass')
          .map((group) => group.id);
    const recorded = [];
    for (const group of groups) {
      const json = await call({
        op: 'verdict',
        group,
        verdict: action,
        ...(options.text ? { text: options.text } : {}),
        ...(agent ? { agent } : {}),
      });
      recorded.push({ group, threadId: json.threadId });
    }
    emit(
      options.group
        ? {
            type: 'verdict-recorded',
            artifact,
            group: options.group,
            verdict: action,
            threadId: recorded[0]?.threadId,
          }
        : { type: 'verdicts-recorded', artifact, verdict: action, groups: recorded },
    );
    return 0;
  }

  const request = requestOf(options, action, type);
  // A reply names its session so the server can record which messages it answers.
  let replySession: string | undefined;
  if (action === 'reply' && supportsReceipts) {
    try {
      replySession = options.session ?? clientCommentSession(process.env) ?? undefined;
    } catch {
      // An ambiguous host leaves the reply unattributed to a session, like an older CLI.
    }
  }
  const json = await call({
    ...request,
    ...(agent ? { agent } : {}),
    ...(replySession ? { session: replySession } : {}),
  });
  if (action === 'list') {
    emit({
      type: 'comments',
      artifact: options.artifact,
      threads: json.threads,
      ...(json.groups ? { groups: json.groups } : {}),
      ...(json.rounds ? { rounds: json.rounds } : {}),
      ...(options.all ? { all: true } : {}),
    });
  } else if (action === 'choose')
    emit({
      type: RECORDED.choose,
      artifact: options.artifact,
      group: request.group,
      board: request.board,
      threadId: json.threadId,
    });
  else if (action === 'submit')
    emit({
      type: RECORDED.submit,
      artifact: options.artifact,
      round: request.round,
      submitted: request.submit,
      threadId: json.threadId,
    });
  else
    emit({
      type: WRITTEN[action as keyof typeof WRITTEN],
      artifact: options.artifact,
      threadId: json.threadId,
      ...(json.messageId ? { messageId: json.messageId } : {}),
    });
  return 0;
}

interface AskCounts {
  draft: number;
  settled: number;
  submitted: number;
  withdrawable: boolean;
}

interface AskItem {
  answer?: string;
  answeredBy?: { kind: string; name?: string };
  changed?: { prompt: string };
  definition: { id: string; options?: { id: string; label: string }[]; prompt: string };
  id: string;
  note?: { text: string };
  removed?: true;
  state: 'unanswered' | 'draft' | 'submitted' | 'settled';
}

type Call = (body: Record<string, unknown>) => Promise<Record<string, any>>;

const toApply = (items: AskItem[]) => items.filter((item) => item.state === 'submitted');

const askCode = (error: unknown) => {
  if (error instanceof CliError && typeof error.fields.code === 'string')
    throw new CliError(error.message, { code: `E_${error.fields.code.toUpperCase()}` });
  throw error;
};

function settleStep(artifact: string, projectDir: string, ask: string) {
  return {
    label: `Settle (${ask})`,
    reason:
      'Apply this submitted human answer, then replace the note argument with what changed. Never invent an answer.',
    command: `${[invocation(), ...['comment', 'note', '--artifact', artifact, '--project-dir', projectDir, '--ask', ask, '--text'].map(quoted)].join(' ')} '<what changed>'`,
  };
}

interface ReportClaim {
  artboard?: string;
  group: string;
  id: string;
  status: string;
  title: string;
}

/** Verdicts on a verify report: claims are recorded on the artboard group they point at; gaps here. */
async function reportVerdicts(
  options: CommentOptions,
  action: 'list' | 'pass' | 'reject' | 'waive',
  artifact: string,
  call: Call,
  callAt: (route: string, body: Record<string, unknown>) => Promise<Record<string, any>>,
  emit: Emit,
  agent: string | undefined,
) {
  const items = await call({ op: 'verify-items' });
  if (action === 'list') {
    emit(items);
    return 0;
  }
  if (action === 'waive') {
    if (!options.gap) throw new CliError('comment waive needs --gap <gapId>');
    emit(
      await call({
        op: 'waive',
        gap: options.gap,
        ...(options.text ? { text: options.text } : {}),
        ...(agent ? { agent } : {}),
      }),
    );
    return 0;
  }
  const claims = items.claims as ReportClaim[];
  if (action === 'reject' && !options.text?.trim())
    throw new CliError('comment reject needs --text <the reason>');
  if (!options.claim && !(action === 'pass' && options.all))
    throw new CliError(
      `comment ${action} needs --claim <claimId>${action === 'pass' ? ', or --all' : ''}`,
    );
  const chosen = options.claim
    ? claims.filter((claim) => claim.id === options.claim)
    : claims.filter((claim) => claim.status !== 'pass' && claim.status !== 'missing');
  if (options.claim && !chosen.length)
    throw new CliError(
      `no claim ${options.claim} in ${artifact}. Claims: ${claims.map((claim) => `${claim.id} (${claim.title})`).join(', ') || 'none'}`,
    );
  const recorded = [];
  for (const claim of chosen) {
    if (!claim.artboard)
      throw new CliError(
        `claim ${claim.id} points at an artboard or verify group that no longer exists`,
      );
    const json = await callAt(`/api/agent/artboard/${claim.artboard}/comments`, {
      op: 'verdict',
      group: claim.group,
      verdict: action,
      ...(options.text ? { text: options.text } : {}),
      ...(agent ? { agent } : {}),
    });
    recorded.push({
      claim: claim.id,
      artboard: claim.artboard,
      group: claim.group,
      threadId: json.threadId,
    });
  }
  emit(
    options.claim
      ? { type: 'verdict-recorded', artifact, verdict: action, ...recorded[0] }
      : { type: 'verdicts-recorded', artifact, verdict: action, groups: recorded },
  );
  return 0;
}

async function listAsks(options: CommentOptions, artifact: string, call: Call, emit: Emit) {
  const listed = await call({ op: 'ask-list' }).catch(askCode);
  const items = listed.items as AskItem[];
  const waiting = toApply(items);
  emit({
    type: 'comment-section',
    artifact,
    section: 'asks',
    items: options.detail
      ? waiting
      : waiting.map(({ definition, ...item }) => ({ ...item, prompt: definition.prompt })),
    summary: { asks: listed.summary },
    next: waiting.map((item) => settleStep(artifact, options.projectDir, item.id)),
  });
  return 0;
}

async function documentAsks(
  options: CommentOptions,
  action: 'answer' | 'note' | 'submit',
  artifact: string,
  call: Call,
  emit: Emit,
) {
  const session = (() => {
    try {
      return options.session ?? clientCommentSession(process.env) ?? undefined;
    } catch {
      return undefined;
    }
  })();
  const agent = detectAgent(process.env);
  const base = { ...(agent ? { agent } : {}), ...(session ? { session } : {}) };
  if (action === 'submit') {
    if (options.round)
      throw new CliError(
        'comment submit --round is for artboards; a document submits all its answers',
      );
    const json = await call({
      op: options.withdraw ? 'ask-withdraw' : 'ask-submit',
      ...base,
    }).catch(askCode);
    emit({
      ...json,
      next: options.withdraw
        ? []
        : ((json.asks as string[]) ?? []).map((ask) =>
            settleStep(artifact, options.projectDir, ask),
          ),
    });
    return 0;
  }
  if (!options.ask) throw new CliError(`comment ${action} needs --ask <askId>`);
  if (action === 'note') {
    if (!options.text?.trim()) throw new CliError('comment note needs --text <what changed>');
    emit(
      await call({ op: 'ask-note', id: options.ask, text: options.text, ...base }).catch(askCode),
    );
    return 0;
  }
  const given = [options.choice !== undefined, options.text !== undefined, !!options.clear].filter(
    Boolean,
  ).length;
  if (given !== 1)
    throw new CliError('comment answer needs exactly one of --choice, --text or --clear');
  const kind = options.clear ? 'clear' : options.choice !== undefined ? 'choice' : 'text';
  emit(
    await call({
      op: 'ask-answer',
      id: options.ask,
      kind,
      ...(kind === 'clear' ? {} : { answer: options.choice ?? options.text }),
      ...base,
    }).catch(askCode),
  );
  return 0;
}

function askAnswerText(item: AskItem) {
  const option = item.definition.options?.find((entry) => entry.id === item.answer);
  return option ? `→ ${item.answer}（${option.label}）` : `"${item.answer}"`;
}

function askText(item: AskItem) {
  const by = item.answeredBy?.kind === 'agent' ? ` · by ${item.answeredBy.name}` : '';
  const changed = item.changed
    ? ' · question changed since'
    : item.removed
      ? ' · question removed'
      : '';
  return `  ${item.id} · ${item.state} · ${askAnswerText(item)}${by}${changed}`;
}

interface ListedMessage {
  author: string;
  deleted?: boolean;
  name?: string;
  text: string;
}

interface ListedBoardAnchor {
  board?: string;
  nodes?: { board: string; path: string }[];
  offset?: { x: number; y: number };
  page: string;
  x: number;
  y: number;
}

interface ListedThread {
  anchor:
    | { blockId: string; blockIds?: string[]; diagram?: DiagramAnchor; quote: string }
    | ListedBoardAnchor
    | SlideAnchor
    | StoryboardAnchor
    | WhiteboardAnchor;
  changes?: string[];
  files?: Record<string, string>;
  id: string;
  messages: ListedMessage[];
  stale?: boolean;
  status: string;
  unread?: boolean;
  waitingOn: string | null;
}

interface ListedGroup {
  evidenceUpdated: boolean;
  id: string;
  kind?: 'verify';
  rejectThreads: number;
  title?: string;
  verdict: 'pending' | 'pass' | 'reject';
}

interface ListedChoice {
  byRecommendation: boolean;
  choice: string | null;
  id: string;
  kind: 'choose';
  threads: number;
}

interface ListedRound {
  id: string;
  state: 'open' | 'submitted' | 'closed';
  submitted?: string;
  title?: string;
}

function choiceText(group: ListedChoice) {
  const answer = group.choice
    ? `${group.choice}${group.byRecommendation ? ' by recommendation' : ''}`
    : 'no choice';
  const comments = group.threads ? ` (${plural(group.threads, 'comment')})` : '';
  return `  ${group.id} → ${answer}${comments}`;
}

function roundText(round: ListedRound) {
  const state =
    round.state === 'submitted' && round.submitted ? `submitted ${round.submitted}` : round.state;
  return `  ${round.id}${round.title ? ` (${round.title})` : ''}: ${state}`;
}

const VERDICT_TEXT = { pass: 'passed', reject: 'rejected', pending: 'waiting for a verdict' };
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

function groupText(group: ListedGroup) {
  const parts = [
    VERDICT_TEXT[group.verdict],
    group.evidenceUpdated ? 'evidence replaced since the last verdict' : '',
    group.rejectThreads ? `${plural(group.rejectThreads, 'open reject thread')}` : '',
  ];
  return `  ${group.id}${group.title ? ` (${group.title})` : ''}: ${parts.filter(Boolean).join(' · ')}`;
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);
const percent = (value: number) => `${Math.round(value * 100)}%`;

function anchorLines(thread: ListedThread): string[] {
  const anchor = thread.anchor;
  if ('clipId' in anchor) return [`  on clip ${anchor.clipId}`];
  if ('slideId' in anchor) return [`  on slide ${anchor.slideId}`];
  if ('elementIds' in anchor)
    return [
      `  on elements ${anchor.elementIds.join(', ')}${anchor.page ? ` on page ${anchor.page}` : ''}`,
    ];
  if ('blockId' in anchor) {
    const ids = anchor.blockIds ?? [anchor.blockId];
    const at = anchor.diagram ? ` at ${diagramLabel(anchor.diagram, false)}` : '';
    return [
      `  on ${ids.length > 1 ? 'blocks' : 'block'} ${ids.join(', ')}${at}${anchor.quote ? ` "${clip(anchor.quote, 120)}"` : ''}`,
    ];
  }
  const file = anchor.board ? thread.files?.[anchor.board] : undefined;
  const where = anchor.board ? `, board ${anchor.board}${file ? ` (${file})` : ''}` : '';
  const lines = [`  on page ${anchor.page}${where} at ${anchor.x},${anchor.y}`];
  anchor.nodes?.forEach((node, index) => {
    const offset =
      index === 0 && anchor.offset
        ? ` at ${percent(anchor.offset.x)}, ${percent(anchor.offset.y)}`
        : '';
    lines.push(`  node ${node.board}: ${node.path}${offset}`);
  });
  if (thread.stale) lines.push('  the board changed since this comment; the node may have moved');
  return lines;
}

function threadText(thread: ListedThread) {
  const state = [
    thread.status,
    thread.unread === undefined ? '' : thread.unread ? 'unread' : 'read',
    thread.waitingOn ? `waiting on ${thread.waitingOn}` : '',
    thread.changes?.length ? thread.changes.join(', ') : '',
    thread.stale ? 'stale' : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const lines = [`thread ${thread.id} (${state})`, ...anchorLines(thread)];
  for (const message of thread.messages) {
    const who = message.name ? `${message.author} (${message.name})` : message.author;
    lines.push(
      `  ${who}: ${message.deleted ? '[deleted]' : message.text.replaceAll('\n', '\n    ')}`,
    );
  }
  return lines.join('\n');
}

function nextLines(value: Record<string, unknown>) {
  return ((value.next as { label: string; command: string }[] | undefined) ?? []).map(
    ({ label, command }) => `${label}: ${command}`,
  );
}

export function commentText(value: Record<string, unknown>): string | null {
  if (value.type === 'comment-summary') {
    const threads = value.summary as { unread: number; waitingOnAgent: number; total?: number };
    const head = threads.unread
      ? `${plural(threads.unread, 'unread thread')}, ${threads.waitingOnAgent} waiting on you`
      : 'nothing unread';
    const asks = (value.summary as { asks?: AskCounts }).asks;
    const askLine =
      asks && (asks.submitted || asks.draft || asks.settled)
        ? [`Asks: ${asks.submitted} to apply, ${asks.draft} draft, ${asks.settled} settled`]
        : [];
    return [`Comments on ${value.artifact}: ${head}`, ...askLine, ...nextLines(value)].join('\n');
  }
  if (value.type === 'comment-section' && value.section === 'asks') {
    const items = (value.items as AskItem[]) ?? [];
    const counts = (value.summary as { asks: AskCounts }).asks;
    const settled = counts.settled ? ` (${counts.settled} settled)` : '';
    const head = counts.submitted
      ? `${counts.submitted} to apply${settled}`
      : `nothing to apply${settled}`;
    return [
      `Comment list: ${value.artifact} · ${head}`,
      `Asks · ${head}`,
      ...items.map((item) =>
        askText({ ...item, definition: item.definition ?? { id: item.id, prompt: '' } }),
      ),
      ...nextLines(value),
    ].join('\n');
  }
  if (value.type === 'ask-answered') {
    const item = value.item as AskItem;
    return item.state === 'unanswered'
      ? `Cleared the answer to ${item.id}`
      : `Recorded the answer to ${item.id} as a draft ${askAnswerText(item)}`;
  }
  if (value.type === 'asks-submitted')
    return [
      `Submitted ${plural((value.asks as string[]).length, 'answer')} on ${value.artifact}: ${(value.asks as string[]).join(', ')}`,
      ...nextLines(value),
    ].join('\n');
  if (value.type === 'asks-withdrawn')
    return `Withdrew the submission on ${value.artifact}; ${(value.asks as string[]).join(', ')} are drafts again`;
  if (value.type === 'ask-settled') return `Settled ${(value.item as AskItem).id}`;
  if (value.type === 'verify-items') {
    const claims = (value.claims as ReportClaim[]) ?? [];
    const gaps = (value.gaps as { id: string; status: string; title: string }[]) ?? [];
    return [
      `Verify report ${value.artifact}: ${plural(claims.length, 'claim')}, ${plural(gaps.length, 'gap')}`,
      ...claims.map(
        (claim) =>
          `  ${claim.id} · ${claim.status} · ${claim.title} (artboard group ${claim.group})`,
      ),
      ...gaps.map((gap) => `  ${gap.id} · ${gap.status} · ${gap.title}`),
      ...(value.legacyGaps
        ? [
            'Unverified items without IDs: generate the report again with verify-report to waive them.',
          ]
        : []),
    ].join('\n');
  }
  if (value.type === 'gap-waived')
    return value.unchanged
      ? `${value.gap} was already waived (thread ${value.threadId})`
      : `Waived ${value.gap} (thread ${value.threadId})`;
  if (value.type === 'comment-section') {
    const items = (value.items as ReturnType<typeof threadPreview>[]) ?? [];
    if (value.section !== 'threads')
      return [
        `${value.section} on ${value.artifact}: ${items.length}`,
        ...items.map((item) => `  ${JSON.stringify(item)}`),
      ].join('\n');
    return [
      items.length
        ? `${plural(items.length, 'thread')} on ${value.artifact}`
        : `No unread threads on ${value.artifact}.`,
      ...items.map(
        (item) =>
          `  ${item.id} · ${item.status}${item.waitingOn ? ` · waiting on ${item.waitingOn}` : ''} · ${plural(item.messageCount, 'message')} · "${item.preview}"`,
      ),
      ...nextLines(value),
    ].join('\n');
  }
  if (value.type === 'comment-delivery') {
    const threads = (value.threads as ListedThread[]) ?? [];
    return [
      threads.length
        ? threads.map(threadText).join('\n\n')
        : `No unread threads on ${value.artifact}.`,
      ...nextLines(value),
    ].join('\n\n');
  }
  if (value.type === 'verdict-recorded')
    return `Recorded ${value.verdict} on ${value.claim ? `${value.claim}, artboard group ` : ''}${value.group} (thread ${value.threadId})`;
  if (value.type === 'verdicts-recorded')
    return `Recorded ${value.verdict} on ${((value.groups as { group: string }[]) ?? []).map(({ group }) => group).join(', ') || 'no groups'}`;
  if (value.type === 'comment-ack')
    return value.result === 'acknowledged'
      ? `Acknowledged ${value.receipt}`
      : `Already acknowledged ${value.receipt}`;
  if (value.type === 'comments') {
    const threads = (value.threads as ListedThread[] | undefined) ?? [];
    const all = (value.groups as (ListedGroup | ListedChoice)[] | undefined) ?? [];
    const groups = all.filter((g): g is ListedGroup => g.kind !== 'choose');
    const choices = all.filter((g): g is ListedChoice => g.kind === 'choose');
    const rounds = (value.rounds as ListedRound[] | undefined) ?? [];
    const head = threads.length
      ? threads.map(threadText).join('\n\n')
      : value.all
        ? `No comments on ${value.artifact}.`
        : `No new comments on ${value.artifact}.`;
    return [
      head,
      groups.length ? `Verify groups:\n${groups.map(groupText).join('\n')}` : '',
      choices.length ? `Choice groups:\n${choices.map(choiceText).join('\n')}` : '',
      rounds.length ? `Rounds:\n${rounds.map(roundText).join('\n')}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');
  }
  if (value.type === 'comment-added')
    return `Added thread ${value.threadId} (message ${value.messageId})`;
  if (value.type === 'comment-replied')
    return `Replied in thread ${value.threadId} (message ${value.messageId})`;
  if (value.type === 'comment-resolved') return `Resolved thread ${value.threadId}`;
  if (value.type === 'comment-read') return `Confirmed ${value.confirmed} comment changes`;
  if (value.type === 'choice-recorded')
    return value.board
      ? `Recorded ${value.board} for ${value.group}`
      : `Cleared the choice in ${value.group}`;
  if (value.type === 'round-submitted')
    return `${value.submitted ? 'Submitted' : 'Withdrew'} round ${value.round}`;
  return null;
}

export const commentCommand: CommandSpec = {
  name: 'comment',
  summary: 'Read and answer artifact comments',
  usage: [
    'list    --artifact <slides|storyboard>/<id> [--all]',
    'list    --artifact <document|artboard|whiteboard>/<id> [--section threads|groups|rounds | --sections all] [--detail] [--all] [--session <id>]',
    'read    --artifact <document|artboard|whiteboard>/<id> --thread <threadId> [--session <id>]',
    'ack     --artifact <document|artboard|whiteboard>/<id> --receipt <receipt> [--session <id>]',
    'add     --artifact document/<id> --block <blockId> [--quote <text> | --node <id> | --edge <From->To[#n]>] [--text <text>]',
    'add     --artifact artboard/<id> --board <boardId> [--x <px> --y <px>] [--text <text>]',
    'add     --artifact storyboard/<id> --clip <clipId> [--text <text>]',
    'add     --artifact slides/<id> --slide <slideId> [--text <text>]',
    'add     --artifact whiteboard/<id> --elements <id1,id2> | --element <id> [--page <id>] [--text <text>]',
    'reply   --artifact <document|artboard|slides|storyboard|whiteboard>/<id> --thread <threadId> [--text <text>]',
    'resolve --artifact <document|artboard|slides|storyboard|whiteboard>/<id> --thread <threadId>',
    'choose  --artifact artboard/<id> --group <groupId> (--board <boardId> | --clear)',
    'submit  --artifact artboard/<id> --round <roundId> [--withdraw]',
    'list    --artifact document/<id> --section asks [--detail]',
    'answer  --artifact document/<id> --ask <askId> (--choice <optionId> | --text <answer> | --clear)',
    'submit  --artifact document/<id> [--withdraw]',
    'note    --artifact document/<id> --ask <askId> --text <what changed>',
    'pass    --artifact artboard/<id> (--group <groupId> | --all) [--text <note>]',
    'reject  --artifact artboard/<id> --group <groupId> --text <reason>',
    'list    --artifact document/<report> --kind verify',
    'pass    --artifact document/<report> (--claim <claimId> | --all) [--text <note>]',
    'reject  --artifact document/<report> --claim <claimId> --text <reason>',
    'waive   --artifact document/<report> --gap <gapId> [--text <reason>]',
  ],
  details:
    'list previews what changed for this session and marks nothing read; --section threads lists each unread thread. --detail (or --sections all --detail) and read --thread deliver complete threads with a receipt: after using every delivered message, run ack --receipt. A later human reply stays unread. Without --text, add and reply read the message from stdin.',
  options: {
    'artifact': { type: 'string', value: '<type>/<id>', help: 'The artifact to comment on' },
    'clip': { type: 'string', value: '<clipId>', help: 'add: the storyboard clip to comment on' },
    'slide': { type: 'string', value: '<slideId>', help: 'add: the slide to comment on' },
    'all': { type: 'boolean', help: 'list: every thread, not only what changed' },
    'peek': {
      type: 'boolean',
      help: 'list: preview only (the default); kept for older instructions',
    },
    'session': {
      type: 'string',
      value: '<id>',
      help: 'list, read, ack: the reader whose receipts these are',
    },
    'section': {
      type: 'string',
      value: '<threads|groups|rounds>',
      help: 'list: read one review collection',
    },
    'sections': {
      type: 'string',
      value: '<all>',
      help: 'list: read every review collection; with --detail, deliver them',
    },
    'detail': { type: 'boolean', help: 'list: deliver the complete threads with a receipt' },
    'limit': { type: 'string', value: '<n>', help: 'list: threads per page (1–100, default 10)' },
    'cursor': { type: 'string', value: '<cursor>', help: 'list: continue a captured page' },
    'status': {
      type: 'string',
      value: '<open|resolved>',
      help: 'list: only threads with this status',
    },
    'waiting-on': {
      type: 'string',
      value: '<agent|human|any>',
      help: 'list: only threads waiting on this side',
    },
    'kind': {
      type: 'string',
      value: '<verify|choose>',
      help: 'list --section groups: only this kind of artboard group',
    },
    'choice-state': {
      type: 'string',
      value: '<chosen|empty>',
      help: 'list --section groups: only choice groups with or without an answer',
    },
    'receipt': {
      type: 'string',
      value: '<receipt>',
      help: 'ack: confirm exactly the threads that delivery held',
    },
    'snapshot': {
      type: 'string',
      value: '<snapshot>',
      help: 'list: read a captured snapshot; read: a saved JSON list from an older CLI',
    },
    'block': { type: 'string', value: '<blockId>', help: 'add: the document block to comment on' },
    'elements': {
      type: 'string',
      value: '<id1,id2>',
      help: 'add: selected whiteboard element IDs',
    },
    'element': { type: 'string', value: '<id>', help: 'add: same as --elements' },
    'node': { type: 'string', value: '<id>', help: 'add: a node inside the Mermaid block --block' },
    'edge': {
      type: 'string',
      value: '<From->To[#n]>',
      help: 'add: an edge inside the Mermaid block --block; #2 is the second edge between the same nodes',
    },
    'page': {
      type: 'string',
      value: '<pageId>',
      help: 'add: whiteboard page ID (defaults to main)',
    },
    'quote': {
      type: 'string',
      value: '<text>',
      help: 'add: the text in the block the comment is about',
    },
    'board': { type: 'string', value: '<boardId>', help: 'add: the artboard board to comment on' },
    'x': { type: 'string', value: '<px>', help: 'add: horizontal position on the board' },
    'y': { type: 'string', value: '<px>', help: 'add: vertical position on the board' },
    'thread': {
      type: 'string',
      value: '<threadId>',
      help: 'read, reply, resolve: the thread',
      dashValue: /^-[\w-]{9}$/,
    },
    'text': { type: 'string', value: '<text>', help: 'add, reply: the message' },
    'group': { type: 'string', value: '<groupId>', help: 'choose: the choice group' },
    'clear': { type: 'boolean', help: 'choose: clear the choice instead of naming a board' },
    'round': { type: 'string', value: '<roundId>', help: 'submit: the round' },
    'ask': { type: 'string', value: '<askId>', help: 'answer, note: the document ask' },
    'claim': {
      type: 'string',
      value: '<claimId>',
      help: 'pass, reject: a verify report human review',
    },
    'gap': { type: 'string', value: '<gapId>', help: 'waive: a verify report unverified item' },
    'choice': { type: 'string', value: '<optionId>', help: 'answer: the option the human chose' },
    'withdraw': { type: 'boolean', help: 'submit: withdraw the submission' },
  },
  positionals: 1,
  view: (value) => {
    if (value.type === 'comment-section')
      return { items: (value.items as Record<string, unknown>[] | undefined) ?? [] };
    if (value.type === 'comment-delivery')
      return {
        items: (value.threads as Record<string, unknown>[] | undefined) ?? [],
        scalar: String(value.receipt),
      };
    if (value.type === 'comment-ack') return { scalar: String(value.result) };
    if (value.type === 'comments')
      return { items: (value.threads as Record<string, unknown>[] | undefined) ?? [] };
    return typeof value.threadId === 'string' ? { scalar: value.threadId } : null;
  },
  run: ({ values, positionals, projectDir }, emit) =>
    comment(
      {
        projectDir,
        action: positionals[0],
        artifact: values.artifact as string | undefined,
        all: values.all as boolean | undefined,
        detail: values.detail as boolean | undefined,
        cursor: values.cursor as string | undefined,
        limit: values.limit as string | undefined,
        status: values.status as string | undefined,
        waitingOn: values['waiting-on'] as string | undefined,
        kind: values.kind as string | undefined,
        choiceState: values['choice-state'] as string | undefined,
        receipt: values.receipt as string | undefined,
        section: values.section as string | undefined,
        sections: values.sections as string | undefined,
        clip: values.clip as string | undefined,
        slide: values.slide as string | undefined,
        elements: values.elements as string | undefined,
        element: values.element as string | undefined,
        node: values.node as string | undefined,
        edge: values.edge as string | undefined,
        page: values.page as string | undefined,
        peek: values.peek as boolean | undefined,
        session: values.session as string | undefined,
        snapshot: values.snapshot as string | undefined,
        block: values.block as string | undefined,
        quote: values.quote as string | undefined,
        thread: values.thread as string | undefined,
        text: values.text as string | undefined,
        board: values.board as string | undefined,
        group: values.group as string | undefined,
        clear: values.clear as boolean | undefined,
        ask: values.ask as string | undefined,
        claim: values.claim as string | undefined,
        gap: values.gap as string | undefined,
        choice: values.choice as string | undefined,
        round: values.round as string | undefined,
        withdraw: values.withdraw as boolean | undefined,
        x: values.x as string | undefined,
        y: values.y as string | undefined,
      },
      emit,
    ),
  text: commentText,
};
