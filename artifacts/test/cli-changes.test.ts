import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { $reconcileRoot, createLoroBinding } from '@haklex/rich-collab-loro';
import { LoroDoc } from 'loro-crdt';
import { afterEach, expect, test, vi } from 'vitest';

import { AGENT_MARKERS } from '../src/server/agent';
import { parseDocument } from '../src/server/document-codec';
import { createDocumentHeadlessEditor } from '../src/server/document-headless';
import { agentRevisionMessage } from '../src/shared/agent-revision';
import { writeDocument } from './helpers';

// Each test starts a Hub and several CLI processes; see cli-comment.test.ts for the timing.
vi.setConfig({ testTimeout: 30_000 });

const cli = path.resolve(__dirname, '../../skills/artifacts/app/cli.cjs');
let projects: string[] = [];

afterEach(() => {
  for (const project of projects)
    spawnSync(process.execPath, [cli, 'stop', '--project-dir', project], { timeout: 15000 });
  projects = [];
});

// What the launcher sets, so printed next steps name a command that runs.
const launcher = { ARTDEKT_ARTIFACTS_COMMAND: `node "${cli}"` };

function run(args: string[]) {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...launcher,
    ARTIFACTS_OPEN: '0',
    CODEX_THREAD_ID: 't1',
  };
  for (const key of AGENT_MARKERS) if (key !== 'CODEX_THREAD_ID') delete env[key];
  return new Promise<{ code: number | null; out: Record<string, any> }>((resolve) => {
    const child = spawn(process.execPath, [cli, ...args, '--json'], { env });
    let stdout = '';
    child.stdout.on('data', (chunk) => (stdout += chunk));
    child.on('close', (code) => {
      let out: Record<string, any> = {};
      try {
        out = JSON.parse(stdout.trim().split('\n').pop() ?? '');
        if (out.schema && 'data' in out) out = out.data ?? out.error ?? {};
        else if (out.schema && out.error) out = out.error;
      } catch {
        // A non-JSON line fails the assertion that reads it.
      }
      resolve({ code, out });
    });
  });
}

const xml = (b1: string, b2: string) => `<doc><p id="b1">${b1}</p><p id="b2">${b2}</p></doc>`;

// History: created → a human edits b2 → the agent edits b2 → a human edits b1.
async function project({ agentWrites = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'changes-project-'));
  projects.push(dir);
  const root = path.join(dir, '.artdekt', 'artifacts');
  writeDocument(root, 'relay', {
    'doc.xml': xml('按批次推送', agentWrites ? '先看服务端日志' : '先看日志'),
  });
  const doc = new LoroDoc();
  doc.setPeerId('1');
  const editor = createDocumentHeadlessEditor();
  const binding = createLoroBinding(editor, doc);
  const write = (message: string, b1: string, b2: string) => {
    doc.setNextCommitMessage(message);
    editor.update(() => $reconcileRoot(parseDocument(xml(b1, b2)).root as never), {
      discrete: true,
    });
    doc.commit();
  };
  write('session start', '按事件粒度推送', '保持');
  write('human', '按事件粒度推送', '先看日志');
  if (agentWrites) write(agentRevisionMessage('edit', 'codex'), '按事件粒度推送', '先看服务端日志');
  write('human', '按批次推送', agentWrites ? '先看服务端日志' : '先看日志');
  const state = path.join(root, '.state', 'document', 'relay');
  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(path.join(state, 'doc.loro'), doc.export({ mode: 'snapshot' }));
  binding.dispose();
  doc.free();
  expect((await run(['start', '--project-dir', dir, '--background'])).out.type).toBe(
    'server-started',
  );
  return dir;
}

const changes = (dir: string, ...args: string[]) =>
  run(['changes', ...args, '--project-dir', dir, '--artifact', 'document/relay']);

test('changes previews the blocks a human changed since the agent last wrote', async () => {
  const dir = await project();
  const preview = await changes(dir);
  expect(preview.code).toBe(0);
  expect(preview.out).toMatchObject({
    type: 'changes-preview',
    baseline: 'agent',
    items: [{ blockId: 'b1', changes: 1 }],
    page: { returned: 1, total: 1, hasMore: false },
  });
  expect(preview.out.receipt).toBeUndefined();
  expect(preview.out.next.map((step: { label: string }) => step.label)).toContain('Read');
  // A printed next step runs as is in a shell.
  const read = preview.out.next.find((step: { label: string }) => step.label === 'Read').command;
  const ran = spawnSync('sh', ['-c', `${read} --json`], {
    encoding: 'utf8',
    env: { ...process.env, ...launcher, CODEX_THREAD_ID: 't1' },
  });
  expect(ran.status).toBe(0);
  expect(JSON.parse(ran.stdout.trim().split('\n').pop()!).type).toBe('changes-delivery');
});

