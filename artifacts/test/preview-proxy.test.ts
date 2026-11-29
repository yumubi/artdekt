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
  expect(page.headers.get('content-security-policy')).toBeNull();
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
