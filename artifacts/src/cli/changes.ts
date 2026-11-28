import fs from 'node:fs';

import type { documentChanges } from '../server/document-changes';
import { ARTIFACT_LOCATOR_SOURCE } from '../shared/ids';
import type { CommandSpec } from './command';
import { quoted, readerSession } from './comment';
import {
  createDelivery,
  deliveryFor,
  readSnapshot,
  saveSeenVersion,
  saveSnapshot,
  seenVersion,
  serverInstance,
} from './comment-deliveries';
import { CliError, invocation } from './paths';
import { serverClient } from './server';

const ARTIFACT = new RegExp(`^document/${ARTIFACT_LOCATOR_SOURCE}$`);

type Changes = Awaited<ReturnType<typeof documentChanges>>;

type Baseline = 'acknowledged' | 'agent' | 'creation' | 'all';

interface ChangedBlock {
  after?: string | null;
  before?: string | null;
  blockId: string;
  changes: number;
  lastChangedAt: string | null;
}

interface Captured {
  baseline: Baseline;
  from: string;
  items: ChangedBlock[];
  to: string;
  unlocated: number;
}

const BASELINE_TEXT: Record<Baseline, string> = {
  acknowledged: 'since the version you last acknowledged',
  agent: 'since the agent last wrote',
  creation: 'since the document was created',
  all: 'in the whole retained history',
};

function reviewText(value: Record<string, unknown>): string | null {
  if (value.type === 'changes-ack')
    return value.result === 'acknowledged'
      ? `Acknowledged human changes up to ${value.version}`
      : 'Already acknowledged';
  if (value.type !== 'changes-preview' && value.type !== 'changes-delivery') return null;
  const items = value.items as ChangedBlock[];
  const lines = [
    `${items.length ? `${items.length} changed ${items.length === 1 ? 'block' : 'blocks'}` : 'No human changes'} ${BASELINE_TEXT[value.baseline as Baseline]} in ${value.artifact}`,
  ];
  for (const item of items) {
    const when = item.lastChangedAt ? `  last ${item.lastChangedAt}` : '';
    lines.push(
      `Block ${item.blockId}  ${item.changes} ${item.changes === 1 ? 'change' : 'changes'}${when}`,
    );
    if (value.type === 'changes-delivery') {
      lines.push(`  before: ${item.before ?? '(not in the document)'}`);
      lines.push(`  after:  ${item.after ?? '(removed)'}`);
    }
  }
  if (value.unlocated) lines.push(`${value.unlocated} human operations are not inside a block.`);
  const page = value.page as { returned: number; total: number; hasMore: boolean } | undefined;
  if (page?.hasMore) lines.push(`Showing ${page.returned} of ${page.total}.`);
  if (value.receipt) lines.push(`Receipt ${value.receipt}`);
  for (const step of (value.next as { label: string; command: string }[] | undefined) ?? [])
    lines.push(`${step.label}: ${step.command}`);
  return lines.join('\n');
}

function changesText(value: Record<string, unknown>): string | null {
  const review = reviewText(value);
  if (review !== null) return review;
  if (value.type !== 'document-changes') return null;
  const result = value as unknown as Changes;
  const lines = [`Change history of ${value.artifact}`];
  if (result.shallow) lines.push('The server retains only part of this history.');
  if ('versions' in result) {
    lines.push(`Latest version ${result.latest}`, `Earliest version ${result.earliest}`);
    for (const { version, source, timestamp, ...rest } of result.versions) {
      const author = 'author' in rest && rest.author ? ` (${rest.author})` : '';
      lines.push(
        `${version}  ${source}${author}${timestamp ? `  ${new Date(timestamp * 1000).toISOString()}` : ''}`,
      );
    }
  } else {
    lines.push(`From ${result.from}`, `To ${result.to}`);
    if (result.empty) lines.push('No recorded human changes in this range.');
    if (result.unknownChanges)
      lines.push(`${result.unknownChanges} history entries have an unknown author.`);
    for (const change of result.changes) {
      const time = change.timestamp ? `  ${new Date(change.timestamp * 1000).toISOString()}` : '';
      lines.push(`Human peer ${change.author.peer}  change ${change.id}${time}`);
      for (const { blockId, treeId, operations } of change.blocks) {
        const block = blockId ? `Block ${blockId}, tree ${treeId}` : `Tree ${treeId}`;
        lines.push(`  ${block}  ${operations.map(({ id, type }) => `${id} ${type}`).join(', ')}`);
      }
      for (const { id, container, type } of change.unlocated)
        lines.push(`  Unlocated operation ${id} ${type} in ${container}`);
    }
  }
  return lines.join('\n');
}

// invocation() is already a shell-ready prefix; only the arguments after it need quoting.
const commandLine = (
  artifact: string,
  projectDir: string,
  session: string,
  action: 'ack' | null,
  ...args: string[]
) =>
  [
    invocation(),
    ...[
      'changes',
      ...(action ? [action] : []),
      '--artifact',
      artifact,
      '--project-dir',
      projectDir,
      '--session',
      session,
      ...args,
    ].map(quoted),
  ].join(' ');

