import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { afterAll, beforeAll, expect, test } from 'vitest';

import { artifactPath } from '../src/server/artifact-address';
import { documentAnchors } from '../src/shared/comments';
import { writeArtboard, writeDocument } from './helpers';

const launcher = path.resolve(__dirname, '../../skills/artifacts/app/artdekt.cjs');
const exec = promisify(execFile);
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cli-verify-verdicts-')));
const project = path.join(root, 'project');
const artifacts = path.join(project, '.artdekt', 'artifacts');
const env = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^(?:CLAUDE|CODEX)/.test(key)),
  ),
  ARTDEKT_SERVER_HOME: path.join(root, 'hub'),
  ARTDEKT_RUNTIME_DIR: path.join(root, 'runtime'),
  ARTDEKT_ARTIFACTS_PORTS: '0',
  ARTDEKT_ARTIFACTS_BOARD_PORTS: '0',
  CLAUDE_CODE_SESSION_ID: '3e2d9d34-fc47-4384-b3c4-32deb7d420cc',
  CLAUDECODE: '1',
};

async function run(...args: string[]) {
  try {
    const { stdout } = await exec(
      process.execPath,
      [launcher, ...args, '--project-dir', project, '--json'],
      { env },
    );
    return { code: 0, json: JSON.parse(stdout) };
  } catch (error) {
    const failed = error as { code: number; stdout: string };
    return { code: failed.code, json: JSON.parse(failed.stdout) };
  }
}
const report = (...args: string[]) => run('comment', ...args, '--artifact', 'document/report');
beforeAll(async () => {
  writeArtboard(
    artifacts,
    'shop',
    {
      version: 1,
      pages: [{ id: 'p', name: 'P' }],
      boards: {
        pay: { file: 'pages/a.html', page: 'p', x: 0, y: 0, w: 640, h: 400 },
        mail: { file: 'pages/a.html', page: 'p', x: 720, y: 0, w: 640, h: 400 },
      },
      groups: {
        checkout: { title: 'Checkout', boards: ['pay'], verify: true },
        receipt: { title: 'Receipt', boards: ['mail'], verify: true },
      },
    },
    { 'pages/a.html': '<html><body><p>a</p></body></html>' },
  );
  const shop = artifactPath(artifacts, 'artboard', 'shop').split('/').at(-1)!;
  writeDocument(artifacts, 'report', {
    'doc.xml':
      '<doc><h1>Verification</h1><h2>Human review</h2>' +
      '<ref type="artboard" target="' +
      shop +
      '" label="Checkout" group="checkout" />' +
      '<ref type="artboard" target="' +
      shop +
      '" label="Artboard review status" groups="checkout,receipt" />' +
      '<h2>Unverified</h2><p id="gap-1a2b3c4d">Windows · no device</p>' +
      '<p id="safari-17">Safari 17 · no licence</p></doc>',
  });
  writeDocument(artifacts, 'old', {
    'doc.xml': '<doc><h1>Old</h1><h2>Unverified</h2><p>Windows · no device</p></doc>',
  });
  await run('start', '--artifact', 'document/report', '--no-open', '--background');
}, 30_000);

afterAll(async () => {
  await run('stop');
  fs.rmSync(root, { recursive: true, force: true });
});

const data = (result: { json: Record<string, any> }) => result.json.data ?? result.json;

test('a verify report lists its claims and gaps, records verdicts on the artboard and waives a gap', async () => {
  const listed = data(await report('list', '--kind', 'verify'));
  expect(listed.type).toBe('verify-items');
  const claims = listed.claims as { id: string; target: string; group: string; status: string }[];
  // The single ref and the compact ref name the checkout group twice: one claim.
  expect(claims.map(({ group, status }) => [group, status])).toEqual([
    ['checkout', 'pending'],
    ['receipt', 'pending'],
  ]);
  expect(claims[0]!.id).toMatch(/^review-[a-f0-9]{8}$/);
  // A gap id given in the report input is as waivable as a generated one.
  expect(listed.gaps).toEqual([
    { id: 'gap-1a2b3c4d', title: 'Windows', status: 'open' },
    { id: 'safari-17', title: 'Safari 17', status: 'open' },
  ]);
  expect((await report('waive', '--gap', 'safari-17')).code).toBe(0);

  const passed = await report('pass', '--claim', claims[0]!.id);
  expect(passed.code, JSON.stringify(passed.json)).toBe(0);
  expect(data(passed)).toMatchObject({
    type: 'verdict-recorded',
    claim: claims[0]!.id,
    group: 'checkout',
    verdict: 'pass',
  });
  expect((await report('reject', '--claim', claims[1]!.id)).code).toBe(1);
  await report('reject', '--claim', claims[1]!.id, '--text', 'The receipt mail has no total');
  const unknown = await report('pass', '--claim', 'review-00000000');
  expect(unknown.code).toBe(1);
  expect(unknown.json.error).toContain(claims[0]!.id);

  const waived = await report(
    'waive',
    '--gap',
    'gap-1a2b3c4d',
    '--text',
    'No Windows device this week',
  );
  expect(data(waived)).toMatchObject({ type: 'gap-waived', gap: 'gap-1a2b3c4d' });
  const after = data(await report('list', '--kind', 'verify'));
  expect(after.claims.map((claim: { status: string }) => claim.status)).toEqual(['pass', 'reject']);
  expect(after.gaps[0]).toMatchObject({ status: 'waived', threadId: data(waived).threadId });
  const saved = JSON.parse(
    fs.readFileSync(path.join(artifacts, 'document', 'report', 'comments.json'), 'utf8'),
  );
  const thread = saved.threads.find((entry: { id: string }) => entry.id === data(waived).threadId);
  expect(documentAnchors.read(thread.anchor)).toMatchObject({
    blockId: 'gap-1a2b3c4d',
    verdict: 'waived',
  });
}, 60_000);

test('an old report gets an id for each unverified item when it opens, and can be waived', async () => {
  const listed = data(
    await run('comment', 'list', '--artifact', 'document/old', '--kind', 'verify'),
  );
  expect(listed.gaps).toEqual([{ id: expect.any(String), title: 'Windows', status: 'open' }]);
  const waived = await run(
    'comment',
    'waive',
    '--artifact',
    'document/old',
    '--gap',
    listed.gaps[0].id,
  );
  expect(waived.code, JSON.stringify(waived.json)).toBe(0);
  const unknown = await run(
    'comment',
    'waive',
    '--artifact',
    'document/old',
    '--gap',
    'gap-missing',
  );
  expect(unknown.json.error).toContain(listed.gaps[0].id);
}, 30_000);