test('--detail delivers each changed block before and after with a receipt; ack moves the baseline', async () => {
  const dir = await project();
  const detail = await changes(dir, '--detail');
  expect(detail.out).toMatchObject({
    type: 'changes-delivery',
    items: [
      {
        blockId: 'b1',
        before: '<p id="b1">按事件粒度推送</p>',
        after: '<p id="b1">按批次推送</p>',
      },
    ],
    receipt: expect.any(String),
  });
  expect((await changes(dir, 'ack', '--receipt', detail.out.receipt)).out).toMatchObject({
    type: 'changes-ack',
    result: 'acknowledged',
  });
  expect((await changes(dir, 'ack', '--receipt', detail.out.receipt)).out.result).toBe('unchanged');
  expect((await changes(dir)).out).toMatchObject({ baseline: 'acknowledged', items: [] });
  const all = await changes(dir, '--all', '--detail');
  expect(all.out.items.map((item: { blockId: string }) => item.blockId).sort()).toEqual([
    'b1',
    'b2',
  ]);
  expect(all.out.receipt).toBeUndefined();
  expect(
    (await changes(dir, 'ack', '--receipt', '00000000-0000-4000-8000-000000000000')).out.code,
  ).toBe('E_CURSOR_EXPIRED');
});

test('--all pages with --limit and --cursor, and --save writes a new private file only', async () => {
  const dir = await project();
  const first = await changes(dir, '--all', '--limit', '1');
  expect(first.out.page).toEqual({ returned: 1, total: 2, hasMore: true });
  const more = first.out.next.find((step: { label: string }) => step.label === 'More')
    .command as string;
  const cursor = /--cursor (\S+)/.exec(more)![1]!;
  const second = await changes(dir, '--all', '--limit', '1', '--cursor', cursor);
  expect([first.out.items[0].blockId, second.out.items[0].blockId].sort()).toEqual(['b1', 'b2']);
  expect(second.out.page.hasMore).toBe(false);

  const file = path.join(dir, 'changes.json');
  expect((await changes(dir, '--detail', '--save', file)).code).toBe(0);
  expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  expect(JSON.parse(fs.readFileSync(file, 'utf8')).items[0].blockId).toBe('b1');
  const again = await changes(dir, '--detail', '--save', file);
  expect(again.code).toBe(1);
  expect(again.out.code).toBe('E_FILE_EXISTS');
});

test('the next steps comment list prints run as is in a shell', async () => {
  const dir = await project();
  const summary = await run([
    'comment',
    'list',
    '--project-dir',
    dir,
    '--artifact',
    'document/relay',
  ]);
  for (const { command } of summary.out.next as { command: string }[]) {
    const ran = spawnSync('sh', ['-c', `${command} --json`], {
      encoding: 'utf8',
      env: { ...process.env, ...launcher, CODEX_THREAD_ID: 't1' },
    });
    expect(ran.status).toBe(0);
  }
});

test('with no ack and no agent write, the baseline is the document as created, not an empty one', async () => {
  const dir = await project({ agentWrites: false });
  const detail = await changes(dir, '--detail');
  expect(detail.out.baseline).toBe('creation');
  const b1 = detail.out.items.find((item: { blockId: string }) => item.blockId === 'b1');
  expect(b1).toMatchObject({
    before: '<p id="b1">按事件粒度推送</p>',
    after: '<p id="b1">按批次推送</p>',
  });
});

test('a cursor survives another start that reuses the running server', async () => {
  const dir = await project();
  const first = await changes(dir, '--all', '--limit', '1');
  const more = first.out.next.find((step: { label: string }) => step.label === 'More')
    .command as string;
  const cursor = /--cursor (\S+)/.exec(more)![1]!;
  expect(
    (await run(['start', '--project-dir', dir, '--background', '--artifact', 'document/relay']))
      .code,
  ).toBe(0);
  const second = await changes(dir, '--all', '--limit', '1', '--cursor', cursor);
  expect(second.code).toBe(0);
  expect(second.out.page).toMatchObject({ hasMore: false });
});

function raw(args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...launcher, ARTIFACTS_OPEN: '0', CODEX_THREAD_ID: 't1' },
  });
}

test('jsonl, table and --fields keep the receipt, next steps and page', async () => {
  const dir = await project();
  const target = ['--project-dir', dir, '--artifact', 'document/relay'];
  const jsonl = raw(['changes', '--detail', ...target, '--format', 'jsonl']);
  expect(jsonl.status).toBe(0);
  const meta = JSON.parse(jsonl.stdout.trim().split('\n')[0]!);
  expect(meta).toMatchObject({
    kind: 'meta',
    receipt: expect.any(String),
    next: [{ label: 'Acknowledge' }],
  });
  const table = raw(['changes', ...target, '--all', '--limit', '1', '--format', 'table']);
  expect(table.stdout).toMatch(/blockId/);
  expect(table.stdout).toMatch(/More: /);
  const fields = raw(['changes', '--detail', ...target, '--fields', 'blockId', '--json']);
  const line = JSON.parse(fields.stdout.trim().split('\n').pop()!);
  const data = line.data ?? line;
  expect(data).toMatchObject({ items: [{ blockId: 'b1' }], receipt: expect.any(String) });
});

test('--fields on an empty list returns no items instead of failing', async () => {
  const dir = await project();
  const empty = raw([
    'comment',
    'list',
    '--project-dir',
    dir,
    '--artifact',
    'document/relay',
    '--section',
    'threads',
    '--fields',
    'id,status',
    '--json',
  ]);
  expect(empty.status).toBe(0);
  const line = JSON.parse(empty.stdout.trim().split('\n').pop()!);
  expect((line.data ?? line).items).toEqual([]);
});
