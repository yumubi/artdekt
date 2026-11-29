import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, expect, test } from 'vitest';

import { remoteCommands, remoteText } from '../src/cli/remote-commands';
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
  options: { list?: boolean; revoked?: string[] } = {},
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
    if (url.pathname === '/api/remote/projects')
      return send(200, {
        projects: projects.filter(({ id }) => !options.revoked?.includes(id)),
      });
    // A project this device may no longer read answers like a route that is not there.
    if (options.revoked?.some((id) => url.pathname.startsWith(`/api/remote/projects/${id}/`)))
      return send(404, { error: '项目或接口不存在', code: 'not_found' });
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

const local = (artifact: string) => localFiles(project, artifact);
const revisions = () => readConfig().bindings[projectKey(project)]!.revisions;
const statuses = (out: Record<string, unknown>[]) =>
  Object.fromEntries(
    (out[0]!.results as { artifact: string; status: string }[]).map((entry) => [
      entry.artifact,
      entry.status,
    ]),
  );

/** Hub project p1 with four artifacts pulled once, then the second round's changes made. */
async function secondRound() {
  const hub = await fakeHub([{ id: 'p1', name: 'Personal' }]);
  linkTo(hub, 'p1');
  for (const id of ['still', 'ahead', 'newer', 'both']) hub.set('p1', `document/${id}`, doc(id));
  const first = await run('pull');
  expect(first.code).toBe(0);
  expect(Object.values(statuses(first.out))).toEqual(['created', 'created', 'created', 'created']);

  hub.set('p1', 'document/fresh', doc('fresh'));
  hub.set('p1', 'document/same', doc('same'));
  applyLocalFiles(project, 'document/same', doc('same'));
  hub.set('p1', 'document/other', doc('hub other'));
  applyLocalFiles(project, 'document/other', doc('mine'));
  applyLocalFiles(project, 'document/ahead', doc('ahead, edited here'));
  hub.set('p1', 'document/newer', doc('newer on the hub'));
  hub.set('p1', 'document/both', doc('both, hub side'));
  applyLocalFiles(project, 'document/both', doc('both, my side'));
  return hub;
}

test('each artifact gets the status that says what to do next', async () => {
  await secondRound();
  const before = revisions();
  const { code, out } = await run('pull');
  expect(statuses(out)).toEqual({
    'document/still': 'up_to_date',
    'document/ahead': 'local_ahead',
    'document/newer': 'updated',
    'document/both': 'conflict',
    'document/fresh': 'created',
    'document/same': 'bound',
    'document/other': 'name_clash',
  });
  // Conflicts and clashes wait for a person.
  expect(code).toBe(2);
  expect(local('document/fresh')).toEqual(doc('fresh'));
  expect(local('document/same')).toEqual(doc('same'));
  expect(revisions()['document/same']).toBeDefined();
  expect(local('document/other')).toEqual(doc('mine'));
  expect(revisions()['document/other']).toBeUndefined();
  expect(local('document/ahead')).toEqual(doc('ahead, edited here'));
  expect(local('document/newer')).toEqual(doc('newer on the hub'));
  expect(local('document/both')).toEqual(doc('both, my side'));
  expect(revisions()['document/both']).toEqual(before['document/both']);

  const text = remoteText(out[0]!)!;
  expect(text.split('\n')[0]).toBe(
    'Pull: 7 artifacts from Personal · 1 created · 1 updated · 1 bound · 1 up_to_date · 1 local_ahead · 1 conflict · 1 name_clash',
  );
  expect(text).toContain(
    '  local_ahead document/ahead · edited here; push it: artdekt push --artifact document/ahead',
  );
  expect(text).toContain(
    '  conflict    document/both · edited here and changed on the Hub; compare with get, then pull --artifact document/both --force',
  );
  expect(text).toContain(
    '  name_clash  document/other · the directory holds something else; pull it under another id with --as <id>, or replace it with --force',
  );
});

