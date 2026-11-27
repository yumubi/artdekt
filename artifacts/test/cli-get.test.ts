import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, expect, test } from 'vitest';

import { writeDocument, writeHtml } from './helpers';

const entry = path.resolve(__dirname, '../bin/artdekt.cjs');
const DOC = '<doc><h1 id="t">Release plan</h1><p id="p1">Intro</p><h2 id="risks">Risks &amp; gaps</h2><p id="p2">x</p></doc>\n';

let project: string;
let root: string;

beforeEach(() => {
  project = fs.mkdtempSync(path.join(os.tmpdir(), 'artdekt-get-'));
  root = path.join(project, '.artdekt/artifacts');
  writeDocument(root, 'plan', { 'doc.xml': DOC });
  writeHtml(root, 'hello', { 'index.html': '<!doctype html><title>Hello page</title><h1>Hi</h1>' });
});

afterEach(() => fs.rmSync(project, { recursive: true, force: true }));

function run(args: string[]) {
  const result = spawnSync(process.execPath, [entry, 'get', '--json', '--project-dir', project, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ARTDEKT_SERVER_HOME: path.join(project, 'server-home') },
  });
  const last = result.stdout.trim().split('\n').pop() ?? '{}';
  return { status: result.status, out: JSON.parse(last) as Record<string, any> };
}

test('lists local artifacts with titles without starting a server', () => {
  const { status, out } = run([]);
  expect(status).toBe(0);
  expect(out.type).toBe('artifacts');
  expect(out.artifacts).toEqual([
    expect.objectContaining({ artifact: 'document/plan', title: 'Release plan' }),
    expect.objectContaining({ artifact: 'html/hello', title: 'Hello page' }),
  ]);
  expect(fs.existsSync(path.join(root, '.state/server-info'))).toBe(false);
  expect(fs.existsSync(path.join(project, 'server-home'))).toBe(false);
});

test('reads a document as its heading outline', () => {
  const { status, out } = run(['--artifact', 'document/plan']);
  expect(status).toBe(0);
  expect(out).toMatchObject({
    type: 'artifact',
    artifact: 'document/plan',
    title: 'Release plan',
    file: path.join(fs.realpathSync(root), 'document/plan/doc.xml'),
    outline: [
      { level: 1, id: 't', text: 'Release plan' },
      { level: 2, id: 'risks', text: 'Risks & gaps' },
    ],
  });
  expect(out.source).toBeUndefined();
});

test('--source prints the complete native file', () => {
  const { out } = run(['--artifact', 'document/plan', '--source']);
  expect(out.source).toBe(DOC);
});

test('reports a missing artifact and an unsupported cloud link', () => {
  expect(run(['--artifact', 'document/none']).out.error).toMatch(/document\/none not found/);
  const cloud = run(['https://example.com/d/abc']);
  expect(cloud.status).toBe(1);
  expect(cloud.out.error).toMatch(/cloud links are not supported/i);
});
