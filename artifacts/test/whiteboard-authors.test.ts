import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, expect, test } from 'vitest';

import { type ArtifactsServer, startArtifactsServer } from '../src/server/app';
import { artifactPath } from '../src/server/artifact-address';
import { readWhiteboardAuthors, recordWhiteboardAuthors } from '../src/server/whiteboard-authors';
import {
  emptyWhiteboardScene,
  WHITEBOARD_SCENE_FILE,
  type WhiteboardScene,
} from '../src/shared/whiteboard';
import { tempRoot, waitFor } from './helpers';

const dirs: string[] = [];
const active: ArtifactsServer[] = [];
afterEach(async () => {
  await Promise.all(active.splice(0).map((server) => server.close()));
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const element = (id: string, x = 20) => ({
  id,
  type: 'rectangle',
  x,
  y: 40,
  width: 100,
  height: 80,
  version: 1,
});

test('who drew and who last changed each element is kept per page', () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-authors-'));
  dirs.push(state);
  // Elements that were there before any record count as unknown.
  recordWhiteboardAuthors(state, 'flow', 'main', [element('old')], 'baseline');
  recordWhiteboardAuthors(state, 'flow', 'main', [element('old'), element('a')], 'agent');
  recordWhiteboardAuthors(
    state,
    'flow',
    'main',
    [element('old'), element('a', 99), element('h')],
    'human',
  );
  expect(readWhiteboardAuthors(state, 'flow', 'main')).toEqual({
    old: { author: 'unknown' },
    a: { author: 'agent', editedBy: 'human' },
    h: { author: 'human' },
  });
  // The same scene saved again changes nothing; a deleted element leaves the record.
  recordWhiteboardAuthors(state, 'flow', 'main', [element('a', 99), element('h')], 'agent');
  expect(readWhiteboardAuthors(state, 'flow', 'main')).toEqual({
    a: { author: 'agent', editedBy: 'human' },
    h: { author: 'human' },
  });
  expect(readWhiteboardAuthors(state, 'flow', 'detail')).toEqual({});
});

test('a save from the page is the human; a file the agent writes is the agent', async () => {
  const { root, viewer, runtime } = tempRoot();
  const dir = path.join(root, 'whiteboard', 'flow');
  fs.mkdirSync(dir, { recursive: true });
  const write = (value: WhiteboardScene) =>
    fs.writeFileSync(path.join(dir, WHITEBOARD_SCENE_FILE), JSON.stringify(value));
  write({ ...emptyWhiteboardScene(), elements: [element('before')] });
  const server = await startArtifactsServer({
    root,
    viewerDir: viewer,
    runtimeDir: runtime,
    host: '127.0.0.1',
    urlHost: 'localhost',
    debounceMs: 20,
  });
  active.push(server);
  const state = path.join(root, '.state');
  expect(readWhiteboardAuthors(state, 'flow', 'main')).toEqual({ before: { author: 'unknown' } });

  write({ ...emptyWhiteboardScene(), elements: [element('before'), element('drawn')] });
  await waitFor(() => readWhiteboardAuthors(state, 'flow', 'main').drawn?.author === 'agent');

  const origin = `http://127.0.0.1:${server.port}`;
  const endpoint = `/api${artifactPath(root, 'whiteboard', 'flow')}`;
  const headers = {
    'Cookie': `artdekt_artifacts_${server.port}=${server.token}`,
    'Origin': origin,
    'Content-Type': 'application/json',
  };
  const { revision } = await (await fetch(origin + endpoint, { headers })).json();
  const saved = await fetch(origin + endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      revision,
      scene: {
        ...emptyWhiteboardScene(),
        elements: [element('before'), element('drawn', 300), element('sketch')],
      },
    }),
  });
  expect(saved.status, await saved.clone().text()).toBe(200);
  expect(readWhiteboardAuthors(state, 'flow', 'main')).toMatchObject({
    drawn: { author: 'agent', editedBy: 'human' },
    sketch: { author: 'human' },
  });
  // The page's own save, seen again by the file watcher, stays the human's.
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(readWhiteboardAuthors(state, 'flow', 'main').sketch).toEqual({ author: 'human' });
});

