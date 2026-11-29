import http from 'node:http';
import type { AddressInfo } from 'node:net';
import zlib from 'node:zlib';

import { afterEach, expect, test } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';

import { PREVIEW_BRIDGE_PATH } from '../src/server/preview-bridge';
import { createPreviewProxies, probeUpstream } from '../src/server/preview-proxy';

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

async function upstream() {
  const server = http.createServer((req, res) => {
    if (req.url === '/gz') {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Encoding': 'gzip',
      });
      res.end(zlib.gzipSync('<html><head><title>gz</title></head><body>压缩页</body></html>'));
      return;
    }
    if (req.url === '/api') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
      return;
    }
    if (req.url === '/bare') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<p>no head</p>');
      return;
    }
    const page = Buffer.from(
      `<!doctype html><html><head><meta charset="utf-8"><title>结算</title></head><body><button id="pay">立即支付</button> ${req.headers.host}</body></html>`,
    );
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "script-src 'self'",
      'Content-Length': String(page.length),
    });
    res.end(page);
  });
  const sockets = new WebSocketServer({ server });
  sockets.on('connection', (socket) => socket.on('message', (data) => socket.send(`echo:${data}`)));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        sockets.close();
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  return { url: `http://localhost:${port}`, port, server };
}

const get = (url: string, headers: Record<string, string> = {}) =>
  fetch(url, { headers }).then(async (res) => ({
    status: res.status,
    headers: res.headers,
    body: await res.text(),
  }));

test('HTML through the proxy carries the bridge script and loses its script policy', async () => {
  const dev = await upstream();
  const proxies = createPreviewProxies();
  closers.push(() => proxies.close());
  const { origin, port } = await proxies.ensure('/project', 'dev', dev.url);
  expect(origin).toBe(`http://127.0.0.1:${port}`);
  const page = await get(`${origin}/`);
  expect(page.status).toBe(200);
  expect(page.body).toMatch(
    /^<!doctype html><html><head><script src="\/__artdekt\/preview-bridge\.js"><\/script><meta charset/,
  );
  expect(page.headers.get('content-security-policy')).toBe("frame-ancestors 'none'");
  expect(page.body).toContain(`localhost:${dev.port}`);
  const gz = await get(`${origin}/gz`);
  expect(gz.body).toContain(
    `<head><script src="${PREVIEW_BRIDGE_PATH}"></script><title>gz</title>`,
  );
  expect(gz.body).toContain('压缩页');
  expect((await get(`${origin}/bare`)).body).toBe(
    `<script src="${PREVIEW_BRIDGE_PATH}"></script><p>no head</p>`,
  );
  const api = await get(`${origin}/api`);
  expect(api.body).toBe('{"ok":true}');
  const bridge = await get(`${origin}${PREVIEW_BRIDGE_PATH}`);
  expect(bridge.headers.get('content-type')).toContain('javascript');
  expect(bridge.body).toContain('artdekt:preview');
});

test('WebSocket messages pass through for hot reload', async () => {
  const dev = await upstream();
  const proxies = createPreviewProxies();
  closers.push(() => proxies.close());
  const { port } = await proxies.ensure('/project', 'dev', dev.url);
  const socket = new WebSocket(`ws://127.0.0.1:${port}/hmr`);
  closers.push(() => socket.close());
  await new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  const reply = new Promise((resolve) => socket.once('message', (data) => resolve(String(data))));
  socket.send('update');
  expect(await reply).toBe('echo:update');
});

test('a stopped dev server shows the offline page and probes as offline', async () => {
  const dev = await upstream();
  const proxies = createPreviewProxies();
  closers.push(() => proxies.close());
  const { origin } = await proxies.ensure('/project', 'dev', dev.url);
  expect(await probeUpstream(dev.url)).toEqual({ online: true });
  await new Promise<void>((resolve) => {
    dev.server.closeAllConnections();
    dev.server.close(() => resolve());
  });
  const offline = await get(`${origin}/`);
  expect(offline.status).toBe(502);
  expect(offline.body).toContain('ECONNREFUSED');
  expect(offline.body).toContain(PREVIEW_BRIDGE_PATH);
  expect(await probeUpstream(dev.url)).toEqual({ online: false, error: 'ECONNREFUSED' });
});

test('the proxy keeps its port when rebound and refuses foreign hosts', async () => {
  const first = await upstream();
  const second = await upstream();
  const proxies = createPreviewProxies();
  closers.push(() => proxies.close());
  const a = await proxies.ensure('/project', 'dev', first.url);
  const b = await proxies.ensure('/project', 'dev', second.url);
  expect(b.port).toBe(a.port);
  expect((await get(`${b.origin}/`)).body).toContain(`localhost:${second.port}`);
  const other = await proxies.ensure('/project', 'app2', first.url);
  expect(other.port).not.toBe(a.port);
  // A page on another name for this address (DNS rebinding) is refused.
  const foreign = await new Promise<number>((resolve) => {
    http
      .get(
        { host: '127.0.0.1', port: a.port, path: '/', headers: { Host: 'evil.example:80' } },
        (res) => {
          res.resume();
          resolve(res.statusCode!);
        },
      )
      .end();
  });
  expect(foreign).toBe(403);
});

