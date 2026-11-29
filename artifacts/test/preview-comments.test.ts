import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, expect, test } from 'vitest';

import { createPreviewComments } from '../src/server/preview-comments';
import {
  listPreviews,
  previewDir,
  readPreviewConfig,
  writePreviewConfig,
} from '../src/server/preview-config';
import { isLoopbackUrl, isPreviewId, previewAnchors } from '../src/shared/preview';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function project() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'preview-comments-')));
  roots.push(root);
  fs.mkdirSync(path.join(root, '.artdekt', 'artifacts', '.state'), { recursive: true });
  return { root, stateDir: path.join(root, '.artdekt', 'artifacts', '.state') };
}

const anchor = {
  route: '/',
  viewport: { w: 388, h: 532 },
  kind: 'element' as const,
  rect: { x: 8, y: 88, w: 69, h: 25 },
  selector: '#pay',
  tag: 'button',
  text: '立即支付',
};

test('an element anchor keeps where the comment points and rejects anything else', () => {
  expect(previewAnchors.read({ ...anchor, extra: 1 })).toEqual(anchor);
  expect(previewAnchors.read({ ...anchor, route: '/settings?tab=2#top' })?.route).toBe(
    '/settings?tab=2#top',
  );
  for (const broken of [
    { ...anchor, kind: 'point' },
    { ...anchor, route: 'settings' },
    { ...anchor, selector: '' },
    { ...anchor, viewport: { w: 0, h: 10 } },
    { ...anchor, rect: { x: 1, y: 2, w: 3 } },
    { ...anchor, text: 'x'.repeat(2001) },
  ])
    expect(previewAnchors.read(broken)).toBeNull();
  expect(previewAnchors.same(anchor, { ...anchor })).toBe(true);
  expect(previewAnchors.same(anchor, { ...anchor, route: '/settings' })).toBe(false);
});

test('a preview only points at a loopback http address', () => {
  for (const url of ['http://localhost:5173', 'http://127.0.0.1:3000/app', 'http://[::1]:8080'])
    expect(isLoopbackUrl(url)).toBe(true);
  for (const url of [
    'http://example.com',
    'https://localhost:5173',
    'http://user@localhost:1',
    'ftp://localhost',
    'nope',
  ])
    expect(isLoopbackUrl(url)).toBe(false);
  expect(isPreviewId('dev')).toBe(true);
  expect(isPreviewId('../x')).toBe(false);
});

test('preview settings live beside the artifacts and list in order', () => {
  const { root } = project();
  expect(listPreviews(root)).toEqual([]);
  writePreviewConfig(root, 'dev', { url: 'http://localhost:5199', viewport: 'full' });
  writePreviewConfig(root, 'app2', { url: 'http://localhost:5200', viewport: 'mobile' });
  expect(previewDir(root, 'dev')).toBe(path.join(root, '.artdekt', 'preview', 'dev'));
  expect(readPreviewConfig(root, 'dev')).toEqual({
    version: 1,
    url: 'http://localhost:5199',
    viewport: 'full',
  });
  expect(listPreviews(root).map(({ id }) => id)).toEqual(['app2', 'dev']);
  expect(readPreviewConfig(root, 'missing')).toBeNull();
  expect(() =>
    writePreviewConfig(root, 'dev', { url: 'http://example.com', viewport: 'full' }),
  ).toThrow(/local loopback http URL/);
});

test('comments on a preview are read with a receipt, answered and resolved', () => {
  const { root, stateDir } = project();
  writePreviewConfig(root, 'dev', { url: 'http://localhost:5199', viewport: 'full' });
  const comments = createPreviewComments(root, stateDir, 'dev');
  const created = comments.apply({ op: 'create', anchor, text: '默认样式太丑了' });
  const thread = created.threads[0]!;
  expect(thread.anchor).toEqual(anchor);
  expect(
    JSON.parse(fs.readFileSync(path.join(previewDir(root, 'dev'), 'comments.json'), 'utf8'))
      .threads,
  ).toHaveLength(1);

  const reader = { scope: 'local', session: 'claude:abc' };
  const first = comments.receiptSnapshot(reader, false);
  expect(first.entries.map(({ thread: entry }) => entry.id)).toEqual([thread.id]);
  const tokens = first.entries.flatMap(({ receipts }) => receipts);
  expect(comments.confirmReads(reader, tokens)).toBeGreaterThan(0);
  expect(comments.receiptSnapshot(reader, false).entries).toEqual([]);
  expect(fs.existsSync(path.join(stateDir, 'preview', 'dev', 'comment-receipts.json'))).toBe(true);

  const reply = comments.applyAgent(
    { op: 'reply', threadId: thread.id, text: '已改成主色按钮' },
    'Claude Code',
  );
  expect(reply.threadId).toBe(thread.id);
  comments.applyAgent({ op: 'resolve', threadId: thread.id }, 'Claude Code');
  const [saved] = comments.current().threads;
  expect(saved).toMatchObject({ status: 'resolved' });
  expect(saved!.messages.map((message) => message.author)).toEqual(['human', 'agent']);
});
