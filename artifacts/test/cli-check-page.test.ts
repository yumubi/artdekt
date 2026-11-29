import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { afterAll, beforeAll, expect, test } from 'vitest';

const launcher = path.resolve(__dirname, '../../skills/artifacts/app/artdekt.cjs');
const exec = promisify(execFile);
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cli-check-page-')));
const project = path.join(root, 'project');
const board = path.join(project, '.artdekt', 'artifacts', 'whiteboard', 'flow');
const env = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^(?:CLAUDE|CODEX)/.test(key)),
  ),
  ARTDEKT_SERVER_HOME: path.join(root, 'hub'),
  ARTDEKT_RUNTIME_DIR: path.join(root, 'runtime'),
  ARTDEKT_ARTIFACTS_PORTS: '0',
  ARTDEKT_ARTIFACTS_BOARD_PORTS: '0',
};

async function run(...args: string[]) {
  try {
    const { stdout } = await exec(
      process.execPath,
      [launcher, ...args, '--project-dir', project, '--format', 'brief'],
      { env },
    );
    return { code: 0, out: stdout };
  } catch (error) {
    const failed = error as { code: number; stdout: string; stderr: string };
    return { code: failed.code, out: failed.stdout + failed.stderr };
  }
}

beforeAll(async () => {
  fs.mkdirSync(path.join(board, 'pages'), { recursive: true });
  fs.copyFileSync(
    path.join(__dirname, 'fixtures/whiteboard-flow.excalidraw'),
    path.join(board, 'scene.excalidraw'),
  );
  fs.copyFileSync(
    path.join(__dirname, 'fixtures/whiteboard-flow-detail.excalidraw'),
    path.join(board, 'pages', 'detail.excalidraw'),
  );
  fs.writeFileSync(
    path.join(board, 'pages.json'),
    JSON.stringify({
      version: 1,
      pages: [
        { id: 'detail', title: '细节' },
        { id: 'broken', title: '坏页' },
      ],
    }),
  );
  fs.writeFileSync(path.join(board, 'pages', 'broken.excalidraw'), '{ not json');
  fs.mkdirSync(path.join(project, '.artdekt', 'artifacts', 'document', 'plan'), {
    recursive: true,
  });
  fs.writeFileSync(
    path.join(project, '.artdekt', 'artifacts', 'document', 'plan', 'doc.xml'),
    '<doc><h1 id="h">P</h1></doc>',
  );
  await run('start', '--no-open', '--background');
}, 30_000);

afterAll(async () => {
  await run('stop');
  fs.rmSync(root, { recursive: true, force: true });
});

test('check reads every page of a whiteboard; --page reads one', async () => {
  const all = await run('check', '--artifact', 'whiteboard/flow');
  expect(all.code, all.out).toBe(3);
  expect(all.out).toContain('warning: page broken could not be read');
  const detail = await run('check', '--artifact', 'whiteboard/flow', '--page', 'detail');
  expect(detail.code, detail.out).toBe(0);
  expect(detail.out).not.toContain('broken');
  const broken = await run('check', '--artifact', 'whiteboard/flow', '--page', 'broken');
  expect(broken.code).toBe(3);
  const missing = await run('check', '--artifact', 'whiteboard/flow', '--page', 'nope');
  expect(missing.code).toBe(1);
  expect(missing.out).toContain('page nope is not on whiteboard/flow; pages: main, detail, broken');
  const document = await run('check', '--artifact', 'document/plan', '--page', 'main');
  expect(document.code).toBe(1);
  expect(document.out).toContain('--page applies to whiteboards only');
}, 60_000);
