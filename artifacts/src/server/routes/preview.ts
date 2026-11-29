import type http from 'node:http';
import path from 'node:path';

import { isObject, waitingOn } from '../../shared/comments';
import {
  isLoopbackUrl,
  isPreviewId,
  LOOPBACK_URL_ERROR,
  PREVIEW_VIEWPORTS,
  type PreviewViewport,
} from '../../shared/preview';
import type { ServerContext } from '../context';
import { sendJson } from '../http';
import {
  asPreviewAgentOp,
  asPreviewHumanOp,
  previewCommentsOf,
  PreviewError,
} from '../preview-comments';
import { listPreviews, readPreviewConfig, writePreviewConfig } from '../preview-config';
import { createPreviewProxies, type PreviewProxies, probeUpstream } from '../preview-proxy';
import { remoteCommentCursor } from '../remote-identity';
import {
  refreshRequestStorageAdmission,
  requestStorageAdmission,
} from '../storage/request-admission';
import { readCommentBody } from './comments';
import type { HttpRoute } from './table';

const STATE = /^\/api\/dev-preview\/([a-z0-9][a-z0-9-]{0,63})$/;
const HUMAN = /^\/api\/dev-preview\/([a-z0-9][a-z0-9-]{0,63})\/(comments|config)$/;
const AGENT = /^\/api\/agent\/preview\/([a-z0-9][a-z0-9-]{0,63})\/(comments|open)$/;
const AGENT_LIST = '/api/agent/preview/list';
const COMMENT_SESSION = /^[A-Z0-9][\w.:-]{0,127}$/i;
const RECEIPT_TOKEN = /^[\w-]{43}$/;

const proxies = new WeakMap<ServerContext, PreviewProxies>();
const proxiesOf = (ctx: ServerContext) => {
  let found = proxies.get(ctx);
  if (!found) proxies.set(ctx, (found = createPreviewProxies()));
  return found;
};

export async function closePreviewProxies(ctx: ServerContext) {
  await proxies.get(ctx)?.close();
  proxies.delete(ctx);
}

/** The preview shell's origins: the page frames the proxy and is the only party its bridge trusts. */
function shellOf(req: http.IncomingMessage, ctx: ServerContext) {
  const port = /:(\d+)$/.exec(req.headers.host ?? '')?.[1] ?? String(ctx.port);
  return { port, origins: [`http://localhost:${port}`, `http://127.0.0.1:${port}`] };
}

/** The proxy under the page's own host name, so its cookies are same-site with the shell. */
const proxyOrigin = (req: http.IncomingMessage, port: number) =>
  `http://${req.headers.host?.startsWith('localhost:') ? 'localhost' : '127.0.0.1'}:${port}`;

/** `<project>/.artdekt/artifacts` is the served root; previews live beside it. */
export const projectOf = (ctx: ServerContext) => path.resolve(ctx.root, '../..');

/**
 * A preview shows a dev server on this machine: only a loopback server, and never a request a
 * linked device forwarded, may open it.
 */
function assertLocal(req: http.IncomingMessage, ctx: ServerContext) {
  if (!ctx.loopback || remoteCommentCursor(req, 'local') !== 'local')
    throw new PreviewError(404, 'Previews open only on this machine');
}

function fail(res: http.ServerResponse, error: unknown) {
  if (error instanceof PreviewError) sendJson(res, error.status, { error: error.message });
  else if (error instanceof SyntaxError) sendJson(res, 400, { error: 'Invalid JSON body' });
  else sendJson(res, 500, { error: 'Preview request failed' });
}

const configOf = (ctx: ServerContext, id: string) => {
  const config = readPreviewConfig(projectOf(ctx), id);
  if (!config)
    throw new PreviewError(404, `preview/${id} not found; run preview open --url <dev server>`);
  return config;
};

const publicThread = <T extends { messages: { avatar?: string }[] }>(thread: T) => ({
  ...thread,
  waitingOn: waitingOn(thread as never),
  messages: thread.messages.map(({ avatar: _avatar, ...message }) => message),
});