test('--dry-run reports the same statuses and writes nothing', async () => {
  await secondRound();
  const config = JSON.stringify(readConfig());
  const files = JSON.stringify(
    ['fresh', 'same', 'other', 'ahead', 'newer', 'both'].map((id) => local(`document/${id}`)),
  );
  const { code, out } = await run('pull', { 'dry-run': true });
  expect(code).toBe(2);
  expect(statuses(out)['document/newer']).toBe('updated');
  expect(statuses(out)['document/fresh']).toBe('created');
  expect(JSON.stringify(readConfig())).toBe(config);
  expect(
    JSON.stringify(
      ['fresh', 'same', 'other', 'ahead', 'newer', 'both'].map((id) => local(`document/${id}`)),
    ),
  ).toBe(files);
  expect(fs.existsSync(path.join(project, '.artdekt/artifacts/document/fresh'))).toBe(false);
  expect(remoteText(out[0]!)!.split('\n')[0]).toMatch(
    /^Pull \(dry run, nothing written\): 7 artifacts from Personal/,
  );
});

test('--force takes the Hub version over local edits and keeps a backup', async () => {
  const hub = await secondRound();
  for (const flag of ['force', 'backup-local']) {
    if (flag === 'backup-local') {
      hub.set('p1', 'document/both', doc('both, hub again'));
      applyLocalFiles(project, 'document/both', doc('both, mine again'));
    }
    const { code, out } = await run('pull', { artifact: 'document/both', [flag]: true });
    expect(code).toBe(0);
    const [result] = out[0]!.results as { status: string; backup: string }[];
    expect(result!.status).toBe('updated');
    expect(local('document/both')).toEqual(hub.get('p1', 'document/both')!.files);
    expect(JSON.parse(fs.readFileSync(result!.backup, 'utf8')).files).toEqual(
      doc(flag === 'force' ? 'both, my side' : 'both, mine again'),
    );
    expect(remoteText(out[0]!)).toContain(`local copy: ${result!.backup}`);
  }
  const clash = await run('pull', { artifact: 'document/other', force: true });
  expect(clash.code).toBe(0);
  expect(local('document/other')).toEqual(doc('hub other'));
  expect(revisions()['document/other']).toBeDefined();
});

test('a failed download leaves that local copy as it was and the others go on', async () => {
  const hub = await fakeHub([{ id: 'p1', name: 'Personal' }]);
  linkTo(hub, 'p1');
  hub.set('p1', 'document/empty', {});
  hub.set('p1', 'document/fine', doc('fine'));
  const { code, out } = await run('pull');
  expect(code).toBe(5);
  expect(statuses(out)).toEqual({ 'document/empty': 'failed', 'document/fine': 'created' });
  expect(fs.existsSync(path.join(project, '.artdekt/artifacts/document/empty'))).toBe(false);
  expect(remoteText(out[0]!)).toContain(
    '  failed      document/empty · Refusing to replace local files with an empty artifact',
  );
});

test('an older Hub without the list still pulls one artifact by name', async () => {
  const hub = await fakeHub([{ id: 'p1', name: 'Personal' }], { list: false });
  linkTo(hub, 'p1');
  hub.set('p1', 'document/plan', doc('plan'));
  await expect(run('pull')).rejects.toThrow(
    'This Hub cannot list a project; update it, or pull one artifact with --artifact <type>/<id>',
  );
  expect((await run('pull', { artifact: 'document/plan' })).code).toBe(0);
  expect(local('document/plan')).toEqual(doc('plan'));
});

