import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { afterAll, beforeAll, expect, test } from 'vitest';

const launcher = path.resolve(__dirname, '../../skills/artifacts/app/artdekt.cjs');
const exec = promisify(execFile);
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cli-scene-')));
const project = path.join(root, 'project');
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
  const dir = path.join(project, '.artdekt', 'artifacts', 'whiteboard', 'flow');
  fs.mkdirSync(path.join(dir, 'pages'), { recursive: true });
  fs.copyFileSync(
    path.join(__dirname, 'fixtures/whiteboard-flow.excalidraw'),
    path.join(dir, 'scene.excalidraw'),
  );
  fs.copyFileSync(
    path.join(__dirname, 'fixtures/whiteboard-flow-detail.excalidraw'),
    path.join(dir, 'pages', 'detail.excalidraw'),
  );
  fs.writeFileSync(
    path.join(dir, 'pages.json'),
    JSON.stringify({ version: 1, pages: [{ id: 'detail', title: '细节' }] }),
  );
  fs.mkdirSync(path.join(project, '.artdekt', 'artifacts', 'document', 'plan'), {
    recursive: true,
  });
  fs.writeFileSync(
    path.join(project, '.artdekt', 'artifacts', 'document', 'plan', 'doc.xml'),
    '<doc><h1 id="h">P</h1></doc>',
  );
}, 30_000);

afterAll(async () => {
  await run('stop');
  fs.rmSync(root, { recursive: true, force: true });
});

test('without a server, scene says how to start one', async () => {
  const result = await run('scene', '--artifact', 'whiteboard/flow');
  expect(result.code).toBe(1);
  expect(result.out).toContain('No artifacts server is running for this project');
});

test('scene lists the pages, reads one page, one frame, and refuses what is not there', async () => {
  await run('start', '--no-open', '--background');
  const overview = await run('scene', '--artifact', 'whiteboard/flow');
  expect(overview.code, overview.out).toBe(0);
  expect(overview.out.split('\n').slice(0, 5)).toEqual([
    'Scene: whiteboard/flow',
    'Version: 10',
    'Render: none',
    '  page main "架构" · 8 elements · frames f1',
    '  page detail "细节" · 2 elements · frames none',
  ]);
  expect(overview.out).toMatch(/Read detail: .*scene --artifact whiteboard\/flow --page detail/);

  const main = await run('scene', '--artifact', 'whiteboard/flow', '--page', 'main');
  expect(main.out.split('\n')).toEqual(
    expect.arrayContaining([
      'Page: main',
      'Version: 8',
      '  frame f1 "登录流程" (2)',
      '    a rectangle "客户端" · unknown',
      '  not in a frame (1)',
      '    loose rectangle "外部服务" · unknown',
      '  arrows (1)',
      '    a → b · unknown',
    ]),
  );
  const frame = await run('scene', '--artifact', 'whiteboard/flow', '--frame', 'f1');
  expect(frame.out).toContain('Page: main');
  expect(frame.out).not.toContain('外部服务');
  // A frame id is unique per page only: --page says which page's frame.
  const other = await run(
    'scene',
    '--artifact',
    'whiteboard/flow',
    '--page',
    'detail',
    '--frame',
    'f1',
  );
  expect(other.code).toBe(1);
  expect(other.out).toContain('no frame f1 on whiteboard/flow page detail; frames: none');
  const missing = await run('scene', '--artifact', 'whiteboard/flow', '--frame', 'nope');
  expect(missing.code).toBe(1);
  expect(missing.out).toContain('no frame nope on whiteboard/flow; frames: f1');
  const page = await run('scene', '--artifact', 'whiteboard/flow', '--page', 'nope');
  expect(page.out).toContain('page nope is not on whiteboard/flow; pages: main, detail');
  expect((await run('scene', '--artifact', 'document/plan')).out).toContain(
    '--artifact must be whiteboard/<id>',
  );
}, 60_000);
