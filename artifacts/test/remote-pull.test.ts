import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, expect, test } from 'vitest';

import { remoteCommands } from '../src/cli/remote-commands';
import {
  applyLocalFiles,
  filesHash,
  localFiles,
  projectKey,
  readConfig,
  updateConfig,
} from '../src/cli/remote-core';
import { serverClient } from '../src/cli/server';

let home: string;
let project: string;
let previous: string | undefined;
const hubs: { close: () => Promise<void> }[] = [];
beforeEach(() => {
  previous = process.env.ARTDEKT_CLIENT_HOME;
  home = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'artdekt-remote-pull-'));
  process.env.ARTDEKT_CLIENT_HOME = path.join(home, 'state');
  project = path.join(home, 'project');
  fs.mkdirSync(project);
});
afterEach(async () => {
  await Promise.all(hubs.splice(0).map((hub) => hub.close()));
  if (previous === undefined) delete process.env.ARTDEKT_CLIENT_HOME;
  else process.env.ARTDEKT_CLIENT_HOME = previous;
  fs.rmSync(home, { recursive: true, force: true });
});

export const doc = (text: string) => ({
  'doc.xml': Buffer.from(`<doc><p>${text}</p></doc>`).toString('base64'),
});

interface Stored {
  files: Record<string, string>;
  revision: string;
}
interface FakeHub {
  close: () => Promise<void>;
  get: (projectId: string, artifact: string) => Stored | undefined;
  origin: string;
  requests: { method: string; path: string }[];
  set: (projectId: string, artifact: string, files: Record<string, string>) => string;
}

/** A Hub with several projects, each holding artifacts; it records every request. */
async function fakeHub(
  projects: { id: string; name: string }[],
  options: { list?: boolean } = {},
): Promise<FakeHub> {
  const store = new Map<string, Map<string, Stored>>(projects.map(({ id }) => [id, new Map()]));
  let next = 0;
  const requests: { method: string; path: string }[] = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url!, 'http://127.0.0.1');
    requests.push({ method: req.method!, path: url.pathname });
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (url.pathname === '/api/remote/projects') return send(200, { projects });
    const listed = /^\/api\/remote\/projects\/([\w-]+)\/artifacts$/.exec(url.pathname);
    if (listed && options.list !== false && store.has(listed[1]!))
      return send(200, {
        artifacts: [...store.get(listed[1]!)!].map(([artifact, { revision }]) => ({
          artifact,
          revision,
          url: `${origin}/${artifact.split('/')[0]}/${listed[1]}-${artifact.split('/')[1]}`,
        })),
      });
    const one = /^\/api\/remote\/projects\/([\w-]+)\/artifacts\/(\w+\/[\w-]+)$/.exec(url.pathname);
    if (one && store.has(one[1]!)) {
      const items = store.get(one[1]!)!;
      if (req.method === 'GET')
        return send(200, items.get(one[2]!) ?? { revision: null, files: {} });
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (body.baseRevision !== (items.get(one[2]!)?.revision ?? null))
          return send(409, { error: 'revision_conflict' });
        const stored = { files: body.files, revision: `r${++next}` };
        items.set(one[2]!, stored);
        send(200, { ...stored, url: `${origin}/${one[2]}` });
      });
      return;
    }
    if (/^\/api\/remote\/projects\/[\w-]+\/agent\//.test(url.pathname))
      return send(200, { threads: [] });
    if (/^\/api\/remote\/projects\/[\w-]+\/feedback\/approvals\//.test(url.pathname))
      return send(200, { approvals: [] });
    send(404, { error: 'unknown' });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const hub: FakeHub = {
    origin,
    requests,
    /** Put (or replace) an artifact on the Hub as if someone else edited it there. */
    set(projectId: string, artifact: string, files: Record<string, string>) {
      store.get(projectId)!.set(artifact, { files, revision: `r${++next}` });
      return store.get(projectId)!.get(artifact)!.revision;
    },
    get: (projectId: string, artifact: string) => store.get(projectId)!.get(artifact),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
  hubs.push(hub);
  return hub;
}

const command = (name: string) => remoteCommands.find((entry) => entry.name === name)!;
async function run(
  name: string,
  values: Record<string, string | boolean | undefined> = {},
  positionals: string[] = [],
) {
  const out: Record<string, unknown>[] = [];
  const code = await command(name).run({ projectDir: project, values, positionals }, (event) =>
    out.push(event),
  );
  return { code, out };
}

/** Sign this machine in to the Hub and link the project directory to `projectId`. */
function linkTo(hub: FakeHub, projectId: string) {
  updateConfig((config) => {
    config.servers[hub.origin] = {
      token: 't',
      expiresAt: Date.now() + 60_000,
      deviceId: 'd1',
      deviceName: 'Laptop',
    };
    config.bindings[projectKey(project)] = { origin: hub.origin, projectId, revisions: {} };
  });
}

test('a renamed or borrowed artifact pushes and comments go to where it came from', async () => {
  const hub = await fakeHub([
    { id: 'p1', name: 'Personal' },
    { id: 'p2', name: 'Team' },
  ]);
  linkTo(hub, 'p1');
  const revision = hub.set('p2', 'document/plan', doc('team plan'));
  applyLocalFiles(project, 'document/plan-v2', doc('team plan'));
  updateConfig((config) => {
    config.bindings[projectKey(project)]!.revisions['document/plan-v2'] = {
      remote: revision,
      local: filesHash(localFiles(project, 'document/plan-v2')),
      source: 'document/plan',
      projectId: 'p2',
    };
  });

  applyLocalFiles(project, 'document/plan-v2', doc('edited here'));
  const pushed = await run('push', { artifact: 'document/plan-v2' });
  expect(pushed.code).toBe(0);
  expect(hub.get('p2', 'document/plan')!.files).toEqual(doc('edited here'));
  expect(hub.get('p1', 'document/plan-v2')).toBeUndefined();
  expect(readConfig().bindings[projectKey(project)]!.revisions['document/plan-v2']).toMatchObject({
    remote: hub.get('p2', 'document/plan')!.revision,
    source: 'document/plan',
    projectId: 'p2',
  });

  const client = serverClient(project);
  expect(
    (await client.call('POST', '/api/agent/document/plan-v2/comments', { op: 'list' })).status,
  ).toBe(200);
  expect((await client.call('GET', '/api/document/plan-v2/feedback/approvals')).status).toBe(200);
  expect(hub.requests.map((entry) => entry.path)).toEqual(
    expect.arrayContaining([
      '/api/remote/projects/p2/agent/document/plan/comments',
      '/api/remote/projects/p2/feedback/approvals/plan',
    ]),
  );
  expect(hub.requests.some((entry) => entry.path.includes('plan-v2'))).toBe(false);
});
