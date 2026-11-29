import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

import { afterEach, expect, test } from 'vitest';

import { type ArtifactsServer, startArtifactsServer } from '../src/server/app';
import { tempRoot } from './helpers';

const closers: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

async function devServer() {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(
      '<html><head><title>结算</title></head><body><button id="pay">立即支付</button></body></html>',
    );
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  closers.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  return { url: `http://localhost:${(server.address() as AddressInfo).port}`, server };
}

async function start(extra: { publicOrigin?: string } = {}) {
  const project = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'preview-api-')));
  const root = path.join(project, '.artdekt', 'artifacts');
  fs.mkdirSync(root, { recursive: true });
  const { viewer } = tempRoot();
  const server = await startArtifactsServer({
    root,
    viewerDir: viewer,
    host: '127.0.0.1',
    urlHost: 'localhost',
    debounceMs: 20,
    ...extra,
  });
  closers.push(async () => {
    await server.close();
    fs.rmSync(project, { recursive: true, force: true });
  });
  return { server, project };
}

const base = (s: ArtifactsServer) => `http://127.0.0.1:${s.port}`;
const call = async (
  s: ArtifactsServer,
  route: string,
  body?: unknown,
  headers: Record<string, string> = {},
) => {
  const res = await fetch(`${base(s)}${route}${route.includes('?') ? '&' : '?'}key=${s.token}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, json: (await res.json().catch(() => ({}))) as Record<string, any> };
};
const page = (s: ArtifactsServer) => ({
  Origin: base(s),
  Cookie: `artdekt_artifacts_${s.port}=${s.token}`,
});
const anchor = {
  route: '/',
  viewport: { w: 388, h: 532 },
  kind: 'element',
  rect: { x: 8, y: 88, w: 69, h: 25 },
  selector: 'button#pay',
  tag: 'button',
  text: '立即支付',
};

test('the terminal opens a preview and the page reads it, comments, and the agent answers', async () => {
  const dev = await devServer();
  const { server, project } = await start();
  expect(
    (await call(server, '/api/agent/preview/dev/open', { url: 'http://example.com' })).json.error,
  ).toContain('local loopback http URL');
  const opened = await call(server, '/api/agent/preview/dev/open', { url: dev.url });
  expect(opened.status, JSON.stringify(opened.json)).toBe(200);
  expect(opened.json).toMatchObject({ id: 'dev', url: dev.url, upstreamAlive: true });
  expect(opened.json.open).toBe(
    `http://localhost:${server.port}/preview/dev?project=${encodeURIComponent(project)}`,
  );
  expect(fs.existsSync(path.join(project, '.artdekt', 'preview', 'dev', 'preview.json'))).toBe(
    true,
  );
  expect((await call(server, '/api/agent/preview/list', {})).json.previews).toEqual([
    { id: 'dev', url: dev.url, viewport: 'full' },
  ]);

  const state = await call(server, '/api/dev-preview/dev', undefined, page(server));
  expect(state.status, JSON.stringify(state.json)).toBe(200);
  expect(state.json).toMatchObject({
    id: 'dev',
    url: dev.url,
    viewport: 'full',
    upstream: { online: true },
    threads: [],
  });
  const proxied = await fetch(`${state.json.proxy}/`).then((res) => res.text());
  expect(proxied).toContain('preview-bridge.js');

  const created = await call(
    server,
    '/api/dev-preview/dev/comments',
    { op: 'create', anchor, text: '默认样式太丑了' },
    page(server),
  );
  expect(created.status, JSON.stringify(created.json)).toBe(200);
  const threadId = created.json.threads[0].id;

  const session = 'claude:abc';
  const listed = await call(server, '/api/agent/preview/dev/comments', {
    op: 'receipt-list',
    session,
  });
  expect(listed.json.threads.map((thread: { id: string }) => thread.id)).toEqual([threadId]);
  const receipts = listed.json.threads.flatMap((thread: { receipts: string[] }) => thread.receipts);
  expect(
    (
      await call(server, '/api/agent/preview/dev/comments', {
        op: 'confirm-read',
        session,
        receipts,
      })
    ).json.confirmed,
  ).toBeGreaterThan(0);
  expect(
    (await call(server, '/api/agent/preview/dev/comments', { op: 'receipt-list', session })).json
      .threads,
  ).toEqual([]);
  expect(
    (
      await call(server, '/api/agent/preview/dev/comments', {
        op: 'reply',
        threadId,
        text: '已改成主色按钮',
        agent: 'Claude Code',
        session,
      })
    ).status,
  ).toBe(200);
  await call(server, '/api/agent/preview/dev/comments', { op: 'resolve', threadId });
  const after = await call(server, '/api/dev-preview/dev', undefined, page(server));
  expect(after.json.threads[0]).toMatchObject({ status: 'resolved' });
  expect(after.json.threads[0].messages.map((m: { author: string }) => m.author)).toEqual([
    'human',
    'agent',
  ]);

  const rebound = await call(
    server,
    '/api/dev-preview/dev/config',
    { viewport: 'mobile' },
    page(server),
  );
  expect(rebound.json).toMatchObject({ viewport: 'mobile', proxy: state.json.proxy });
});