async function state(req: http.IncomingMessage, ctx: ServerContext, id: string) {
  const project = projectOf(ctx);
  const config = configOf(ctx, id);
  const proxy = await proxiesOf(ctx).ensure(project, id, config.url, shellOf(req, ctx).origins);
  const upstream = await probeUpstream(config.url);
  const comments = previewCommentsOf(ctx, project, id);
  comments.sync();
  return {
    id,
    url: config.url,
    viewport: config.viewport,
    proxy: proxyOrigin(req, proxy.port),
    upstream,
    threads: comments.current().threads,
  };
}

/** The page reads the preview: its target, whether the dev server answers, and its comments. */
export const previewStateRoute: HttpRoute<ServerContext> = {
  path: STATE,
  methods: ['GET'],
  auth: 'viewer',
  async handle(req, res, ctx, { match }) {
    res.setHeader('Cache-Control', 'no-store');
    try {
      assertLocal(req, ctx);
      sendJson(res, 200, await state(req, ctx, match[1]!));
    } catch (error) {
      fail(res, error);
    }
  },
};

/** The page writes comments and repoints the preview (the offline panel's rebind). */
export const previewHumanRoute: HttpRoute<ServerContext> = {
  path: HUMAN,
  methods: ['POST'],
  auth: 'same-origin',
  async handle(req, res, ctx, { key, match }) {
    res.setHeader('Cache-Control', 'no-store');
    try {
      assertLocal(req, ctx);
      const body = await readCommentBody(req);
      await refreshRequestStorageAdmission(req);
      if (!ctx.isAuthorized(req, key)) throw new PreviewError(403, 'Forbidden');
      const id = match[1]!;
      const project = projectOf(ctx);
      const config = configOf(ctx, id);
      if (match[2] === 'config') {
        if (!isObject(body)) throw new PreviewError(400, 'Invalid preview settings');
        const url = body.url === undefined ? config.url : body.url;
        const viewport = body.viewport === undefined ? config.viewport : body.viewport;
        if (typeof url !== 'string' || !isLoopbackUrl(url))
          throw new PreviewError(400, LOOPBACK_URL_ERROR);
        if (!PREVIEW_VIEWPORTS.includes(viewport as PreviewViewport))
          throw new PreviewError(400, 'viewport must be full, mobile or tablet');
        writePreviewConfig(project, id, { url, viewport: viewport as PreviewViewport });
        ctx.broadcast({ type: 'change', artifact: `preview/${id}`, files: ['preview.json'] });
        sendJson(res, 200, await state(req, ctx, id));
        return;
      }
      const op = asPreviewHumanOp(body);
      if (!op) throw new PreviewError(400, 'Invalid preview comment operation');
      const store = previewCommentsOf(ctx, project, id);
      if (op.op !== 'create') {
        store.sync();
        if (!store.current().threads.some((thread) => thread.id === op.threadId))
          throw new PreviewError(404, 'Preview comment thread not found');
      }
      const comments = store.apply(op, requestStorageAdmission(req));
      ctx.broadcast({ type: 'change', artifact: `preview/${id}`, files: ['comments.json'] });
      // Session watchers hear of it at once, as for a comments.json the artifact watcher sees.
      ctx.mount?.commentFileChanged?.(`preview/${id}`);
      sendJson(res, 200, { threads: comments.threads });
    } catch (error) {
      fail(res, error);
    }
  },
};

const agentName = (body: Record<string, unknown>) =>
  typeof body.agent === 'string' && body.agent.trim() && body.agent.length <= 100
    ? body.agent
    : undefined;

