import http from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import net from 'node:net';
import zlib from 'node:zlib';

import { PREVIEW_BRIDGE_PATH, previewBridge } from './preview-bridge';

const PROBE_MS = 1500;
const MAX_HTML_BYTES = 32 * 1024 * 1024;
const SCRIPT = `<script src="${PREVIEW_BRIDGE_PATH}"></script>`;
const HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-connection',
  'transfer-encoding',
  'upgrade',
  'te',
  'trailer',
]);
// The dev server's own framing rules would block the preview shell; the proxy sets its own.
const POLICY = new Set([
  'content-security-policy',
  'content-security-policy-report-only',
  'x-frame-options',
]);
// Only encodings the proxy can open, so an HTML page can always take the bridge.
const ENCODINGS = 'gzip, deflate, br';

/**
 * Insert the bridge into the page's bytes, leaving every other byte as it was: the page may be
 * in any charset. Tags are ASCII, so a latin1 view finds them without decoding the text.
 */
export function injectBridgeBytes(page: Buffer): Buffer {
  const view = page.toString('latin1');
  const at = (pattern: RegExp) => {
    const match = pattern.exec(view);
    return match ? match.index + match[0].length : -1;
  };
  const head = at(/<head(?:\s[^>]*)?>/i);
  const offset = head >= 0 ? head : Math.max(at(/<html(?:\s[^>]*)?>/i), 0);
  return Buffer.concat([page.subarray(0, offset), Buffer.from(SCRIPT), page.subarray(offset)]);
}

/** Where the bridge goes: right after `<head>`, else after `<html>`, else first. */
export function injectBridge(html: string): string {
  const head = /<head(?:\s[^>]*)?>/i.exec(html);
  if (head)
    return (
      html.slice(0, head.index + head[0].length) + SCRIPT + html.slice(head.index + head[0].length)
    );
  const root = /<html(?:\s[^>]*)?>/i.exec(html);
  if (root)
    return (
      html.slice(0, root.index + root[0].length) + SCRIPT + html.slice(root.index + root[0].length)
    );
  return SCRIPT + html;
}

const errorCode = (error: unknown) =>
  ((error as NodeJS.ErrnoException).code ?? (error as Error).message ?? 'ERROR').slice(0, 64);

/** Whether a dev server answers at all; any HTTP response counts as online. */
export function probeUpstream(url: string): Promise<{ online: boolean; error?: string }> {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: PROBE_MS }, (res) => {
      res.resume();
      resolve({ online: true });
    });
    req.on('timeout', () =>
      req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' })),
    );
    req.on('error', (error) => resolve({ online: false, error: errorCode(error) }));
  });
}