test('--as pulls one artifact under another id, and push goes back to it', async () => {
  const hub = await fakeHub([{ id: 'p1', name: 'Personal' }]);
  linkTo(hub, 'p1');
  hub.set('p1', 'document/plan', doc('hub plan'));
  applyLocalFiles(project, 'document/plan', doc('my own plan'));
  const { code, out } = await run('pull', { artifact: 'document/plan', as: 'plan-v2' });
  expect(code).toBe(0);
  expect(statuses(out)).toEqual({ 'document/plan-v2': 'created' });
  expect(remoteText(out[0]!)).toContain('  created     document/plan-v2 (from document/plan)');
  expect(local('document/plan-v2')).toEqual(doc('hub plan'));
  expect(local('document/plan')).toEqual(doc('my own plan'));
  expect(revisions()['document/plan-v2']).toMatchObject({ source: 'document/plan' });

  applyLocalFiles(project, 'document/plan-v2', doc('hub plan, edited here'));
  expect((await run('push', { artifact: 'document/plan-v2' })).code).toBe(0);
  expect(hub.get('p1', 'document/plan')!.files).toEqual(doc('hub plan, edited here'));
  // A later pull of everything keeps it where it was put.
  expect(statuses((await run('pull')).out)).toEqual({ 'document/plan-v2': 'up_to_date' });
});

test('--project by name pulls another project, and its artifacts push back there', async () => {
  const hub = await fakeHub([
    { id: 'p1', name: 'Personal' },
    { id: 'p2', name: 'Team' },
  ]);
  linkTo(hub, 'p1');
  hub.set('p2', 'document/roadmap', doc('team roadmap'));
  const { code, out } = await run('pull', { project: 'Team' });
  expect(code).toBe(0);
  expect(out[0]).toMatchObject({ project: 'p2', projectName: 'Team' });
  expect(statuses(out)).toEqual({ 'document/roadmap': 'created' });
  expect(revisions()['document/roadmap']).toMatchObject({ projectId: 'p2' });
  applyLocalFiles(project, 'document/roadmap', doc('roadmap, edited here'));
  expect((await run('push', { artifact: 'document/roadmap' })).code).toBe(0);
  expect(hub.get('p2', 'document/roadmap')!.files).toEqual(doc('roadmap, edited here'));
  expect(hub.get('p1', 'document/roadmap')).toBeUndefined();
  // The id works too, and so does one artifact of that project.
  hub.set('p2', 'document/notes', doc('notes'));
  expect(statuses((await run('pull', { project: 'p2', artifact: 'document/notes' })).out)).toEqual({
    'document/notes': 'created',
  });
});

test('a project name two projects share, or none has, is refused with the choices', async () => {
  const hub = await fakeHub([
    { id: 'p1', name: 'Personal' },
    { id: 'p2', name: 'Team' },
    { id: 'p3', name: 'Team' },
  ]);
  linkTo(hub, 'p1');
  await expect(run('pull', { project: 'Team' })).rejects.toThrow(
    'Two or more projects are named Team: p2, p3; pass --project <id>',
  );
  await expect(run('pull', { project: 'Nope' })).rejects.toThrow(
    'This device has no access to project Nope; projects: Personal (p1), Team (p2), Team (p3)',
  );
});

test('a Hub link pulls the artifact it points at', async () => {
  const hub = await fakeHub([
    { id: 'p1', name: 'Personal' },
    { id: 'p2', name: 'Team' },
  ]);
  linkTo(hub, 'p1');
  hub.set('p1', 'document/plan', doc('plan'));
  hub.set('p1', 'whiteboard/flow', {
    'scene.excalidraw': Buffer.from('{"type":"excalidraw","version":2,"elements":[]}').toString(
      'base64',
    ),
  });
  const { code, out } = await run('pull', {}, [`${hub.origin}/document/p1-plan?key=abc`]);
  expect(code).toBe(0);
  expect(statuses(out)).toEqual({ 'document/plan': 'created' });
  hub.set('p2', 'document/roadmap', doc('roadmap'));
  expect(
    statuses(
      (
        await run('pull', { project: 'Team', as: 'team-roadmap' }, [
          `${hub.origin}/document/p2-roadmap`,
        ])
      ).out,
    ),
  ).toEqual({
    'document/team-roadmap': 'created',
  });
  await expect(run('pull', {}, ['http://elsewhere.example/document/p1-plan'])).rejects.toThrow(
    `This link is not on the linked Hub ${hub.origin}`,
  );
  await expect(run('pull', {}, [`${hub.origin}/document/nothing`])).rejects.toThrow(
    'No artifact of project Personal has this link',
  );
  await expect(
    run('pull', { artifact: 'document/plan' }, [`${hub.origin}/document/p1-plan`]),
  ).rejects.toThrow('Give either --artifact or a link, not both');
});