/** The terminal: open or repoint a preview, list them, and read and answer their comments. */
export const previewAgentRoute: HttpRoute<ServerContext> = {
  path: (pathname) => (pathname === AGENT_LIST ? [pathname, '', 'list'] : AGENT.exec(pathname)),
  methods: ['POST'],
  auth: 'agent',
  async handle(req, res, ctx, { key, match }) {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const body = await readCommentBody(req);
      if (!isObject(body)) throw new PreviewError(400, 'Invalid preview request');
      await refreshRequestStorageAdmission(req);
      if (!ctx.isAuthorized(req, key) || !ctx.agentOk(req, key))
        throw new PreviewError(403, 'Forbidden');
      assertLocal(req, ctx);
      const project = projectOf(ctx);
      if (match[2] === 'list') {
        sendJson(res, 200, {
          previews: listPreviews(project).map(({ id, url, viewport }) => ({ id, url, viewport })),
        });
        return;
      }
      const id = match[1]!;
      if (!isPreviewId(id)) throw new PreviewError(400, 'Invalid preview id');
      if (match[2] === 'open') {
        if (typeof body.url !== 'string' || !isLoopbackUrl(body.url))
          throw new PreviewError(400, LOOPBACK_URL_ERROR);
        const viewport = readPreviewConfig(project, id)?.viewport ?? 'full';
        writePreviewConfig(project, id, { url: body.url, viewport });
        await proxiesOf(ctx).ensure(project, id, body.url, shellOf(req, ctx).origins);
        const upstream = await probeUpstream(body.url);
        const host = req.headers.host?.replace(/^127\.0\.0\.1(?=:)/, 'localhost') ?? 'localhost';
        sendJson(res, 200, {
          id,
          url: body.url,
          upstreamAlive: upstream.online,
          ...(upstream.error ? { upstreamError: upstream.error } : {}),
          open: `http://${host}/preview/${id}?project=${encodeURIComponent(project)}`,
        });
        return;
      }
      configOf(ctx, id);
      const store = previewCommentsOf(ctx, project, id);
      const admit = requestStorageAdmission(req);
      const agent = agentName(body);
      const session =
        typeof body.session === 'string' && COMMENT_SESSION.test(body.session)
          ? body.session
          : undefined;
      const reader = session ? { scope: remoteCommentCursor(req, 'local'), session } : undefined;
      if (body.op === 'receipt-list' || body.op === 'confirm-read') {
        if (!reader) throw new PreviewError(400, 'A valid comment session is required');
        if (body.op === 'receipt-list') {
          const { entries, baseline } = store.receiptSnapshot(reader, body.all === true);
          sendJson(res, 200, {
            baseline,
            threads: entries.map(({ thread, ...rest }) => ({ ...publicThread(thread), ...rest })),
          });
          return;
        }
        const tokens = body.receipts;
        if (
          !Array.isArray(tokens) ||
          !tokens.every((token) => typeof token === 'string' && RECEIPT_TOKEN.test(token))
        )
          throw new PreviewError(400, 'Expected comment receipt tokens');
        sendJson(res, 200, {
          confirmed: store.confirmReads(
            reader,
            tokens as string[],
            admit,
            body.initialize === true,
          ),
        });
        return;
      }
      if (body.op === 'list') {
        sendJson(res, 200, {
          type: 'comments',
          artifact: `preview/${id}`,
          threads: store
            .list(remoteCommentCursor(req, agent ?? 'Agent'), body.all === true, admit)
            .map(publicThread),
        });
        return;
      }
      const parsed = asPreviewAgentOp(body);
      const op =
        parsed?.op === 'reply' && reader
          ? { ...parsed, answers: store.readMessageIds(reader, parsed.threadId) }
          : parsed;
      if (!op) throw new PreviewError(400, 'Invalid preview agent comment operation');
      if (op.op !== 'add') {
        store.sync();
        if (!store.current().threads.some((thread) => thread.id === op.threadId))
          throw new PreviewError(404, 'Preview comment thread not found');
      }
      const { threadId, messageId } = store.applyAgent(op, agent, admit);
      ctx.broadcast({ type: 'change', artifact: `preview/${id}`, files: ['comments.json'] });
      // Session watchers hear of it at once, as for a comments.json the artifact watcher sees.
      ctx.mount?.commentFileChanged?.(`preview/${id}`);
      sendJson(res, 200, { threadId, ...(messageId ? { messageId } : {}) });
    } catch (error) {
      fail(res, error);
    }
  },
};