const escapeHtml = (value: string) =>
  value.replaceAll(
    /[&<>"]/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]!,
  );

function offlinePage(target: string, code: string) {
  return `<!doctype html><html><head>${SCRIPT}<meta charset="utf-8"><title>offline</title></head><body data-artdekt-preview-offline="${escapeHtml(code)}"><p>Cannot reach ${escapeHtml(target)} (${escapeHtml(code)}).</p></body></html>`;
}

function decode(body: Buffer, encoding: string | undefined): Buffer {
  switch ((encoding ?? '').trim().toLowerCase()) {
    case 'gzip':
    case 'x-gzip': {
      return zlib.gunzipSync(body);
    }
    case 'br': {
      return zlib.brotliDecompressSync(body);
    }
    case 'deflate': {
      return zlib.inflateSync(body);
    }
    case '':
    case 'identity': {
      return body;
    }
    default: {
      throw new Error(`cannot open ${encoding}`);
    }
  }
}

interface Proxy {
  port: number;
  server: http.Server;
  /** Origins of the preview shell, the only page allowed to frame the proxy and talk to its bridge. */
  shell: string[];
  sockets: Set<Socket>;
  upstream: URL;
}

/**
 * One loopback proxy per preview. It only ever forwards to the dev server the preview names,
 * answers only requests addressed to itself (no DNS rebinding), and keeps its port when the
 * preview is pointed at another address.
 */
export function createPreviewProxies() {
  const proxies = new Map<string, Proxy>();
  const status = new Map<string, { online: boolean; error?: string }>();

  function start(key: string, upstream: URL, shell: string[]): Promise<Proxy> {
    const sockets = new Set<Socket>();
    const proxy: Proxy = { port: 0, server: http.createServer(), sockets, upstream, shell };
    const ownHost = (host: string | undefined) =>
      host === `127.0.0.1:${proxy.port}` || host === `localhost:${proxy.port}`;
    // A request another site makes must not reach the dev server dressed as its own page.
    const foreign = (origin: string | undefined) =>
      origin !== undefined &&
      origin !== `http://127.0.0.1:${proxy.port}` &&
      origin !== `http://localhost:${proxy.port}`;
    const upstreamHosts = () => {
      const port = proxy.upstream.port || '80';
      return new Set([`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`]);
    };
    // A redirect to the dev server's own address stays inside the preview.
    const location = (value: string, requestHost: string) => {
      try {
        const target = new URL(value);
        if (target.protocol === 'http:' && upstreamHosts().has(target.host))
          return `http://${requestHost}${target.pathname}${target.search}${target.hash}`;
      } catch {
        // A relative location already stays on the proxy.
      }
      return value;
    };
    const forwardHeaders = (headers: http.IncomingHttpHeaders) => {
      const next: http.OutgoingHttpHeaders = {};
      for (const [name, value] of Object.entries(headers))
        if (!HOP.has(name) && value !== undefined) next[name] = value;
      next.host = proxy.upstream.host;
      next['accept-encoding'] = ENCODINGS;
      if (typeof next.origin === 'string') next.origin = proxy.upstream.origin;
      if (typeof next.referer === 'string') {
        try {
          const referer = new URL(next.referer);
          next.referer = new URL(referer.pathname + referer.search, proxy.upstream).href;
        } catch {
          delete next.referer;
        }
      }
      return next;
    };
    proxy.server.on('connection', (socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
    });
    proxy.server.on('request', (req, res) => {
      if (!ownHost(req.headers.host) || foreign(req.headers.origin)) {
        res.writeHead(403).end();
        return;
      }
      if (req.url?.split('?')[0] === PREVIEW_BRIDGE_PATH) {
        res.writeHead(200, {
          'Content-Type': 'text/javascript; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(previewBridge(proxy.shell));
        return;
      }
      const frameAncestors = `frame-ancestors ${proxy.shell.length ? proxy.shell.join(' ') : "'none'"}`;
      const upstream = proxy.upstream;
      const outgoing = http.request(
        {
          host: upstream.hostname.replaceAll(/^\[|\]$/g, ''),
          port: upstream.port || 80,
          method: req.method,
          path: req.url,
          headers: forwardHeaders(req.headers),
        },
        (answer) => {
          status.set(key, { online: true });
          const headers: http.OutgoingHttpHeaders = {};
          for (const [name, value] of Object.entries(answer.headers))
            if (!HOP.has(name) && !POLICY.has(name) && value !== undefined) headers[name] = value;
          if (typeof headers.location === 'string')
            headers.location = location(headers.location, req.headers.host!);
          const html = /text\/html/i.test(String(answer.headers['content-type'] ?? ''));
          if (html) headers['content-security-policy'] = frameAncestors;
          if (!html || req.method === 'HEAD') {
            res.writeHead(answer.statusCode ?? 502, headers);
            answer.pipe(res);
            return;
          }
          const chunks: Buffer[] = [];
          let size = 0;
          answer.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > MAX_HTML_BYTES) answer.destroy(new Error('page too large'));
            else chunks.push(chunk);
          });
          answer.on('end', () => {
            const raw = Buffer.concat(chunks);
            let body: Buffer;
            try {
              body = decode(raw, answer.headers['content-encoding'] as string);
            } catch {
              // An encoding the proxy cannot open: pass the page through as it came.
              res.writeHead(answer.statusCode ?? 200, headers);
              res.end(raw);
              return;
            }
            const page = injectBridgeBytes(body);
            delete headers['content-encoding'];
            delete headers['content-length'];
            headers['content-length'] = page.length;
            res.writeHead(answer.statusCode ?? 200, headers);
            res.end(page);
          });
          answer.on('error', () => res.destroy());
        },
      );
      outgoing.on('error', (error) => {
        const code = errorCode(error);
        status.set(key, { online: false, error: code });
        if (res.headersSent) {
          res.destroy();
          return;
        }
        res.writeHead(502, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(offlinePage(upstream.origin, code));
      });
      req.pipe(outgoing);
    });
    // Hot reload: pass the WebSocket upgrade through byte for byte.
    proxy.server.on('upgrade', (req, socket, head) => {
      if (!ownHost(req.headers.host) || foreign(req.headers.origin)) {
        socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
        return;
      }
      const upstream = proxy.upstream;
      const target = net.connect(
        Number(upstream.port || 80),
        upstream.hostname.replaceAll(/^\[|\]$/g, ''),
      );
      const lines = [`${req.method} ${req.url} HTTP/1.1`];
      const headers = forwardHeaders(req.headers);
      headers.connection = 'Upgrade';
      headers.upgrade = req.headers.upgrade;
      for (const [name, value] of Object.entries(headers))
        for (const item of Array.isArray(value) ? value : [value])
          if (item !== undefined) lines.push(`${name}: ${item}`);
      target.on('connect', () => {
        target.write(`${lines.join('\r\n')}\r\n\r\n`);
        if (head.length) target.write(head);
        socket.pipe(target).pipe(socket);
      });
      const close = () => {
        socket.destroy();
        target.destroy();
      };
      target.on('error', close);
      socket.on('error', close);
      target.on('close', close);
      socket.on('close', close);
    });
    return new Promise((resolve, reject) => {
      proxy.server.once('error', reject);
      proxy.server.listen(0, '127.0.0.1', () => {
        proxy.port = (proxy.server.address() as AddressInfo).port;
        resolve(proxy);
      });
    });
  }

  return {
    /** Start or repoint the proxy for one preview; the port stays the same across repoints. */
    async ensure(project: string, id: string, url: string, shell: string[] = []) {
      const key = `${project}\0${id}`;
      const upstream = new URL(url);
      let proxy = proxies.get(key);
      if (proxy) {
        proxy.upstream = upstream;
        if (shell.length) proxy.shell = shell;
      } else {
        proxy = await start(key, upstream, shell);
        proxies.set(key, proxy);
      }
      return { port: proxy.port, origin: `http://127.0.0.1:${proxy.port}` };
    },
    get(project: string, id: string) {
      const proxy = proxies.get(`${project}\0${id}`);
      return proxy ? { port: proxy.port, origin: `http://127.0.0.1:${proxy.port}` } : null;
    },
    lastStatus(project: string, id: string) {
      return status.get(`${project}\0${id}`) ?? null;
    },
    async close() {
      await Promise.all(
        [...proxies.values()].map(
          (proxy) =>
            new Promise<void>((resolve) => {
              for (const socket of proxy.sockets) socket.destroy();
              proxy.server.close(() => resolve());
            }),
        ),
      );
      proxies.clear();
    },
  };
}

export type PreviewProxies = ReturnType<typeof createPreviewProxies>;
