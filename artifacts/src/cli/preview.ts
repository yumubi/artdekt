import { detectAgent } from '../server/agent';
import { isLoopbackUrl, isPreviewId, LOOPBACK_URL_ERROR } from '../shared/preview';
import type { CommandSpec } from './command';
import { readerSession } from './comment';
import { createDelivery, deliveryFor } from './comment-deliveries';
import { CliError, invocation } from './paths';
import { serverClient } from './server';
import type { Emit } from './start';

const ACTIONS = ['open', 'list', 'comments', 'reply', 'resolve', 'ack'] as const;
type Action = (typeof ACTIONS)[number];

interface PreviewOptions {
  action?: string;
  agent?: string;
  all?: boolean;
  detail?: boolean;
  id?: string;
  projectDir: string;
  receipt?: string;
  text?: string;
  thread?: string;
  url?: string;
}

interface Message {
  author: string;
  deleted?: boolean;
  id: string;
  name?: string;
  text: string;
}
interface Thread {
  anchor: { route: string; selector: string; text: string; viewport: { h: number; w: number } };
  id: string;
  messages: Message[];
  receipts?: string[];
  status: string;
}

/** One line per thread and one per message, as 1.111.4 prints them. */
function threadLines(threads: Thread[]) {
  return threads.flatMap(({ id, status, anchor, messages }) => [
    `${id} [${status}] · ${anchor.route} · ${anchor.selector}${anchor.text ? ` "${anchor.text}"` : ''} · ${anchor.viewport.w}x${anchor.viewport.h}`,
    ...messages
      .filter((message) => !message.deleted)
      .map(
        (message) =>
          `  ${message.id} ${message.author === 'human' ? 'human' : (message.name ?? 'agent')}: ${message.text}`,
      ),
  ]);
}

export async function preview(options: PreviewOptions, emit: Emit): Promise<number> {
  const action = ACTIONS.find((name) => name === options.action) as Action | undefined;
  if (!action) throw new CliError(`preview needs an action: ${ACTIONS.join(', ')}`);
  const id = options.id ?? 'dev';
  if (!isPreviewId(id)) throw new CliError('--id must be lowercase letters, digits and hyphens');
  if (options.detail)
    throw new CliError('--detail is not supported for this operation.', {
      code: 'E_OPTION_UNSUPPORTED',
    });
  if (action === 'open' && (!options.url || !isLoopbackUrl(options.url)))
    throw new CliError(LOOPBACK_URL_ERROR);
  if ((action === 'reply' || action === 'resolve') && !options.thread)
    throw new CliError(`preview ${action} needs --thread <id>`);
  if (action === 'reply' && !options.text?.trim())
    throw new CliError('preview reply needs --text <message>');
  if (action === 'ack' && !options.receipt) throw new CliError('preview ack needs --receipt <id>');
  const server = serverClient(options.projectDir);
  const call = async (route: string, body: Record<string, unknown>) => {
    const { status, json } = await server.call('POST', route, body);
    if (status === 404 && typeof json.error !== 'string')
      throw new CliError(
        `The running artifacts server is older than this CLI. Run \`${invocation()} start --project-dir ${server.project}\` to replace it, then run this again.`,
      );
    if (status < 200 || status >= 300) throw new CliError(json.error || `HTTP ${status}`);
    return json;
  };
  const comments = `/api/agent/preview/${id}/comments`;
  const artifact = `preview/${id}`;
  const agent = options.agent ?? detectAgent(process.env) ?? undefined;
  if (action === 'open') {
    const json = await call(`/api/agent/preview/${id}/open`, { url: options.url });
    emit({ type: 'preview-open', action, ...json });
    return 0;
  }
  if (action === 'list') {
    emit({
      type: 'preview-list',
      action,
      previews: (await call('/api/agent/preview/list', {})).previews,
    });
    return 0;
  }
  const session = readerSession({});
  if (action === 'comments') {
    const listed = await call(comments, { op: 'receipt-list', session, all: !!options.all });
    const threads = listed.threads as Thread[];
    const receipt = options.all
      ? undefined
      : threads.length || Array.isArray(listed.baseline)
        ? createDelivery(
            options.projectDir,
            artifact,
            session,
            [
              ...threads.flatMap((thread) => thread.receipts ?? []),
              ...((listed.baseline as string[] | null) ?? []),
            ],
            Array.isArray(listed.baseline),
          )
        : undefined;
    emit({
      type: 'preview-comments',
      action,
      id,
      threads: threads.map(({ receipts: _receipts, ...thread }) => thread),
      lines: threadLines(threads),
      ...(receipt ? { receipt } : {}),
    });
    return 0;
  }
  if (action === 'ack') {
    const delivery = deliveryFor(options.projectDir, artifact, session, options.receipt!);
    if (!delivery.acknowledged) {
      await call(comments, {
        op: 'confirm-read',
        session,
        receipts: delivery.tokens,
        initialize: delivery.initialize,
      });
      delivery.markAcknowledged();
    }
    emit({ type: 'preview-ack', action, id, receipt: options.receipt });
    return 0;
  }
  const json = await call(comments, {
    op: action,
    threadId: options.thread,
    ...(action === 'reply' ? { text: options.text } : {}),
    ...(agent ? { agent } : {}),
    session,
  });
  emit({ type: `preview-${action}`, action, id, thread: options.thread, ...json });
  return 0;
}