const SHELL = ['http://localhost:27419', 'http://127.0.0.1:27419'];

async function hostile() {
  const seen: { origin?: string; url?: string }[] = [];
  const server = http.createServer((req, res) => {
    seen.push({ origin: req.headers.origin, url: req.url });
    if (req.url === '/gbk') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=gbk' });
      // 「你好」 in GBK.
      res.end(
        Buffer.concat([
          Buffer.from('<html><head></head><body>'),
          Buffer.from([0xc4, 0xe3, 0xba, 0xc3]),
          Buffer.from('</body></html>'),
        ]),
      );
      return;
    }
    if (req.url === '/login') {
      res.writeHead(302, {
        Location: `http://localhost:${(server.address() as AddressInfo).port}/signin?next=%2F`,
      });
      res.end();
      return;
    }
    if (req.url === '/zstd') {
      res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Encoding': 'zstd' });
      res.end(Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 1, 2, 3]));
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'text/html',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy': "frame-ancestors 'none'",
    });
    res.end(
      `<html><head></head><body>accept-encoding=${req.headers['accept-encoding'] ?? ''}</body></html>`,
    );
  });
  const sockets = new WebSocketServer({ server });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        sockets.close();
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  return {
    url: `http://localhost:${(server.address() as AddressInfo).port}`,
    seen,
    port: (server.address() as AddressInfo).port,
  };
}

test('another site cannot drive the dev server through the proxy', async () => {
  const dev = await hostile();
  const proxies = createPreviewProxies();
  closers.push(() => proxies.close());
  const { port } = await proxies.ensure('/project', 'dev', dev.url, SHELL);
  const request = (headers: Record<string, string>, method = 'POST') =>
    new Promise<number>((resolve) => {
      http
        .request(
          {
            host: '127.0.0.1',
            port,
            path: '/api',
            method,
            headers: { Host: `127.0.0.1:${port}`, ...headers },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode!);
          },
        )
        .end('{}');
    });
  expect(await request({ Origin: 'https://evil.example' })).toBe(403);
  expect(dev.seen.filter(({ origin }) => origin === 'https://evil.example')).toEqual([]);
  // The previewed page itself keeps working, and the dev server sees its own origin.
  expect(await request({ Origin: `http://127.0.0.1:${port}` })).toBe(200);
  expect(dev.seen.at(-1)!.origin).toBe(`http://localhost:${dev.port}`);
  const socket = new WebSocket(`ws://127.0.0.1:${port}/hmr`, {
    headers: { Origin: 'https://evil.example' },
  });
  const refused = await new Promise<boolean>((resolve) => {
    socket.once('open', () => resolve(false));
    socket.once('error', () => resolve(true));
    socket.once('unexpected-response', () => resolve(true));
  });
  socket.terminate();
  expect(refused).toBe(true);
});

test('pages may be framed only by the preview shell, whatever the dev server says', async () => {
  const dev = await hostile();
  const proxies = createPreviewProxies();
  closers.push(() => proxies.close());
  const { origin } = await proxies.ensure('/project', 'dev', dev.url, SHELL);
  const page = await fetch(`${origin}/`, {
    headers: { 'Accept-Encoding': 'gzip, deflate, br, zstd' },
  });
  expect(page.headers.get('x-frame-options')).toBeNull();
  expect(page.headers.get('content-security-policy')).toBe(`frame-ancestors ${SHELL.join(' ')}`);
  // Only encodings the proxy can open are asked for.
  expect(await page.text()).not.toContain('zstd');
  const bridge = await fetch(`${origin}${PREVIEW_BRIDGE_PATH}`).then((res) => res.text());
  expect(bridge).toContain(JSON.stringify(SHELL));
});

test('the page keeps its bytes, its redirects stay inside the preview, and unknown encodings pass through', async () => {
  const dev = await hostile();
  const proxies = createPreviewProxies();
  closers.push(() => proxies.close());
  const { origin } = await proxies.ensure('/project', 'dev', dev.url, SHELL);
  const gbk = Buffer.from(await (await fetch(`${origin}/gbk`)).arrayBuffer());
  expect(gbk.includes(Buffer.from([0xc4, 0xe3, 0xba, 0xc3]))).toBe(true);
  expect(gbk.toString('latin1')).toContain(
    `<head><script src="${PREVIEW_BRIDGE_PATH}"></script></head>`,
  );
  const login = await fetch(`${origin}/login`, { redirect: 'manual' });
  expect(login.headers.get('location')).toBe(`${origin}/signin?next=%2F`);
  const zstd = await fetch(`${origin}/zstd`);
  expect(zstd.headers.get('content-encoding')).toBe('zstd');
});