test('the page repairing what the agent wrote is not an edit by the human', () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-authors-'));
  dirs.push(state);
  const box = { ...element('box'), boundElements: [] };
  const label = {
    id: 'label',
    type: 'text',
    x: 0,
    y: 0,
    width: 10,
    height: 20,
    text: '客户端',
    version: 1,
  };
  const arrow = {
    id: 'arrow',
    type: 'arrow',
    x: 0,
    y: 0,
    points: [
      [0, 0],
      [9, 0],
    ],
    version: 1,
  };
  recordWhiteboardAuthors(state, 'flow', 'main', [box, label, arrow], 'agent');
  // Excalidraw on load: fractional order, bound text listed on its box, measured text, new versions.
  recordWhiteboardAuthors(
    state,
    'flow',
    'main',
    [
      {
        ...box,
        index: 'a1',
        boundElements: [{ type: 'text', id: 'label' }],
        version: 2,
        versionNonce: 9,
      },
      { ...label, index: 'a2', width: 60, height: 25, baseline: 18, version: 2 },
      { ...arrow, index: 'a3', lastCommittedPoint: null, link: null, version: 2 },
    ],
    'human',
  );
  expect(readWhiteboardAuthors(state, 'flow', 'main')).toEqual({
    box: { author: 'agent' },
    label: { author: 'agent' },
    arrow: { author: 'agent' },
  });
  // Moving the box or rewording the label still is.
  recordWhiteboardAuthors(
    state,
    'flow',
    'main',
    [{ ...box, x: 400 }, { ...label, text: '服务端' }, arrow],
    'human',
  );
  expect(readWhiteboardAuthors(state, 'flow', 'main')).toEqual({
    box: { author: 'agent', editedBy: 'human' },
    label: { author: 'agent', editedBy: 'human' },
    arrow: { author: 'agent' },
  });
});

test('a broken page list from the agent leaves the server running and check names it', async () => {
  const { root, viewer, runtime } = tempRoot();
  const dir = path.join(root, 'whiteboard', 'flow');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, WHITEBOARD_SCENE_FILE),
    JSON.stringify({ ...emptyWhiteboardScene(), elements: [element('a')] }),
  );
  const server = await startArtifactsServer({
    root,
    viewerDir: viewer,
    runtimeDir: runtime,
    host: '127.0.0.1',
    urlHost: 'localhost',
    debounceMs: 20,
  });
  active.push(server);
  const crashes: unknown[] = [];
  const onCrash = (error: unknown) => crashes.push(error);
  process.on('uncaughtException', onCrash);
  try {
    fs.writeFileSync(path.join(dir, 'pages.json'), '{"pages": [');
    fs.writeFileSync(
      path.join(dir, WHITEBOARD_SCENE_FILE),
      JSON.stringify({ ...emptyWhiteboardScene(), elements: [element('a'), element('b')] }),
    );
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(crashes).toEqual([]);
    const res = await fetch(
      `http://127.0.0.1:${server.port}/api/agent/whiteboard/flow/check?key=${server.token}`,
      { method: 'POST' },
    );
    expect((await res.json()).warnings).toContain('pages.json is invalid');
  } finally {
    process.off('uncaughtException', onCrash);
  }
});

test('the defaults the page fills into a terse agent element are not an edit', () => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-authors-'));
  dirs.push(state);
  const terse = { id: 'box', type: 'rectangle', x: 20, y: 40, width: 100, height: 80 };
  recordWhiteboardAuthors(state, 'flow', 'main', [terse], 'agent');
  const restored = {
    ...terse,
    angle: 0,
    strokeColor: '#1e1e1e',
    backgroundColor: 'transparent',
    fillStyle: 'solid',
    strokeWidth: 2,
    strokeStyle: 'solid',
    roughness: 1,
    opacity: 100,
    groupIds: [],
    roundness: { type: 3 },
    locked: false,
    version: 3,
  };
  recordWhiteboardAuthors(state, 'flow', 'main', [restored], 'human');
  expect(readWhiteboardAuthors(state, 'flow', 'main')).toEqual({ box: { author: 'agent' } });
  recordWhiteboardAuthors(state, 'flow', 'main', [{ ...restored, x: 300 }], 'human');
  expect(readWhiteboardAuthors(state, 'flow', 'main')).toEqual({
    box: { author: 'agent', editedBy: 'human' },
  });
});