function saveFile(file: string, value: unknown) {
  let fd: number;
  try {
    fd = fs.openSync(file, 'wx', 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST')
      throw new CliError(`${file} already exists; --save writes a new file only`, {
        code: 'E_FILE_EXISTS',
      });
    throw error;
  }
  try {
    fs.writeFileSync(fd, `${JSON.stringify(value, null, 2)}\n`);
  } finally {
    fs.closeSync(fd);
  }
}

// Groups the human changes by block, newest last, with the block's LiteXML before and after.
function changedBlocks(result: Record<string, any>): { items: ChangedBlock[]; unlocated: number } {
  const byBlock = new Map<string, ChangedBlock>();
  let unlocated = 0;
  for (const change of result.changes as {
    blocks: { blockId?: string }[];
    timestamp: number | null;
    unlocated: unknown[];
  }[]) {
    unlocated += change.unlocated.length;
    const at = change.timestamp ? new Date(change.timestamp * 1000).toISOString() : null;
    for (const { blockId } of change.blocks) {
      if (!blockId) {
        unlocated++;
        continue;
      }
      const item = byBlock.get(blockId) ?? { blockId, changes: 0, lastChangedAt: null };
      item.changes++;
      item.lastChangedAt = at ?? item.lastChangedAt;
      byBlock.set(blockId, item);
    }
  }
  const sources = (result.sources ?? {}) as Record<
    string,
    { before: string | null; after: string | null }
  >;
  return {
    items: [...byBlock.values()].map((item) => ({ ...item, ...sources[item.blockId] })),
    unlocated,
  };
}

export const changesCommand: CommandSpec = {
  name: 'changes',
  summary: 'Preview, read and acknowledge human document edits, or inspect recorded versions',
  usage: [
    '--artifact document/<id> [--detail [--save <file>]] [--all] [--limit <n> --cursor <cursor>] [--session <id>]',
    'ack --artifact document/<id> --receipt <receipt> [--session <id>]',
    '--artifact document/<id> --versions [--json]',
    '--artifact document/<id> --from <version> [--to <version>] [--json]',
  ],
  positionals: 1,
  options: {
    artifact: { type: 'string', value: 'document/<id>', help: 'The document to inspect' },
    detail: {
      type: 'boolean',
      help: 'Deliver every changed block before and after, with a receipt to acknowledge',
    },
    all: { type: 'boolean', help: 'Read the whole retained history; needs no receipt' },
    save: {
      type: 'string',
      value: '<file>',
      help: 'Also write the result to a new file (mode 600)',
    },
    limit: { type: 'string', value: '<n>', help: 'Blocks per preview page, 1 to 100 (default 10)' },
    cursor: { type: 'string', value: '<cursor>', help: 'Continue a preview from its More command' },
    receipt: {
      type: 'string',
      value: '<receipt>',
      help: 'ack: the receipt a --detail read printed',
    },
    session: { type: 'string', value: '<id>', help: 'The reader whose baseline to use' },
    versions: { type: 'boolean', help: 'List recorded document versions' },
    from: { type: 'string', value: '<version>', help: 'Starting version from --versions' },
    to: {
      type: 'string',
      value: '<version>',
      help: 'Ending version, defaults to the latest version',
    },
  },
  async run({ values, positionals, projectDir }, emit) {
    const { artifact, versions, from, to } = values;
    if (typeof artifact !== 'string' || !ARTIFACT.test(artifact))
      throw new CliError('--artifact must be document/<id>');
    const action = positionals[0];
    if (action !== undefined && action !== 'ack')
      throw new CliError(`Unknown changes action ${action}; the only action is ack`);
    const reviewing =
      values.detail || values.all || values.save || values.limit || values.cursor || values.receipt;
    if (versions || from !== undefined || to !== undefined) {
      if (action || reviewing)
        throw new CliError(
          '--versions, --from and --to inspect history; leave out the review options.',
        );
      if (versions ? from !== undefined || to !== undefined : !from)
        throw new CliError('Use --versions or specify --from with optional --to.');
    }
    const server = serverClient(projectDir);
    const call = async (body: Record<string, unknown>) => {
      const { status, json } = await server.call('POST', `/api/agent/${artifact}/changes`, body);
      if (status === 404 && typeof json.error !== 'string')
        throw new CliError(
          `The running artifacts server does not support changes. Start an updated server with \`${invocation()} start --project-dir ${server.project}\`.`,
        );
      if (status < 200 || status >= 300)
        throw new CliError(typeof json.error === 'string' ? json.error : `HTTP ${status}`, {
          ...(typeof json.code === 'string' ? { reason: json.code } : {}),
        });
      return json as Record<string, any>;
    };
    if (versions || from !== undefined) {
      emit(await call({ versions, from, to }));
      return 0;
    }

    const session = readerSession({ session: values.session as string | undefined });
    if (action === 'ack') {
      if (typeof values.receipt !== 'string')
        throw new CliError('changes ack needs --receipt <receipt>');
      const delivery = deliveryFor(projectDir, artifact, session, values.receipt);
      const version = delivery.tokens[0]!;
      if (!delivery.acknowledged) {
        saveSeenVersion(projectDir, artifact, session, version);
        delivery.markAcknowledged();
      }
      emit({
        type: 'changes-ack',
        artifact,
        session,
        version,
        result: delivery.acknowledged ? 'unchanged' : 'acknowledged',
      });
      return 0;
    }

    const limit = values.limit === undefined ? 10 : Number(values.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      throw new CliError('--limit must be a whole number from 1 to 100');
    let offset = 0;
    let captured: Captured;
    let instanceOf: Promise<string> | undefined;
    const instance = () => (instanceOf ??= serverInstance(server));
    if (typeof values.cursor === 'string') {
      const current = await instance();
      const position = readSnapshot<{ snapshot: string; offset: number }>(
        projectDir,
        artifact,
        session,
        current,
        values.cursor,
      );
      offset = position.offset;
      captured = readSnapshot<Captured>(projectDir, artifact, session, current, position.snapshot);
    } else {
      const history = await call({ versions: true });
      const read = async (start: string) => call({ from: start, sources: true });
      let baseline: Baseline;
      let result: Record<string, any> | null = null;
      const seen = values.all ? null : seenVersion(projectDir, artifact, session);
      if (seen) {
        try {
          result = await read(seen);
          baseline = 'acknowledged';
        } catch (error) {
          // A version from history that is no longer retained falls back to the next baseline.
          if (!(error instanceof CliError)) throw error;
        }
      }
      if (!result) {
        const agent = values.all
          ? undefined
          : (history.versions as { source: string; version: string }[]).find(
              ({ source }) => source === 'agent',
            );
        // Created means the document as the server first loaded it: the oldest session start.
        const created = [...(history.versions as { source: string; version: string }[])]
          .reverse()
          .find(({ source }) => source === 'session');
        baseline = values.all ? 'all' : agent ? 'agent' : 'creation';
        result = await read(
          agent?.version ?? (values.all ? undefined : created?.version) ?? history.earliest,
        );
      }
      const blocks = changedBlocks(result);
      captured = { baseline: baseline!, from: result.from, to: result.to, ...blocks };
    }

    const reviewArgs = (action: 'ack' | null, ...args: string[]) =>
      commandLine(artifact, projectDir, session, action, ...args);
    let value: Record<string, unknown>;
    if (values.detail) {
      // A delivery is complete: every changed block, so acknowledging it can move the baseline to `to`.
      value = {
        type: 'changes-delivery',
        artifact,
        session,
        baseline: captured.baseline,
        from: captured.from,
        to: captured.to,
        items: captured.items,
        unlocated: captured.unlocated,
        ...(captured.baseline === 'all'
          ? {}
          : (() => {
              const receipt = createDelivery(projectDir, artifact, session, [captured.to], false);
              return {
                receipt,
                next: [{ label: 'Acknowledge', command: reviewArgs('ack', '--receipt', receipt) }],
              };
            })()),
      };
    } else {
      const page = captured.items
        .slice(offset, offset + limit)
        .map(({ before: _before, after: _after, ...item }) => item);
      const hasMore = offset + limit < captured.items.length;
      const current = hasMore ? await instance() : '';
      const snapshot = hasMore
        ? saveSnapshot(projectDir, artifact, session, current, captured)
        : null;
      value = {
        type: 'changes-preview',
        artifact,
        session,
        baseline: captured.baseline,
        from: captured.from,
        to: captured.to,
        items: page,
        unlocated: captured.unlocated,
        page: { returned: page.length, total: captured.items.length, hasMore },
        next: [
          ...(snapshot
            ? [
                {
                  label: 'More',
                  command: reviewArgs(
                    null,
                    ...(values.all ? ['--all'] : []),
                    '--limit',
                    String(limit),
                    '--cursor',
                    saveSnapshot(projectDir, artifact, session, current, {
                      snapshot,
                      offset: offset + limit,
                    }),
                  ),
                },
              ]
            : []),
          ...(captured.items.length
            ? [
                {
                  label: 'Read',
                  command: reviewArgs(null, ...(values.all ? ['--all'] : []), '--detail'),
                },
              ]
            : []),
        ],
      };
    }
    if (typeof values.save === 'string') saveFile(values.save, value);
    emit(value);
    return 0;
  },
  text: changesText,
  view: (value) =>
    value.type === 'changes-preview' || value.type === 'changes-delivery'
      ? {
          items: value.items as Record<string, unknown>[],
          ...(typeof value.receipt === 'string' ? { scalar: value.receipt } : {}),
        }
      : value.type === 'changes-ack'
        ? { scalar: value.result as string }
        : null,
};
