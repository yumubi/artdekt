import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { afterAll, beforeAll, expect, test } from 'vitest';

import { writeDocument } from './helpers';

const launcher = path.resolve(__dirname, '../../skills/artifacts/app/artdekt.cjs');
const exec = promisify(execFile);
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cli-asks-')));
const project = path.join(root, 'project');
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
const artifact = 'document/plan';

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
const asks = (...args: string[]) => run('comment', ...args, '--artifact', artifact);
let page: URL;

beforeAll(async () => {
  writeDocument(path.join(project, '.artdekt', 'artifacts'), 'plan', {
    'doc.xml':
      '<doc><p id="intro">Release plan</p>' +
      '<ask key="cadence" prompt="How often?" options=\'[{"id":"weekly","label":"Weekly"},{"id":"monthly","label":"Monthly"}]\'/>' +
      '<ask key="notes" prompt="Anything before launch?"/>' +
      '<ask key="ship" prompt="Ship it?" options=\'[{"id":"yes","label":"Yes"},{"id":"no","label":"No"}]\' approve="yes"/></doc>',
  });
  const started = await run('start', '--artifact', artifact, '--no-open', '--background');
  page = new URL(started.json.data?.link ?? started.json.link);
  page.hostname = '127.0.0.1';
}, 30_000);

afterAll(async () => {
  await run('stop');
  fs.rmSync(root, { recursive: true, force: true });
});

const data = (result: { json: Record<string, any> }) => result.json.data ?? result.json;

test('the terminal answers, submits and settles a page of asks the page can see', async () => {
  const answered = await asks('answer', '--ask', 'cadence', '--choice', 'monthly');
  expect(answered.code, JSON.stringify(answered.json)).toBe(0);
  expect(data(answered)).toMatchObject({
    type: 'ask-answered',
    item: {
      id: 'cadence',
      state: 'draft',
      answer: 'monthly',
      answeredBy: { kind: 'agent', name: 'Claude Code' },
    },
  });
  // The page reads the same draft, labelled with the agent that recorded it.
  const endpoint = new URL(page);
  endpoint.pathname = '/api/document/plan/feedback/questions';
  const shown = await (await fetch(endpoint, { headers: { Origin: page.origin } })).json();
  expect(shown.items[0]).toMatchObject({
    answer: 'monthly',
    by: { kind: 'agent', name: 'Claude Code' },
    draft: true,
  });

  expect((await asks('answer', '--ask', 'cadence', '--text', 'monthly')).json).toMatchObject({
    code: 'E_ASK_NEEDS_CHOICE',
  });
  expect((await asks('answer', '--ask', 'notes', '--choice', 'weekly')).json).toMatchObject({
    code: 'E_ASK_NEEDS_TEXT',
  });
  expect((await asks('answer', '--ask', 'ship', '--choice', 'yes')).json).toMatchObject({
    code: 'E_ASK_APPROVAL_ONLY',
  });
  await asks('answer', '--ask', 'notes', '--text', 'Run a week in staging');

  const summary = data(await asks('list'));
  expect(summary.summary.asks).toEqual({ draft: 2, submitted: 0, settled: 0, withdrawable: false });

  const submitted = await asks('submit');
  expect(submitted.code).toBe(0);
  expect(data(submitted)).toMatchObject({ type: 'asks-submitted', asks: ['cadence', 'notes'] });
  expect((await asks('submit')).code).toBe(1);

  const toApply = data(await asks('list', '--section', 'asks', '--detail'));
  expect(toApply.items.map((item: { id: string; state: string }) => [item.id, item.state])).toEqual(
    [
      ['cadence', 'submitted'],
      ['notes', 'submitted'],
    ],
  );
  const settle = toApply.next.find((step: { label: string }) => step.label === 'Settle (cadence)');
  expect(settle.command).toContain('comment note');
  expect(settle.command).toContain('--ask cadence');

  const noted = await asks('note', '--ask', 'cadence', '--text', 'Release is monthly now');
  expect(data(noted)).toMatchObject({ type: 'ask-settled', item: { state: 'settled' } });
  const again = await asks('note', '--ask', 'cadence', '--text', 'Again');
  expect(again.code).toBe(1);
  expect(again.json.code).toBe('E_ASK_SETTLED');
  expect(again.json.error).toContain('Release is monthly now');

  const left = data(await asks('list', '--section', 'asks'));
  expect(left.summary.asks).toMatchObject({ submitted: 1, settled: 1 });
  expect(left.items.map((item: { id: string }) => item.id)).toEqual(['notes']);
  expect((await asks('submit', '--withdraw')).json.code).toBe('E_ASKS_NOT_WITHDRAWABLE');
}, 60_000);

test('the text output lists what is waiting and how to settle it', async () => {
  const { stdout } = await exec(
    process.execPath,
    [
      launcher,
      'comment',
      'list',
      '--artifact',
      artifact,
      '--section',
      'asks',
      '--project-dir',
      project,
      '--format',
      'brief',
    ],
    { env },
  );
  expect(stdout).toContain('Asks · 1 to apply (1 settled)');
  expect(stdout).toContain('notes · submitted · "Run a week in staging"');
  expect(stdout).toMatch(/Settle \(notes\):.*comment note .*--ask notes --text/);
}, 30_000);