test('--as needs one target and a valid id', async () => {
  const hub = await fakeHub([{ id: 'p1', name: 'Personal' }]);
  linkTo(hub, 'p1');
  await expect(run('pull', { as: 'copy' })).rejects.toThrow(
    '--as needs one target: --artifact <type>/<id> or a Hub link',
  );
  await expect(run('pull', { artifact: 'document/plan', as: 'Bad_Id' })).rejects.toThrow(
    '--as must be lowercase letters, digits and hyphens',
  );
});

test('the command line takes one Hub link after pull', async () => {
  const { parse } = await import('../src/cli/command');
  const spec = command('pull');
  const parsed = parse(
    ['http://hub.local/document/x', '--as', 'copy'],
    spec.options ?? {},
    spec.positionals,
  );
  expect(parsed.positionals).toEqual(['http://hub.local/document/x']);
  expect(parsed.values.as).toBe('copy');
});

test("an artifact bound to another project's artifact is a name clash, not an update", async () => {
  const hub = await fakeHub([
    { id: 'p1', name: 'Personal' },
    { id: 'p2', name: 'Team' },
  ]);
  linkTo(hub, 'p1');
  hub.set('p1', 'document/plan', doc('personal plan'));
  hub.set('p2', 'document/plan', doc('team plan'));
  expect((await run('pull')).code).toBe(0);
  const bound = revisions()['document/plan'];
  const { code, out } = await run('pull', { project: 'Team' });
  expect(code).toBe(2);
  expect(statuses(out)).toEqual({ 'document/plan': 'name_clash' });
  expect(remoteText(out[0]!)).toContain('  name_clash  document/plan (from Team document/plan) · ');
  expect(local('document/plan')).toEqual(doc('personal plan'));
  expect(revisions()['document/plan']).toEqual(bound);
  // Under another id it lands next to it.
  expect(
    statuses(
      (await run('pull', { project: 'Team', artifact: 'document/plan', as: 'team-plan' })).out,
    ),
  ).toEqual({
    'document/team-plan': 'created',
  });
});

test('a project this device can no longer read says so, not that the Hub is old', async () => {
  const hub = await fakeHub(
    [
      { id: 'p1', name: 'Personal' },
      { id: 'p2', name: 'Team' },
    ],
    { revoked: ['p1'] },
  );
  linkTo(hub, 'p1');
  await expect(run('pull')).rejects.toThrow(
    'This device can no longer read project p1; run artdekt link again, or ask the Hub owner to grant it',
  );
});

test('a local copy the Hub has rewritten since push is updated, and push says how', async () => {
  const hub = await fakeHub([{ id: 'p1', name: 'Personal' }]);
  linkTo(hub, 'p1');
  hub.set('p1', 'document/plan', doc('normalized by the hub'));
  expect((await run('pull')).code).toBe(0);
  // What a push whose local refresh failed leaves: the Hub revision, the local files' own hash.
  applyLocalFiles(project, 'document/plan', doc('as the agent wrote it'));
  updateConfig((config) => {
    config.bindings[projectKey(project)]!.revisions['document/plan']!.local = filesHash(
      local('document/plan'),
    );
  });
  const { code, out } = await run('pull', { artifact: 'document/plan' });
  expect(code).toBe(0);
  expect(statuses(out)).toEqual({ 'document/plan': 'updated' });
  expect(local('document/plan')).toEqual(doc('normalized by the hub'));
  const source = fs.readFileSync(path.resolve(__dirname, '../src/cli/remote-commands.ts'), 'utf8');
  expect(source).not.toContain('--backup-local if needed');
});