export function previewText(value: Record<string, unknown>): string | null {
  const id = value.id as string | undefined;
  switch (value.type) {
    case 'preview-open': {
      return [
        `Preview open: READY · preview/${id}`,
        `Target: ${value.url}`,
        `Upstream: ${value.upstreamAlive ? 'online' : 'offline'}`,
        `Open: ${value.open}`,
        ...(value.upstreamAlive
          ? []
          : [`  Upstream ${value.url} is not listening yet; start your dev server and reload.`]),
      ].join('\n');
    }
    case 'preview-list': {
      const previews = (value.previews as { id: string; url: string }[]) ?? [];
      return [
        'Preview list: OK',
        ...(previews.length
          ? previews.map((entry) => `  ${entry.id} · ${new URL(entry.url).href}`)
          : ['  No previews.']),
      ].join('\n');
    }
    case 'preview-comments': {
      const lines = (value.lines as string[]) ?? [];
      return [
        `Preview comments: OK · preview/${id}`,
        ...(value.receipt ? [`Receipt: ${value.receipt}`] : []),
        ...(lines.length ? lines.map((line) => `  ${line}`) : ['  No unread preview comments.']),
      ].join('\n');
    }
    case 'preview-ack': {
      return `Preview ack: OK · preview/${id}\nReceipt: ${value.receipt}\n  Acknowledged receipt ${value.receipt}`;
    }
    case 'preview-reply': {
      return `Preview reply: OK · preview/${id}\n  Replied to preview/${id} thread ${value.thread}`;
    }
    case 'preview-resolve': {
      return `Preview resolve: OK · preview/${id}\n  Resolved preview/${id} thread ${value.thread}`;
    }
    default: {
      return null;
    }
  }
}

export const previewCommand: CommandSpec = {
  name: 'preview',
  summary: 'Manage local dev server previews (open, list, comments, reply, resolve, ack)',
  usage: [
    'open --url <http://localhost:port> [--id dev]',
    'list',
    'comments [--id dev] [--all] [--agent <name>]',
    'reply --thread <id> --text <message> [--id dev] [--agent <name>]',
    'resolve --thread <id> [--id dev] [--agent <name>]',
    'ack --receipt <id> [--id dev] [--agent <name>]',
  ],
  details:
    'A preview proxies a dev server on this machine and lets the reader comment on its elements. comments delivers unread threads with a receipt; after using them, run ack --receipt. comment list/read/ack/reply/resolve --artifact preview/<id> read the same threads.',
  options: {
    id: { type: 'string', value: '<id>', help: 'Preview id (default: dev)' },
    url: {
      type: 'string',
      value: '<http://localhost:port>',
      help: 'Local loopback dev server URL',
    },
    all: { type: 'boolean', help: 'Include all threads, not just unread ones' },
    thread: {
      type: 'string',
      value: '<id>',
      help: 'Comment thread ID for reply/resolve',
      dashValue: /^-[\w-]{9}$/,
    },
    text: { type: 'string', value: '<message>', help: 'Reply message text' },
    receipt: { type: 'string', value: '<id>', help: 'Review receipt ID to acknowledge' },
    agent: { type: 'string', value: '<name>', help: 'Agent name for comments/replies' },
    detail: {
      type: 'boolean',
      help: 'Not supported for previews: comments already delivers whole threads',
    },
  },
  positionals: 1,
  run: ({ values, positionals, projectDir }, emit) =>
    preview(
      {
        projectDir,
        action: positionals[0],
        id: values.id as string | undefined,
        url: values.url as string | undefined,
        all: values.all as boolean | undefined,
        thread: values.thread as string | undefined,
        text: values.text as string | undefined,
        receipt: values.receipt as string | undefined,
        agent: values.agent as string | undefined,
        detail: values.detail as boolean | undefined,
      },
      emit,
    ),
  view: (value) =>
    value.type === 'preview-comments'
      ? {
          items: (value.threads as Record<string, unknown>[]) ?? [],
          ...(value.receipt ? { scalar: String(value.receipt) } : {}),
        }
      : value.type === 'preview-list'
        ? { items: (value.previews as Record<string, unknown>[]) ?? [] }
        : value.type === 'preview-open'
          ? { scalar: String(value.open) }
          : null,
  text: previewText,
};