test('a stopped dev server reads as offline with its error', async () => {
  const dev = await devServer();
  const { server } = await start();
  await call(server, '/api/agent/preview/dev/open', { url: dev.url });
  await new Promise<void>((resolve) => {
    dev.server.closeAllConnections();
    dev.server.close(() => resolve());
  });
  const state = await call(server, '/api/dev-preview/dev', undefined, page(server));
  expect(state.json.upstream).toEqual({ online: false, error: 'ECONNREFUSED' });
  const opened = await call(server, '/api/agent/preview/dev/open', { url: dev.url });
  expect(opened.json).toMatchObject({ upstreamAlive: false });
});

test('a server reachable beyond this machine does not serve previews', async () => {
  const dev = await devServer();
  const { server } = await start({ publicOrigin: 'https://artdekt.example' });
  const opened = await call(server, '/api/agent/preview/dev/open', { url: dev.url });
  expect(opened.status).toBe(404);
  expect((await call(server, '/api/dev-preview/dev', undefined, page(server))).status).not.toBe(
    200,
  );
});

test('the preview page is served on this machine with its proxy allowed as a frame', async () => {
  const { server } = await start();
  const res = await fetch(`${base(server)}/preview/dev?project=x`, {
    headers: { 'Sec-Fetch-Site': 'none' },
  });
  expect(res.status).toBe(200);
  expect(await res.text()).toContain('<title>');
  expect(res.headers.get('content-security-policy')).toMatch(
    /frame-src 'self'[^;]* http:\/\/127\.0\.0\.1:\*/,
  );
  expect(res.headers.get('referrer-policy')).toBe('same-origin');
  const remote = await start({ publicOrigin: 'https://artdekt.example' });
  const hidden = await fetch(`${base(remote.server)}/preview/dev?key=${remote.server.token}`);
  expect(hidden.status).toBe(404);
});

test('the proxy shares the page host, so dev server cookies are not cross-site, and only the shell may frame it', async () => {
  const dev = await devServer();
  const { server } = await start();
  await call(server, '/api/agent/preview/dev/open', { url: dev.url });
  const res = await new Promise<{ status: number; body: string }>((resolve) => {
    http
      .get(
        {
          host: '127.0.0.1',
          port: server.port,
          path: `/api/dev-preview/dev?key=${server.token}`,
          headers: { Host: `localhost:${server.port}`, Cookie: page(server).Cookie },
        },
        (answer) => {
          let body = '';
          answer.on('data', (chunk) => (body += chunk));
          answer.on('end', () => resolve({ status: answer.statusCode!, body }));
        },
      )
      .end();
  });
  expect(res.status, res.body).toBe(200);
  const state = JSON.parse(res.body);
  expect(state.proxy).toMatch(/^http:\/\/localhost:\d+$/);
  const port = new URL(state.proxy).port;
  const framed = await fetch(`http://127.0.0.1:${port}/`);
  expect(framed.headers.get('content-security-policy')).toBe(
    `frame-ancestors http://localhost:${server.port} http://127.0.0.1:${server.port}`,
  );
  const shell = await fetch(`${base(server)}/preview/dev?project=x`, {
    headers: { 'Sec-Fetch-Site': 'none' },
  });
  expect(shell.headers.get('content-security-policy')).toMatch(
    /frame-src [^;]*http:\/\/localhost:\*/,
  );
});
