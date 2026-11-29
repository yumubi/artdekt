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
