import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { LoroDoc } from 'loro-crdt';
import { afterEach, expect, test, vi } from 'vitest';

import { artifactPath } from '../src/server/artifact-address';
import { feedbackStore } from '../src/server/feedback/store';
import { type Hub, startHub } from '../src/server/hub';
import { machinePaths } from '../src/server/machine';
import { createStorageSettings } from '../src/server/storage/settings';
import { createStorageUsage } from '../src/server/storage/usage';
import { approvalViewKey } from '../src/shared/approval-view';
import { emptyWhiteboardScene, whiteboardPageFile } from '../src/shared/whiteboard';
import { tempRoot, writeDocument } from './helpers';

const MASTER = 'm'.repeat(48);
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function reservePort(): Promise<number> {
  const server = http.createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

async function fixture(localDocument?: string) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'artdekt-remote-api-')));
  const home = path.join(root, 'server');
  const alpha = path.join(root, 'alpha');
  const beta = path.join(root, 'beta');
  for (const project of [alpha, beta])
    fs.mkdirSync(path.join(project, '.artdekt', 'artifacts'), { recursive: true });
  if (localDocument) {
    const localArtifacts = path.join(alpha, '.artdekt', 'artifacts');
    writeDocument(localArtifacts, 'plan', { 'doc.xml': localDocument });
    artifactPath(localArtifacts, 'document', 'plan');
  }
  const temp = tempRoot();
  const port = await reservePort();
  const origin = `http://127.0.0.1:${port}`;
  const paths = machinePaths({ ARTDEKT_SERVER_HOME: home });
  const active: Hub[] = [];
  async function start() {
    const hub = await startHub({
      host: '127.0.0.1',
      urlHost: '127.0.0.1',
      ...(!localDocument ? { publicOrigin: origin } : {}),
      ports: [port],
      boardPorts: [0],
      viewerDir: temp.viewer,
      runtimeDir: temp.runtime,
      paths,
      token: MASTER,
      version: '0.1.0',
      debounceMs: 20,
    });
    active.push(hub);
    return hub;
  }
  let hub = await start();
  await hub.register(alpha);
  await hub.register(beta);
  cleanups.push(async () => {
    await Promise.all(active.map((item) => item.close().catch(() => undefined)));
    fs.rmSync(root, { recursive: true, force: true });
    for (const dir of [temp.root, temp.viewer, temp.runtime])
      fs.rmSync(dir, { recursive: true, force: true });
  });
  const id = (dir: string) => crypto.createHash('sha256').update(dir).digest('hex').slice(0, 32);
  const request = (route: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    // The fixture restarts on the same port; do not reuse pre-restart pooled sockets.
    headers.set('Connection', 'close');
    return fetch(`${origin}${route}`, { ...init, headers });
  };
  async function login() {
    const pair = await request('/api/remote/auth/device', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Test CLI' }),
    });
    expect(pair.status).toBe(200);
    const { deviceCode, userCode } = (await pair.json()) as {
      deviceCode: string;
      userCode: string;
    };
    const loginPage = await request(`/connect?code=${userCode}`, { redirect: 'manual' });
    expect(loginPage.status).toBe(303);
    expect(loginPage.headers.get('location')).toBe(
      '/login?returnTo=' + encodeURIComponent(`/connect?code=${userCode}`),
    );
    const approve = await request(`/api/remote/auth/approve?key=${MASTER}`, {
      method: 'POST',
      headers: { 'Origin': origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: userCode, projects: [id(alpha)] }),
    });
    expect(approve.status).toBe(200);
    const claimed = await request('/api/remote/auth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceCode }),
    });
    expect(claimed.status).toBe(200);
    const { token } = (await claimed.json()) as { token: string };
    return { token, headers: { Authorization: `Bearer ${token}` } };
  }
  async function restart() {
    await hub.close();
    active.splice(active.indexOf(hub), 1);
    hub = await start();
    return hub;
  }
  return {
    alpha,
    beta,
    home,
    id,
    origin,
    request,
    login,
    restart,
    get hub() {
      return hub;
    },
  };
}

const encode = (text: string) => Buffer.from(text).toString('base64');
const encodeJson = (value: unknown) => encode(JSON.stringify(value));

async function ready(source = '<doc><p blockId="intro">draft</p></doc>') {
  const fx = await fixture();
  const login = await fx.login();
  const project = fx.id(fx.alpha);
  const prefix = `/api/remote/projects/${project}`;
  const call = async (suffix: string, body?: unknown, headers = login.headers) => {
    const claiming = /\/(?:claim|recover)$/.test(suffix);
    if (claiming && body)
      body = {
        ...body,
        token:
          (body as { token?: string }).token ??
          crypto
            .createHash('sha256')
            .update(String((body as { requestId: string }).requestId))
            .digest('hex'),
      };
    const response = await fx.request(`${prefix}/feedback/${suffix}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const json = await response.json();
    if (claiming && response.status === 200) {
      expect(json.task).not.toHaveProperty('token');
      json.task.token = (body as { token: string }).token; // Test-only execution identity, never supplied by the server.
    }
    return { status: response.status, body: json };
  };
  const put = await fx.request(`${prefix}/artifacts/document/plan`, {
    method: 'PUT',
    headers: { ...login.headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      baseRevision: null,
      files: { 'doc.xml': encode(source) },
    }),
  });
  expect(put.status).toBe(200);
  const snapshot = await put.json();
  const browser = async (suffix: string, body?: unknown) => {
    const response = await fx.request(`/api/document/plan/feedback/${suffix}?key=${MASTER}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Origin': fx.origin, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() };
  };
  const comment = await fx.request(`/api/document/plan/comments?key=${MASTER}`, {
    method: 'POST',
    headers: { 'Origin': fx.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ op: 'create', blockId: 'intro', quote: 'draft', text: 'Please revise' }),
  });
  expect(comment.status, await comment.clone().text()).toBe(200);
  const connected = await call('connections', {
    host: 'lody',
    session: 'fixture-session',
    displayName: 'Fixture',
    artifacts: ['document/plan'],
    requestId: 'connect',
  });
  expect(connected.status, JSON.stringify(connected.body)).toBe(200);
  const connection = connected.body.connection;
  const input = await browser('input');
  expect(input.status, JSON.stringify(input.body)).toBe(200);
  const submitted = await browser('submit', {
    connectionId: connection.id,
    submissionKey: 'submit',
    selection: input.body.selection,
  });
  expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
  return {
    fx,
    login,
    project,
    prefix,
    call,
    browser,
    connection,
    input: input.body,
    task: submitted.body.task,
    snapshot,
  };
}

test.each(['codex', 'dsh'])('local question routing and withdrawal for %s', async (host) => {
  const f = await fixture('<doc><ask key="notes" prompt="What else?"/></doc>');
  const info = JSON.parse(
    fs.readFileSync(path.join(f.alpha, '.artdekt/artifacts/.state/server-info'), 'utf8'),
  );
  expect(info.localQuestionProject).toBe(f.id(f.alpha));
  expect(new URL(info.localUrl).origin).toBe(f.origin);
  const endpoint = '/api/document/plan/feedback/questions';
  const browser = async (body?: unknown, origin = f.origin) => {
    const response = await f.request(endpoint, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Origin': origin, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() };
  };
  const chosen = crypto.randomUUID();
  const token = crypto.randomBytes(32).toString('hex');
  const proof = crypto.createHash('sha256').update(token).digest('hex');
  const beat = (project: string, artifact: string, session: string, timestamp = Date.now()) => {
    const dir = path.join(
      project,
      `.artdekt/artifacts/.state/${host}-comment-watch/questions`,
      artifact,
    );
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, session + '.alive'), timestamp + ' ' + proof);
  };
  beat(f.alpha, 'document/plan', chosen);
  beat(f.alpha, 'document/plan', crypto.randomUUID(), Date.now() - 60_000);
  beat(f.alpha, 'document/other', crypto.randomUUID());
  beat(f.beta, 'document/plan', crypto.randomUUID());
  const listing = await browser();
  expect(listing.status, JSON.stringify(listing.body)).toBe(200);
  expect(listing.body.localRecipients).toEqual([
    { host, id: expect.stringMatching(/^[\w-]{43}$/), label: chosen.slice(-6) },
  ]);
  expect(JSON.stringify(listing.body)).not.toContain(chosen);
  const initial = listing.body.items[0];
  const request = {
    action: 'submit',
    id: initial.id,
    version: initial.version,
    answer: 'Keep the current wording.',
    localRecipient: listing.body.localRecipients[0].id,
    submissionKey: 'local-answer',
  };
  expect((await browser(request, 'null')).status).toBe(404);
  expect((await browser({ ...request, connectionId: 'mixed' })).status).toBe(400);
  beat(f.alpha, 'document/plan', chosen, Date.now() - 60_000);
  expect((await browser(request)).body.code).toBe('recipient_unavailable');
  beat(f.alpha, 'document/plan', chosen);
  const submitted = await browser(request);
  expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
  expect(submitted.body.item.localSubmission.state).toBe('queued');
  await f.restart();
  expect((await browser(request)).body.item).toEqual(submitted.body.item);
  const withdrawn = await browser({
    action: 'withdraw',
    id: initial.id,
    version: submitted.body.item.version,
  });
  expect(withdrawn.body.item.answer).toBe(request.answer);
  expect(withdrawn.body.item.localSubmission).toBeUndefined();

  beat(f.alpha, 'document/plan', chosen);
  const next = await browser({
    ...request,
    version: withdrawn.body.item.version,
    submissionKey: 'next',
  });
  const outbox = `/api/local/projects/${f.id(f.alpha)}/document/plan/questions/${request.localRecipient}`;
  const poll = (route = outbox, authorization = token, origin?: string) =>
    f.request(route, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + authorization,
        ...(origin ? { Origin: origin } : {}),
      },
    });
  expect((await poll(outbox, 'a'.repeat(64))).status).toBe(404);
  expect((await poll(outbox, token, f.origin)).status).toBe(404);
  expect((await poll(outbox.replace('/plan/', '/other/'))).status).toBe(404);
  const response = await poll();
  expect(response.status).toBe(200);
  const delivery = (await response.json()).delivery;
  expect(delivery).toMatchObject({
    id: next.body.item.localSubmission.id,
    answer: request.answer,
  });
  expect(
    (await browser({ action: 'withdraw', id: initial.id, version: next.body.item.version })).status,
  ).toBe(409);
  expect((await poll(outbox + '/' + delivery.id)).status).toBe(200);
  expect((await poll(outbox + '/' + delivery.id)).status).toBe(200);
  expect(await (await poll()).json()).toEqual({ delivery: null });
  expect((await browser()).body.items[0].localSubmission).toMatchObject({
    state: 'delivered',
    withdrawable: false,
  });
});

test('a document revision changed after submission cancels the queued local answer', async () => {
  const definition = '<ask key="notes" prompt="What else?"/>';
  const f = await fixture(`<doc><p>Original</p>${definition}</doc>`);
  const artifact = 'document/plan';
  const file = path.join(f.alpha, '.artdekt/artifacts', artifact, 'doc.xml');
  const session = crypto.randomUUID();
  const token = crypto.randomBytes(32).toString('hex');
  const proof = crypto.createHash('sha256').update(token).digest('hex');
  const dir = path.join(f.alpha, '.artdekt/artifacts/.state/pi-comment-watch/questions', artifact);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, session + '.alive'), Date.now() + ' ' + proof);

  const browser = (body?: object) =>
    f.request(
      `/api/${artifact}/feedback/questions`,
      body
        ? {
            method: 'POST',
            headers: { 'Origin': f.origin, 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }
        : undefined,
    );
  const listing = await (await browser()).json();
  const answer = 'Remember this answer.';
  expect(
    (
      await browser({
        action: 'submit',
        id: 'notes',
        version: listing.items[0].version,
        answer,
        localRecipient: listing.localRecipients[0].id,
        submissionKey: 'stale-source',
      })
    ).status,
  ).toBe(200);
  fs.writeFileSync(file, `<doc><p>Revised</p>${definition}</doc>`);
  const endpoint = `/api/local/projects/${f.id(f.alpha)}/${artifact}/questions/${listing.localRecipients[0].id}`;
  const poll = await f.request(endpoint, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token },
  });
  expect(await poll.json()).toEqual({ delivery: null });
  expect((await (await browser()).json()).items[0]).toMatchObject({ answer });
  expect((await (await browser()).json()).items[0]).not.toHaveProperty('localSubmission');
});

test('document question drafts persist and only explicit submission reaches the connected Agent', async () => {
  const f = await ready(
    '<doc><p blockId="intro">draft</p>' +
      '<ask key="timing" prompt="When?" options=\'[{"id":"now","label":"Now"},{"id":"later","label":"Later"}]\' recommended="now"/>' +
      '<ask key="notes" prompt="What else?"/></doc>',
  );
  const first = (await f.browser('questions')).body.items;
  expect(first.map((item: { id: string }) => item.id)).toEqual(['timing', 'notes']);
  const original = first[0];
  expect(
    (
      await f.browser('questions', {
        action: 'draft',
        id: 'timing',
        version: original.version,
        answer: 'other',
      })
    ).status,
  ).toBe(400);
  const saved = await f.browser('questions', {
    action: 'draft',
    id: 'timing',
    version: original.version,
    answer: 'now',
  });
  expect(saved.status).toBe(200);
  expect(saved.body.item).toMatchObject({ id: 'timing', answer: 'now' });
  expect(
    (await f.call('tasks')).body.tasks.map((task: { questionId?: string }) => task.questionId),
  ).toEqual([undefined]);
  await f.fx.restart();
  const items = (await f.browser('questions')).body.items;
  expect(items[0]).toEqual(saved.body.item);
  expect(
    (
      await f.browser('questions', {
        action: 'draft',
        id: 'timing',
        version: original.version,
        answer: 'later',
      })
    ).body.code,
  ).toBe('feedback_changed');

  const submit = {
    action: 'submit',
    id: 'timing',
    version: items[0].version,
    answer: 'now',
    submissionKey: 'answer-timing',
    connectionId: f.connection.id,
  };
  const submitted = await f.browser('questions', submit);
  expect(submitted.status).toBe(200);
  const queued = submitted.body.item;
  expect(queued.task).toMatchObject({ state: 'queued', withdrawable: true });
  const savedTasks = feedbackStore(f.fx.home, f.project).load().tasks;
  const commentTask = savedTasks.find(({ id }) => id === f.task.id);
  expect(commentTask?.artifactAddress).toBeDefined();
  expect(savedTasks.find(({ id }) => id === queued.task.id)?.artifactAddress).toBe(
    commentTask?.artifactAddress,
  );
  expect((await f.browser('questions', submit)).body.item).toEqual(queued);
  expect((await f.browser('questions', { ...submit, answer: 'later' })).body.code).toBe(
    'idempotency_conflict',
  );
  const pending = (await f.call('tasks')).body.tasks.find(
    (task: { id: string }) => task.id === queued.task.id,
  );
  expect(pending).toMatchObject({ questionId: 'timing' });
  expect(pending).not.toHaveProperty('questionContext');
  const detail = (await f.call(`tasks/${queued.task.id}`)).body.task;
  expect(detail.questionContext).toMatchObject({
    definition: { id: 'timing', prompt: 'When?', recommended: 'now' },
    answer: 'now',
  });
  const claimInput = { connectionId: f.connection.id, generation: 1, claimant: 'fixture-session' };
  const claimed = await f.call(`tasks/${queued.task.id}/claim`, {
    ...claimInput,
    requestId: 'claim-first-question',
  });
  expect(claimed.status).toBe(200);
  const withdrawn = await f.browser('questions', {
    action: 'withdraw',
    id: 'timing',
    version: queued.version,
  });
  expect(withdrawn.body.item).toMatchObject({ id: 'timing', answer: 'now' });
  expect(withdrawn.body.item).not.toHaveProperty('task');
  expect(
    (
      await f.call(`tasks/${queued.task.id}/result`, {
        ...claimed.body.task,
        operationId: 'withdrawn-question-reply',
        questionReply: 'Seen',
      })
    ).body.code,
  ).toBe('stale_claim');

  const notes = await f.browser('questions', {
    action: 'submit',
    id: 'notes',
    version: items[1].version,
    answer: '  Keep the title.  ',
    submissionKey: 'answer-notes',
    connectionId: f.connection.id,
  });
  expect(notes.status).toBe(200);
  const taskId = notes.body.item.task.id;
  expect(notes.body.item.answer).toBe('Keep the title.');
  const nextClaim = await f.call(`tasks/${taskId}/claim`, {
    ...claimInput,
    requestId: 'claim-notes',
  });
  expect(nextClaim.status).toBe(200);
  const reply = {
    ...nextClaim.body.task,
    operationId: 'reply-notes',
    questionReply: 'The title stays.',
  };
  expect((await f.call(`tasks/${taskId}/result`, reply)).body.task.state).toBe('awaiting_review');
  expect((await f.call(`tasks/${taskId}/result`, reply)).status).toBe(200);
  expect(
    (await f.call(`tasks/${taskId}/result`, { ...reply, questionReply: 'Changed' })).body.code,
  ).toBe('idempotency_conflict');
  expect((await f.browser(`tasks/${taskId}/accept`, {})).body.task.state).toBe('accepted');
  expect((await f.call(`tasks/${taskId}/result`, reply)).status).toBe(200);
  await f.fx.restart();
  expect((await f.browser('questions')).body.items[1]).toMatchObject({
    answer: 'Keep the title.',
    task: { state: 'accepted', reply: 'The title stays.', withdrawable: false },
  });
});

test('real hub restores a legacy batch across restart, claims once, returns revision/reply, and accepts only by browser action', async () => {
  const f = await ready();
  const store = feedbackStore(f.fx.home, f.project);
  const saved = store.load();
  expect(saved.tasks[0]).toHaveProperty('artifactAddress');
  delete saved.tasks[0]!.artifactAddress;
  store.save(saved, () => undefined);
  await f.fx.restart();
  expect((await f.call('tasks')).body.tasks[0].id).toBe(f.task.id);
  const claimInput = {
    connectionId: f.connection.id,
    generation: f.connection.generation,
    claimant: 'fixture-session',
    requestId: 'claim',
  };
  const claimed = await f.call(`tasks/${f.task.id}/claim`, claimInput);
  expect(claimed.status, JSON.stringify(claimed.body)).toBe(200);
  const credential = claimed.body.task;
  expect((await f.call(`tasks/${f.task.id}/claim`, claimInput)).body.task.token).toBe(
    credential.token,
  );
  expect(JSON.stringify((await f.call('tasks')).body)).not.toContain(credential.token);
  const result = {
    ...credential,
    operationId: 'result',
    upload: {
      baseRevision: credential.inputRevision,
      files: { 'doc.xml': encode('<doc><p blockId="intro">revised</p></doc>') },
    },
    replies: [{ threadId: f.input.selection[0].threadId, text: 'Revised intro' }],
  };
  const completed = await f.call(`tasks/${f.task.id}/result`, result);
  expect(completed.status, JSON.stringify(completed.body)).toBe(200);
  expect(completed.body.task.state).toBe('awaiting_review');
  const replay = await f.call(`tasks/${f.task.id}/result`, result);
  expect(replay.status, JSON.stringify(replay.body)).toBe(200);
  const comments = (await f.browser('input')).body.threads;
  expect(comments[0].messages.filter((m: { author: string }) => m.author === 'agent')).toHaveLength(
    1,
  );
  expect(comments[0].status).toBe('open');
  expect((await f.call(`tasks/${f.task.id}/accept`, credential)).status).toBe(404);
  expect((await f.browser(`tasks/${f.task.id}/accept`, {})).body.task.state).toBe('accepted');
  expect((await f.browser('input')).body.threads[0].status).toBe('open');
});

test('real hub rejects cross-project, browser remote credentials, stale generation and revoked devices', async () => {
  const f = await ready();
  const other = await f.fx.request(
    `/api/remote/projects/${f.fx.id(f.fx.beta)}/feedback/tasks/${f.task.id}`,
    { headers: f.login.headers },
  );
  expect(other.status).toBe(404);
  expect(
    (
      await f.call('tasks', undefined, {
        ...f.login.headers,
        Origin: f.fx.origin,
      } as typeof f.login.headers)
    ).status,
  ).toBe(401);
  const claimed = await f.call(`tasks/${f.task.id}/claim`, {
    connectionId: f.connection.id,
    generation: 1,
    claimant: 'fixture-session',
    requestId: 'claim',
  });
  expect(claimed.status).toBe(200);
  expect((await f.browser(`connections/${f.connection.id}/pause`, {})).status).toBe(200);
  expect((await f.browser(`connections/${f.connection.id}/resume`, {})).status).toBe(200);
  expect((await f.call(`tasks/${f.task.id}/renew`, claimed.body.task)).status).toBe(200);
  const revoke = await f.fx.request('/api/remote/auth/session', {
    method: 'DELETE',
    headers: f.login.headers,
  });
  expect(revoke.status).toBe(200);
  expect((await f.call('tasks')).status).toBe(401);
  expect(
    (
      await f.browser('submit', {
        connectionId: f.connection.id,
        submissionKey: 'later',
        selection: f.input.selection,
      })
    ).body.code,
  ).toBe('connection_unauthorized');
});

test('real CLI uses isolated credentials, prints safe pending, stores claims privately and returns nonzero on rejection', async () => {
  const f = await ready();
  const local = path.join(f.fx.home, 'cli-project');
  fs.mkdirSync(local);
  const client = path.join(f.fx.home, 'client');
  fs.mkdirSync(client);
  const config = {
    servers: {
      [f.fx.origin]: {
        token: f.login.token,
        deviceId: 'fixture',
        deviceName: 'Fixture',
        expiresAt: Date.now() + 60_000,
      },
    },
    bindings: { [local]: { origin: f.fx.origin, projectId: f.project, revisions: {} } },
  };
  fs.writeFileSync(path.join(client, 'connections.json'), JSON.stringify(config), { mode: 0o600 });
  const run = (args: string[]) =>
    promisify(execFile)(
      process.execPath,
      [
        path.resolve('dist/cli.cjs'),
        'remote',
        'feedback',
        ...args,
        '--project-dir',
        local,
        '--json',
      ],
      {
        env: {
          ...process.env,
          ARTDEKT_CLIENT_HOME: client,
          ARTDEKT_NO_UPDATE_CHECK: '1',
          ARTDEKT_CLOUD_ORIGIN: 'http://127.0.0.1:9',
          XDG_CONFIG_HOME: path.join(f.fx.home, 'xdg'),
          ARTDEKT_RUNTIME_DIR: path.join(f.fx.home, 'runtime'),
        },
      },
    );
  const pending = await run(['pending']);
  expect(pending.stdout).toContain(f.task.id);
  expect(pending.stdout).not.toContain(f.login.token);
  const manifest = path.join(f.fx.home, 'claim.json');
  fs.writeFileSync(
    manifest,
    JSON.stringify({
      connectionId: f.connection.id,
      generation: 1,
      claimant: 'fixture-session',
      requestId: 'cli-claim',
    }),
  );
  const credential = path.join(f.fx.home, 'claim-private.json');
  const unsafe = path.join(f.fx.home, 'unsafe-claim.json');
  fs.symlinkSync('/dev/null', unsafe);
  await expect(
    run(['claim', '--task', f.task.id, '--input', manifest, '--claim-file', unsafe]),
  ).rejects.toMatchObject({ code: 1 });
  expect((await f.call(`tasks/${f.task.id}`)).body.task.state).toBe('queued');
  // Drop the first claim response only after the real Hub has committed it.
  const end = http.ServerResponse.prototype.end;
  let dropped = false;
  const disconnect = vi.spyOn(http.ServerResponse.prototype, 'end').mockImplementation(function (
    this: http.ServerResponse,
    ...args: Parameters<typeof end>
  ) {
    const data = args[0];
    if (!dropped && typeof data === 'string') {
      try {
        const response = JSON.parse(data);
        if (response.task?.state === 'running' && response.task?.id === f.task.id) {
          expect(fs.existsSync(credential)).toBe(true);
          const saved = JSON.parse(fs.readFileSync(credential, 'utf8'));
          expect(saved.token).toMatch(/^[a-f0-9]{64}$/);
          expect(saved.requestId).toBeTruthy();
          dropped = true;
          this.destroy();
          return this;
        }
      } catch {
        /* Non-JSON response. */
      }
    }
    return end.apply(this, args);
  });
  await expect(
    run(['claim', '--task', f.task.id, '--input', manifest, '--claim-file', credential]),
  ).rejects.toMatchObject({ code: 1 });
  disconnect.mockRestore();
  expect(dropped).toBe(true);
  const committed = (await f.call(`tasks/${f.task.id}`)).body.task;
  const savedBeforeRetry = JSON.parse(fs.readFileSync(credential, 'utf8'));
  const claimed = await run([
    'claim',
    '--task',
    f.task.id,
    '--input',
    manifest,
    '--claim-file',
    credential,
  ]);
  const retried = JSON.parse(claimed.stdout.trim()).task;
  expect(retried.attempt).toBe(committed.attempt);
  expect(retried.leaseUntil).toBe(committed.leaseUntil);
  expect(JSON.parse(fs.readFileSync(credential, 'utf8')).requestId).toBe(
    savedBeforeRetry.requestId,
  );
  const secret = JSON.parse(fs.readFileSync(credential, 'utf8'));
  expect(secret.token).toMatch(/^[a-f0-9]{64}$/);
  expect(claimed.stdout).not.toContain(secret.token);
  expect(
    fs.readFileSync(path.join(f.fx.home, 'feedback', `${f.project}.json`), 'utf8'),
  ).not.toContain(secret.token);
  expect(fs.statSync(credential).mode & 0o077).toBe(0);
  const replay = await run([
    'claim',
    '--task',
    f.task.id,
    '--input',
    manifest,
    '--claim-file',
    credential,
  ]);
  expect(replay.stdout).not.toContain(secret.token);
  expect(JSON.parse(fs.readFileSync(credential, 'utf8')).token).toBe(secret.token);
  expect((await run(['pending'])).stdout).not.toContain(secret.token);
  await f.fx.request('/api/remote/auth/session', { method: 'DELETE', headers: f.login.headers });
  await expect(run(['pending'])).rejects.toMatchObject({ code: 1 });
});

test.each(['uploaded', 'replied', 'complete'])(
  'result resumes after persistence fails at %s without duplicate upload or reply',
  async (stage) => {
    const f = await ready();
    const claimed = await f.call(`tasks/${f.task.id}/claim`, {
      connectionId: f.connection.id,
      generation: 1,
      claimant: 'fixture-session',
      requestId: 'claim',
    });
    const result = {
      ...claimed.body.task,
      operationId: 'interrupted',
      upload: {
        baseRevision: claimed.body.task.inputRevision,
        files: { 'doc.xml': encode('<doc><p blockId="intro">after crash</p></doc>') },
      },
      replies: [{ threadId: f.input.selection[0].threadId, text: 'Changed once' }],
    };
    const rename = fs.renameSync;
    let injected = false;
    const fault = vi.spyOn(fs, 'renameSync').mockImplementation((source, destination) => {
      if (
        !injected &&
        String(destination) === path.join(f.fx.home, 'feedback', `${f.project}.json`)
      ) {
        const data = JSON.parse(fs.readFileSync(source, 'utf8'));
        if (data.tasks[0].operation?.stage === stage) {
          injected = true;
          throw new Error('simulated persistence interruption');
        }
      }
      return rename(source, destination);
    });
    expect((await f.call(`tasks/${f.task.id}/result`, result)).status).toBe(500);
    expect(injected).toBe(true);
    fault.mockRestore();
    await f.fx.restart();
    const resumed = await f.call(`tasks/${f.task.id}/result`, result);
    expect(resumed.status, JSON.stringify(resumed.body)).toBe(200);
    expect(resumed.body.task.state).toBe('awaiting_review');
    const comments = (await f.browser('input')).body.threads;
    expect(
      comments[0].messages.filter((m: { author: string }) => m.author === 'agent'),
    ).toHaveLength(1);
    expect(
      (
        await f.call(`tasks/${f.task.id}/result`, {
          ...result,
          replies: [{ ...result.replies[0], text: 'Different' }],
        })
      ).body.code,
    ).toBe('idempotency_conflict');
  },
);

test('new browser feedback during execution queues separately and cannot accept running work', async () => {
  const f = await ready();
  const claimed = await f.call(`tasks/${f.task.id}/claim`, {
    connectionId: f.connection.id,
    generation: 1,
    claimant: 'fixture-session',
    requestId: 'claim',
  });
  expect(claimed.status).toBe(200);
  const reply = await f.fx.request(`/api/document/plan/comments?key=${MASTER}`, {
    method: 'POST',
    headers: { 'Origin': f.fx.origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      op: 'reply',
      threadId: f.input.selection[0].threadId,
      text: 'Another requirement',
    }),
  });
  expect(reply.status).toBe(200);
  const input = (await f.browser('input')).body;
  const second = await f.browser('submit', {
    connectionId: f.connection.id,
    submissionKey: 'next',
    selection: input.selection,
  });
  expect(second.status).toBe(200);
  expect(second.body.task.state).toBe('queued');
  expect(second.body.task.threads[0].messages).toHaveLength(2);
  expect((await f.call(`tasks/${f.task.id}`)).body.task.threads[0].messages).toHaveLength(1);
  expect(
    (
      await f.call(`tasks/${second.body.task.id}/claim`, {
        connectionId: f.connection.id,
        generation: 1,
        claimant: 'fixture-session',
        requestId: 'claim-next',
      })
    ).body.code,
  ).toBe('artifact_busy');
  expect((await f.browser(`tasks/${f.task.id}/accept`, {})).status).toBe(409);
  expect((await f.browser(`tasks/${f.task.id}/retry`, {})).status).toBe(409);
  expect(
    (
      await f.call(`tasks/${f.task.id}/fail`, {
        ...claimed.body.task,
        errorCode: 'host_interrupted',
      })
    ).status,
  ).toBe(200);
  expect((await f.browser(`tasks/${f.task.id}/retry`, {})).body.task.state).toBe('needs_attention');
});

test('revocation during result preparation is rechecked before installing source bytes', async () => {
  const f = await ready();
  const claimed = await f.call(`tasks/${f.task.id}/claim`, {
    connectionId: f.connection.id,
    generation: 1,
    claimant: 'fixture-session',
    requestId: 'claim',
  });
  const before = fs.readFileSync(
    path.join(f.fx.alpha, '.artdekt/artifacts/document/plan/doc.xml'),
    'utf8',
  );
  const stat = fs.promises.lstat;
  let revoked = false;
  const fault = vi
    .spyOn(fs.promises, 'lstat')
    .mockImplementation(async (...args: Parameters<typeof stat>) => {
      const state = JSON.parse(
        fs.readFileSync(path.join(f.fx.home, 'feedback', `${f.project}.json`), 'utf8'),
      );
      if (!revoked && state.tasks[0].operation?.stage === 'prepared') {
        revoked = true;
        expect(
          (
            await f.fx.request('/api/remote/auth/session', {
              method: 'DELETE',
              headers: f.login.headers,
            })
          ).status,
        ).toBe(200);
      }
      return stat(...args);
    });
  const result = await f.call(`tasks/${f.task.id}/result`, {
    ...claimed.body.task,
    operationId: 'revoked',
    upload: {
      baseRevision: claimed.body.task.inputRevision,
      files: { 'doc.xml': encode('<doc><p blockId="intro">must not install</p></doc>') },
    },
    replies: [{ threadId: f.input.selection[0].threadId, text: 'Not applied' }],
  });
  fault.mockRestore();
  expect(revoked).toBe(true);
  expect(result.status).toBe(401);
  expect(
    fs.readFileSync(path.join(f.fx.alpha, '.artdekt/artifacts/document/plan/doc.xml'), 'utf8'),
  ).toBe(before);
});

test('feedback metadata is charged to storage quotas and oversized HTTP metadata is rejected', async () => {
  const f = await ready();
  const usage = createStorageUsage({
    projects: () => [{ dir: f.fx.alpha, owner: 'owner' }],
    snapshotsRoot: path.join(f.fx.home, 'shares/snapshots'),
    snapshots: () => [],
    metadataRoot: path.join(f.fx.home, 'feedback'),
    metadataOwner: () => 'owner',
  });
  const report = await usage.read('shared');
  expect(report.history).toBeGreaterThanOrEqual(
    fs.statSync(path.join(f.fx.home, 'feedback', `${f.project}.json`)).size,
  );
  expect((await f.call('connections', { padding: 'x'.repeat(256 * 1024) })).status).toBe(413);
  createStorageSettings(f.fx.home).setSharedLimit(0);
  const before = fs.readFileSync(path.join(f.fx.home, 'feedback', `${f.project}.json`), 'utf8');
  expect(
    (
      await f.browser('submit', {
        connectionId: f.connection.id,
        submissionKey: 'quota-denied',
        selection: f.input.selection,
      })
    ).body.code,
  ).toBe('storage_quota_exceeded');
  expect(fs.readFileSync(path.join(f.fx.home, 'feedback', `${f.project}.json`), 'utf8')).toBe(
    before,
  );
  createStorageSettings(f.fx.home).setSharedLimit(1024 * 1024 * 1024);
});

const boardPage = 'pages/main/demo.html';
const boardFiles = {
  'canvas.json': encodeJson({
    version: 1,
    pages: [{ id: 'main', name: 'Main' }],
    boards: { demo: { page: 'main', file: boardPage, x: 0, y: 0, w: 640, h: 400 } },
  }),
  [boardPage]: encode('<html><body>before</body></html>'),
};

const shape = { id: 'shared-shape-id', type: 'rectangle', x: 20, y: 40, width: 100, height: 80 };
const mainScene = { ...emptyWhiteboardScene(), elements: [shape] };
const reviewScene = { ...emptyWhiteboardScene(), elements: [{ ...shape, x: 200 }] };
const reviewPage = whiteboardPageFile('review');
const whiteboardFiles = {
  'scene.excalidraw': encodeJson(mainScene),
  'pages.json': encodeJson({ version: 1, pages: [{ id: 'review', title: 'Review' }] }),
  [reviewPage]: encodeJson(reviewScene),
};

const opening = { id: 'opening', title: 'Opening', body: 'Start here', notes: 'Private opener' };
const details = { id: 'details', title: 'Details', body: 'More context', notes: 'Private details' };
const deck = { version: 1, title: 'Review', slides: [opening, details] };

const storyboardAsset = 'assets/frame.png';
const revisedFrame = 'assets/revised-frame.png';
const framePng =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/YwAAAABJRU5ErkJggg==';
const still = {
  id: 'still',
  asset: storyboardAsset,
  startMs: 0,
  trimMs: 0,
  durationMs: 1000,
};
const mainTrack = { id: 'main', kind: 'video', name: 'Main', clips: [still] };
const overlayTrack = { id: 'overlay', kind: 'video', name: 'Overlay', clips: [] };
const storyboard = { version: 1, title: 'Review', tracks: [mainTrack, overlayTrack] };
const storyboardFiles = {
  'timeline.json': encodeJson(storyboard),
  [storyboardAsset]: framePng,
};

interface FeedbackCase {
  anchor: Record<string, unknown>;
  files: Record<string, string>;
  revisedFiles: Record<string, string>;
  sourceFile: string;
  type: string;
}

const feedbackCases: FeedbackCase[] = [
  {
    type: 'artboard',
    anchor: { page: 'main', board: 'demo', x: 10, y: 10 },
    files: boardFiles,
    revisedFiles: { ...boardFiles, [boardPage]: encode('<html><body>after</body></html>') },
    sourceFile: 'canvas.json',
  },
  {
    type: 'whiteboard',
    anchor: { page: 'review', elementIds: [shape.id] },
    files: whiteboardFiles,
    revisedFiles: {
      ...whiteboardFiles,
      [reviewPage]: encodeJson({ ...reviewScene, elements: [{ ...shape, x: 300 }] }),
    },
    sourceFile: reviewPage,
  },
  {
    type: 'slides',
    anchor: { slideId: details.id },
    files: { 'deck.json': encodeJson(deck) },
    revisedFiles: {
      'deck.json': encodeJson({
        ...deck,
        slides: [
          { ...details, body: 'Revised details', notes: 'Private revised details' },
          opening,
        ],
      }),
    },
    sourceFile: 'deck.json',
  },
  {
    type: 'storyboard',
    anchor: { clipId: still.id },
    files: storyboardFiles,
    revisedFiles: {
      ...storyboardFiles,
      [revisedFrame]: framePng,
      'timeline.json': encodeJson({
        ...storyboard,
        tracks: [
          { ...mainTrack, clips: [] },
          { ...overlayTrack, clips: [{ ...still, asset: revisedFrame, startMs: 500 }] },
        ],
      }),
    },
    sourceFile: 'timeline.json',
  },
];

test.each(feedbackCases)(
  'real hub completes $type feedback using its saved anchor and revision',
  async ({ type, anchor, files, revisedFiles, sourceFile }) => {
    const fx = await fixture();
    const login = await fx.login();
    const project = fx.id(fx.alpha);
    const artifact = `${type}/feedback-demo`;
    const remote = `/api/remote/projects/${project}`;
    const artifactRoute = `${remote}/artifacts/${artifact}`;
    const feedbackRoute = `${remote}/feedback`;
    const request = async (route: string, init: RequestInit, status = 200) => {
      const response = await fx.request(route, init);
      const body = await response.text();
      expect(response.status, body).toBe(status);
      return JSON.parse(body);
    };
    const remoteRequest = (
      route: string,
      body?: unknown,
      { method = 'POST', status = 200, headers = login.headers } = {},
    ) =>
      request(
        route,
        body === undefined
          ? { headers }
          : {
              method,
              headers: { ...headers, 'Content-Type': 'application/json' },
              body: JSON.stringify(body),
            },
        status,
      );
    const put = (baseRevision: string | null, files: Record<string, string>) =>
      remoteRequest(artifactRoute, { baseRevision, files }, { method: 'PUT' });

    const initial = await put(null, files);
    expect(initial.files).toEqual(files);
    const viewer = new URL(initial.url);
    expect(viewer.pathname).toMatch(new RegExp(`^/${type}/[A-Za-z0-9]{21}$`));
    expect(viewer.searchParams.has('key')).toBe(false);
    const browserRoute = `/api${viewer.pathname}`;
    const browser = (route: string, body?: unknown) =>
      request(
        `${route}?key=${MASTER}`,
        body === undefined
          ? { headers: { 'Sec-Fetch-Site': 'same-origin' } }
          : {
              method: 'POST',
              headers: { 'Origin': fx.origin, 'Content-Type': 'application/json' },
              body: JSON.stringify(body),
            },
      );

    const humanText = 'Private request for a revision';
    const replyText = 'The requested revision is ready';
    const localFile = path.join(fx.alpha, '.artdekt/artifacts', artifact, 'local-notes.txt');
    fs.writeFileSync(localFile, 'Local working notes stay private.');
    const commentsRoute =
      type === 'artboard' ? `/api/${artifact}/comments` : `${browserRoute}/comments`;
    await browser(commentsRoute, {
      op: 'create',
      ...(type === 'artboard' ? { anchor } : anchor),
      text: humanText,
    });
    const { connection } = await remoteRequest(`${feedbackRoute}/connections`, {
      host: 'lody',
      session: 'fixture-session',
      displayName: 'Fixture',
      artifacts: [artifact],
      requestId: 'connect',
    });
    expect(connection.artifacts).toEqual([artifact]);

    const inputRoute = `${browserRoute}/feedback/input`;
    const input = await browser(inputRoute);
    expect(input).toMatchObject({ artifact, revision: initial.revision });
    expect(input.threads).toHaveLength(1);
    const [original] = input.threads;
    expect(original.anchor).toMatchObject(anchor);
    expect(input.selection).toMatchObject([{ threadId: original.id }]);
    expect((await fx.request(inputRoute)).status).toBe(404);

    const { task } = await browser(`${browserRoute}/feedback/submit`, {
      connectionId: connection.id,
      submissionKey: 'submit',
      selection: input.selection,
    });
    expect(task).toMatchObject({ artifact, state: 'queued', inputRevision: initial.revision });
    const taskRoute = `${feedbackRoute}/tasks/${task.id}`;
    const token = 'b'.repeat(64);
    const claimInput = {
      connectionId: connection.id,
      generation: connection.generation,
      claimant: 'fixture-session',
      requestId: 'claim',
      token,
    };
    const { task: claimed } = await remoteRequest(`${taskRoute}/claim`, claimInput);
    expect(claimed).toMatchObject({
      id: task.id,
      artifact,
      state: 'running',
      inputRevision: initial.revision,
      threads: input.threads,
    });
    expect(JSON.stringify(claimed)).not.toContain(token);
    const otherDevice = await fx.login();
    await remoteRequest(taskRoute, undefined, { headers: otherDevice.headers, status: 404 });

    const result = {
      attempt: claimed.attempt,
      connectionId: connection.id,
      generation: claimed.generation,
      token,
      operationId: 'result',
      upload: { baseRevision: claimed.inputRevision, files: revisedFiles },
      replies: [{ threadId: original.id, text: replyText }],
    };
    const resultRoute = `${taskRoute}/result`;
    if (type === 'whiteboard') {
      const identityFile = path.join(path.dirname(localFile), '.artifact-id');
      const originalIdentity = fs.readFileSync(identityFile, 'utf8');
      const replacementId = 'ReplacementIdentity01';
      fs.writeFileSync(identityFile, `${replacementId}\n`);
      await fx.restart();
      expect((await remoteRequest(resultRoute, result, { status: 409 })).code).toBe(
        'artifact_identity_changed',
      );
      const replacementRoute = `/api/whiteboard/${replacementId}/feedback`;
      const blocked = {
        id: task.id,
        state: 'running',
        claimable: false,
        recoverable: false,
        blockedReason: 'artifact_identity_changed',
      };
      expect((await remoteRequest(`${feedbackRoute}/tasks`)).tasks).toMatchObject([blocked]);
      expect((await remoteRequest(taskRoute)).task).toMatchObject({
        ...blocked,
        threads: input.threads,
      });

      expect((await browser(`${replacementRoute}/tasks`)).tasks).toEqual([]);
      const replacementInput = await browser(`${replacementRoute}/input`);
      expect(replacementInput.revision).toBe(initial.revision);
      expect(replacementInput.selection).toEqual(input.selection);
      const { task: replacement } = await browser(`${replacementRoute}/submit`, {
        connectionId: connection.id,
        submissionKey: 'submit-replacement',
        selection: replacementInput.selection,
      });
      expect(replacement.id).not.toBe(task.id);
      expect(replacement).toMatchObject({ artifact, state: 'queued', claimable: true });
      const { tasks: pending } = await remoteRequest(`${feedbackRoute}/tasks`);
      expect(pending).toEqual(
        expect.arrayContaining([
          expect.objectContaining(blocked),
          expect.objectContaining({ id: replacement.id, claimable: true }),
        ]),
      );
      const replacementClaim = await remoteRequest(
        `${feedbackRoute}/tasks/${replacement.id}/claim`,
        { ...claimInput, requestId: 'claim-replacement', token: 'c'.repeat(64) },
      );
      expect(replacementClaim.task).toMatchObject({ id: replacement.id, state: 'running' });
      await browser(`${replacementRoute}/tasks/${replacement.id}/cancel`, {});
      fs.writeFileSync(identityFile, originalIdentity);
      await fx.restart();
    }
    const concurrentFiles = {
      ...files,
      [sourceFile]: encode(`${Buffer.from(files[sourceFile]!, 'base64').toString('utf8')}\n`),
    };
    const concurrent = await put(initial.revision, concurrentFiles);
    expect(concurrent.revision).not.toBe(initial.revision);
    expect((await remoteRequest(resultRoute, result, { status: 409 })).code).toBe(
      'revision_conflict',
    );
    expect(await remoteRequest(artifactRoute)).toEqual(concurrent);
    expect((await browser(inputRoute)).threads).toEqual(input.threads);
    expect(await put(concurrent.revision, files)).toEqual(initial);

    const { task: completed } = await remoteRequest(resultRoute, result);
    expect(completed.state).toBe('awaiting_review');
    expect(completed.outputRevision).not.toBe(claimed.inputRevision);
    await fx.restart();
    expect((await remoteRequest(resultRoute, result)).task).toEqual(completed);
    expect(
      (
        await remoteRequest(
          resultRoute,
          { ...result, replies: [{ threadId: original.id, text: 'Different reply' }] },
          { status: 409 },
        )
      ).code,
    ).toBe('idempotency_conflict');

    expect(await remoteRequest(artifactRoute)).toEqual({
      files: revisedFiles,
      revision: completed.outputRevision,
      url: initial.url,
    });
    expect(fs.readFileSync(localFile, 'utf8')).toBe('Local working notes stay private.');
    const browserTaskRoute = `${browserRoute}/feedback/tasks/${task.id}`;
    expect((await browser(browserTaskRoute)).task).toMatchObject({
      artifact,
      state: 'awaiting_review',
      outputRevision: completed.outputRevision,
    });
    await remoteRequest(`${taskRoute}/accept`, {}, { status: 404 });
    expect((await browser(`${browserTaskRoute}/accept`, {})).task.state).toBe('accepted');
    const reviewed = await browser(inputRoute);
    expect(reviewed).toMatchObject({ artifact, revision: completed.outputRevision });
    expect(reviewed.threads).toHaveLength(1);
    const [updated] = reviewed.threads;
    expect(updated).toMatchObject({ id: original.id, status: 'open' });
    expect(updated.anchor).toEqual(original.anchor);
    expect(updated.messages).toMatchObject([
      original.messages[0],
      { author: 'agent', text: replyText },
    ]);

    if (type === 'slides') {
      const { share } = await browser('/api/hub/share', {
        project: fx.alpha,
        id: 'feedback-demo',
        type,
        action: 'publish',
      });
      const publicRoute = new URL(share.url).pathname;
      const published = await request(`${publicRoute}/data`, {});
      expect(published.deck.slides).toEqual([
        { id: details.id, body: 'Revised details', title: details.title },
        { id: opening.id, body: opening.body, title: opening.title },
      ]);
      expect(JSON.stringify(published)).not.toContain(humanText);
      expect(JSON.stringify(published)).not.toContain(replyText);
    }
  },
);

test('explicit same-device rebind preserves the task and fences the previous session and claim', async () => {
  const f = await ready();
  const first = (
    await f.call(`tasks/${f.task.id}/claim`, {
      connectionId: f.connection.id,
      generation: 1,
      claimant: 'fixture-session',
      requestId: 'first',
    })
  ).body.task;
  const binding = {
    generation: 1,
    session: 'replacement-session',
    displayName: 'Replacement',
    requestId: 'rebind',
  };
  const rebound = await f.call(`connections/${f.connection.id}/rebind`, binding);
  expect(rebound.status).toBe(200);
  expect(rebound.body.connection.generation).toBe(2);
  expect(
    (await f.call(`connections/${f.connection.id}/rebind`, binding)).body.connection.generation,
  ).toBe(2);
  expect((await f.call(`tasks/${f.task.id}/renew`, first)).body.code).toBe('stale_claim');
  expect(
    (
      await f.call(`tasks/${f.task.id}/recover`, {
        connectionId: f.connection.id,
        generation: 2,
        claimant: 'fixture-session',
        requestId: 'old-session',
      })
    ).body.code,
  ).toBe('session_mismatch');
  const retry = (await f.browser(`tasks/${f.task.id}/retry`, {})).body.task;
  const recovered = await f.call(`tasks/${f.task.id}/recover`, {
    connectionId: f.connection.id,
    generation: 2,
    claimant: 'replacement-session',
    requestId: 'recovered',
    recoveryRequestSeq: retry.recoveryRequestSeq,
  });
  expect(recovered.status).toBe(200);
  expect(recovered.body.task.attempt).toBe(2);
});

test('browser GET works without Origin while cross-origin reads and writes without Origin are rejected', async () => {
  const f = await ready();
  const route = `/api/document/plan/feedback/input?key=${MASTER}`;
  const read = await f.fx.request(route, { headers: { 'Sec-Fetch-Site': 'same-origin' } });
  expect(read.status).toBe(200);
  const cross = await f.fx.request(route, {
    headers: { 'Origin': 'https://foreign.invalid', 'Sec-Fetch-Site': 'cross-site' },
  });
  expect(cross.status).toBe(404);
  const post = await f.fx.request(`/api/document/plan/feedback/submit?key=${MASTER}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      connectionId: f.connection.id,
      submissionKey: 'no-origin',
      selection: f.input.selection,
    }),
  });
  expect(post.status).toBe(404);
});

test('pause keeps current result writable, blocks new claims, and resume preserves generation', async () => {
  const f = await ready();
  const request = {
    connectionId: f.connection.id,
    generation: 1,
    claimant: 'fixture-session',
    requestId: 'pause-claim',
  };
  const claimed = (await f.call(`tasks/${f.task.id}/claim`, request)).body.task;
  const second = (
    await f.browser('submit', {
      connectionId: f.connection.id,
      submissionKey: 'second',
      selection: f.input.selection,
    })
  ).body.task;
  expect(
    (await f.browser(`connections/${f.connection.id}/pause`, {})).body.connection.generation,
  ).toBe(1);
  expect(
    (await f.call(`tasks/${second.id}/claim`, { ...request, requestId: 'blocked' })).body.code,
  ).toBe('connection_unavailable');
  const replay = await f.call(`tasks/${f.task.id}/claim`, request);
  expect(replay.body.task.attempt).toBe(claimed.attempt);
  expect(replay.body.task.leaseUntil).toBe(claimed.leaseUntil);
  expect(
    (await f.call(`tasks/${f.task.id}/claim`, { ...request, token: 'f'.repeat(64) })).body.code,
  ).toBe('idempotency_conflict');
  const result = await f.call(`tasks/${f.task.id}/result`, {
    ...claimed,
    operationId: 'paused-result',
    upload: {
      baseRevision: claimed.inputRevision,
      files: { 'doc.xml': encode('<doc><p blockId="intro">done while paused</p></doc>') },
    },
    replies: [{ threadId: f.input.selection[0].threadId, text: 'Done' }],
  });
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  expect(result.body.task.state).toBe('awaiting_review');
  expect(
    (await f.browser(`connections/${f.connection.id}/resume`, {})).body.connection.generation,
  ).toBe(1);
}, 10000);

test.each(['cancel', 'rebind'])(
  '%s rejects the old result without changing source',
  async (action) => {
    const f = await ready();
    const claimed = (
      await f.call(`tasks/${f.task.id}/claim`, {
        connectionId: f.connection.id,
        generation: 1,
        claimant: 'fixture-session',
        requestId: 'claim',
      })
    ).body.task;
    if (action === 'cancel')
      expect((await f.browser(`tasks/${f.task.id}/cancel`, {})).status).toBe(200);
    else
      expect(
        (
          await f.call(`connections/${f.connection.id}/rebind`, {
            generation: 1,
            session: 'replacement',
            displayName: 'Replacement',
            requestId: 'rebind',
          })
        ).status,
      ).toBe(200);
    const result = await f.call(`tasks/${f.task.id}/result`, {
      ...claimed,
      operationId: 'stale',
      upload: {
        baseRevision: claimed.inputRevision,
        files: { 'doc.xml': encode('<doc><p blockId="intro">stale</p></doc>') },
      },
      replies: [{ threadId: f.input.selection[0].threadId, text: 'Stale' }],
    });
    expect(result.body.code).toBe('stale_claim');
    expect((await f.browser('input')).body.revision).toBe(claimed.inputRevision);
  },
);

test('explicit rebind can transfer to another project-authorized device and fences the former device', async () => {
  const f = await ready();
  const original = (
    await f.call(`tasks/${f.task.id}/claim`, {
      connectionId: f.connection.id,
      generation: 1,
      claimant: 'fixture-session',
      requestId: 'original',
    })
  ).body.task;
  const replacement = await f.fx.login();
  const rebound = await f.call(
    `connections/${f.connection.id}/rebind`,
    {
      generation: 1,
      session: 'new-device-session',
      displayName: 'New device',
      requestId: 'transfer',
    },
    replacement.headers,
  );
  expect(rebound.status).toBe(200);
  expect((await f.call(`tasks/${f.task.id}/renew`, original)).status).toBe(404);
  const retry = (await f.browser(`tasks/${f.task.id}/retry`, {})).body.task;
  expect(
    (
      await f.call(
        `tasks/${f.task.id}/recover`,
        {
          connectionId: f.connection.id,
          generation: 2,
          claimant: 'new-device-session',
          requestId: 'new-device-recover',
          recoveryRequestSeq: retry.recoveryRequestSeq,
        },
        replacement.headers,
      )
    ).status,
  ).toBe(200);
});

test('public generated and legacy locators resolve feedback to the real artifact with ordinary GET authentication', async () => {
  const f = await ready();
  const paths = [new URL(f.snapshot.url).pathname, '/document/Ab_Cd-EfGhIjKlMnOpQrs'];
  for (const [index, page] of paths.entries()) {
    if (index) {
      fs.writeFileSync(
        path.join(f.fx.alpha, '.artdekt/artifacts/document/plan/.artifact-id'),
        page.split('/').at(-1)!,
      );
      await f.fx.restart();
    }
    const response = await f.fx.request(`/api${page}/feedback/input?key=${MASTER}`, {
      headers: { 'Sec-Fetch-Site': 'same-origin' },
    });
    expect(response.status).toBe(200);
    expect((await response.json()).artifact).toBe('document/plan');
    const denied = await f.fx.request(`/api${page}/feedback/input`, {
      headers: { 'Sec-Fetch-Site': 'same-origin' },
    });
    expect(denied.status).toBe(404);
  }
});

test('pending exposes cross-device occupancy without disclosing the blocking task', async () => {
  const f = await ready();
  const first = (
    await f.call(`tasks/${f.task.id}/claim`, {
      connectionId: f.connection.id,
      generation: 1,
      claimant: 'fixture-session',
      requestId: 'first',
    })
  ).body.task;
  await f.call(`tasks/${f.task.id}/fail`, { ...first, errorCode: 'host_failed' });
  await f.browser(`connections/${f.connection.id}/pause`, {});
  const secondDevice = await f.fx.login();
  const connection = (
    await f.call(
      'connections',
      {
        host: 'lody',
        session: 'second-session',
        displayName: 'Second',
        artifacts: ['document/plan'],
        requestId: 'second-connect',
      },
      secondDevice.headers,
    )
  ).body.connection;
  const second = (
    await f.browser('submit', {
      connectionId: connection.id,
      submissionKey: 'second',
      selection: f.input.selection,
    })
  ).body.task;
  const pending = await f.call('tasks', undefined, secondDevice.headers);
  expect(pending.body.tasks).toHaveLength(1);
  expect(pending.body.tasks[0]).toMatchObject({
    id: second.id,
    claimable: false,
    recoverable: false,
    blockedReason: 'artifact_busy',
  });
  expect(JSON.stringify(pending.body)).not.toContain(f.task.id);
  expect(JSON.stringify(pending.body)).not.toContain(f.connection.id);
  expect(
    (
      await f.call(
        `tasks/${second.id}/claim`,
        {
          connectionId: connection.id,
          generation: 1,
          claimant: 'second-session',
          requestId: 'second-claim',
        },
        secondDevice.headers,
      )
    ).body.code,
  ).toBe('artifact_busy');
  await f.browser(`tasks/${f.task.id}/cancel`, {});
  expect((await f.call('tasks', undefined, secondDevice.headers)).body.tasks[0].claimable).toBe(
    true,
  );
  await f.browser(`connections/${connection.id}/pause`, {});
  expect((await f.call('tasks', undefined, secondDevice.headers)).body.tasks[0]).toMatchObject({
    claimable: false,
    blockedReason: 'connection_unavailable',
  });
});

test('one explicit retry authorizes one recovery, persists consumption, and failure cannot recover again automatically', async () => {
  const f = await ready();
  const base = { connectionId: f.connection.id, generation: 1, claimant: 'fixture-session' };
  const first = (await f.call(`tasks/${f.task.id}/claim`, { ...base, requestId: 'first' })).body
    .task;
  await f.call(`tasks/${f.task.id}/fail`, { ...first, errorCode: 'host_failed' });
  expect((await f.call(`tasks/${f.task.id}`)).body.task).toMatchObject({
    recoverable: false,
    recoveryRequestSeq: 0,
    recoveryConsumedSeq: 0,
    blockedReason: 'recovery_not_requested',
  });
  expect(
    (
      await f.call(`tasks/${f.task.id}/recover`, {
        ...base,
        requestId: 'unsolicited',
        recoveryRequestSeq: 0,
      })
    ).body.code,
  ).toBe('recovery_not_requested');
  const requested = (await f.browser(`tasks/${f.task.id}/retry`, {})).body.task;
  expect(requested).toMatchObject({
    recoveryRequestSeq: 1,
    recoveryConsumedSeq: 0,
    recoverable: true,
  });
  expect((await f.browser(`tasks/${f.task.id}/retry`, {})).body.task.recoveryRequestSeq).toBe(1);
  await f.fx.restart();
  const input = { ...base, requestId: 'recover-once', recoveryRequestSeq: 1 };
  const recovered = (await f.call(`tasks/${f.task.id}/recover`, input)).body.task;
  expect(recovered).toMatchObject({ attempt: 2, recoveryConsumedSeq: 1, recoverable: false });
  const replay = (await f.call(`tasks/${f.task.id}/recover`, input)).body.task;
  expect(replay.attempt).toBe(2);
  expect(replay.leaseUntil).toBe(recovered.leaseUntil);
  await f.call(`tasks/${f.task.id}/fail`, { ...recovered, errorCode: 'failed_again' });
  await f.fx.restart();
  expect((await f.call(`tasks/${f.task.id}`)).body.task).toMatchObject({
    recoveryRequestSeq: 1,
    recoveryConsumedSeq: 1,
    recoverable: false,
  });
  expect(
    (
      await f.call(`tasks/${f.task.id}/recover`, {
        ...base,
        requestId: 'loop',
        recoveryRequestSeq: 1,
      })
    ).body.code,
  ).toBe('recovery_not_requested');
  expect((await f.call(`tasks/${f.task.id}/recover`, input)).body.task.attempt).toBe(2);
  expect((await f.browser(`tasks/${f.task.id}/retry`, {})).body.task.recoveryRequestSeq).toBe(2);
  expect(
    (
      await f.call(`tasks/${f.task.id}/recover`, {
        ...base,
        requestId: 'stale',
        recoveryRequestSeq: 1,
      })
    ).body.code,
  ).toBe('stale_recovery_request');
  expect(
    (
      await f.call(`tasks/${f.task.id}/recover`, {
        ...base,
        requestId: 'fresh',
        recoveryRequestSeq: 2,
      })
    ).body.task.attempt,
  ).toBe(3);
});

async function roundFixture() {
  const fx = await fixture();
  const login = await fx.login();
  const project = fx.id(fx.alpha);
  const canvas = {
    version: 1,
    pages: [{ id: 'main', name: 'Main' }],
    boards: {
      a: { page: 'main', file: 'pages/main/a.html', x: 0, y: 100, w: 640, h: 400 },
      b: { page: 'main', file: 'pages/main/b.html', x: 700, y: 100, w: 640, h: 400 },
    },
    notes: {
      alternatives: { page: 'main', kind: 'title', x: 0, y: -400, text: 'First alternatives' },
    },
    groups: { options: { boards: ['a', 'b'], choose: true, recommend: 'b', title: 'Direction' } },
  };
  const files = {
    'canvas.json': encode(JSON.stringify(canvas)),
    'pages/main/a.html': encode('<html><body>A</body></html>'),
    'pages/main/b.html': encode('<html><body>B</body></html>'),
  };
  const remote = `/api/remote/projects/${project}`;
  const request = async (route: string, body?: unknown, browser = false, method = 'POST') => {
    const response = await fx.request(route + (browser ? `?key=${MASTER}` : ''), {
      method: body === undefined ? 'GET' : method,
      headers: {
        ...(browser ? { Origin: fx.origin } : login.headers),
        'Content-Type': 'application/json',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() };
  };
  expect(
    (
      await request(
        `${remote}/artifacts/artboard/demo`,
        { baseRevision: null, files },
        false,
        'PUT',
      )
    ).status,
  ).toBe(200);
  const connection = (
    await request(`${remote}/feedback/connections`, {
      host: 'lody',
      session: 'round-session',
      displayName: 'Round',
      artifacts: ['artboard/demo'],
      requestId: 'connect',
    })
  ).body.connection;
  const input = async () => {
    const result = await request('/api/artboard/demo/feedback/input', undefined, true);
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    return result.body;
  };
  const submit = (body: unknown) => request('/api/artboard/demo/feedback/submit', body, true);
  const comment = (body: unknown) => request('/api/artboard/demo/comments', body, true);
  return {
    fx,
    remote,
    files,
    connection,
    request,
    input,
    submit,
    comment,
    commentsFile: path.join(fx.alpha, '.artdekt/artifacts/artboard/demo/comments.json'),
  };
}

test('round snapshot captures choices, recommendations and related ordinary comments without a legacy submit marker', async () => {
  const f = await roundFixture();
  const recommended = await f.input();
  expect(recommended.rounds[0].groups[0]).toMatchObject({
    choice: 'b',
    byRecommendation: true,
    recommend: 'b',
  });
  expect(
    (
      await f.comment({
        op: 'create',
        anchor: { page: 'main', x: 0, y: 0, group: 'options', choice: 'a' },
        text: 'a',
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await f.comment({
        op: 'create',
        anchor: { page: 'main', x: 20, y: 20, board: 'a' },
        text: 'Adjust selected spacing',
      })
    ).status,
  ).toBe(200);
  const input = await f.input();
  const round = input.rounds[0];
  expect(round.groups[0]).toMatchObject({ choice: 'a', byRecommendation: false, by: 'human' });
  expect(round.threadCount).toBe(1);
  expect(round.title).toBe('First alternatives');
  const before = fs.readFileSync(f.commentsFile, 'utf8');
  const submitted = await f.submit({
    connectionId: f.connection.id,
    submissionKey: 'round-first',
    round: { id: round.id, version: round.version },
  });
  expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
  expect(submitted.body.task.roundId).toBe(round.id);
  expect(submitted.body.task.roundContext.title).toBe('First alternatives');
  expect(submitted.body.task.threads).toHaveLength(1);
  expect(submitted.body.task.roundContext.choiceRecords).toHaveLength(1);
  expect(submitted.body.task.roundContext.canvas.groups.options.recommend).toBe('b');
  expect(submitted.body.task.roundContext.groups[0].threadIds).toEqual([
    submitted.body.task.threads[0].id,
  ]);
  expect(fs.readFileSync(f.commentsFile, 'utf8')).toBe(before);
  expect((await f.input()).rounds[0].state).toBe('submitted');
  const list = await f.request(`${f.remote}/feedback/tasks`);
  expect(list.body.tasks[0].roundId).toBe(round.id);
  expect(list.body.tasks[0]).not.toHaveProperty('roundContext');
});

test('zero-comment recommendation round accepts an empty reply list and leaves comments absent', async () => {
  const f = await roundFixture();
  const input = await f.input();
  const round = input.rounds[0];
  const submitted = await f.submit({
    connectionId: f.connection.id,
    submissionKey: 'zero',
    round: { id: round.id, version: round.version },
  });
  expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
  const task = submitted.body.task;
  expect(task.threads).toEqual([]);
  expect(task.roundContext.groups[0].byRecommendation).toBe(true);
  expect(fs.existsSync(f.commentsFile)).toBe(false);
  const claimed = await f.request(`${f.remote}/feedback/tasks/${task.id}/claim`, {
    connectionId: f.connection.id,
    generation: 1,
    claimant: 'round-session',
    requestId: 'claim',
    token: 'a'.repeat(64),
  });
  expect(claimed.status).toBe(200);
  const result = await f.request(`${f.remote}/feedback/tasks/${task.id}/result`, {
    ...claimed.body.task,
    token: 'a'.repeat(64),
    operationId: 'result',
    upload: {
      baseRevision: claimed.body.task.inputRevision,
      files: {
        ...f.files,
        'pages/main/b.html': encode('<html><body>Updated recommended B</body></html>'),
      },
    },
    replies: [],
  });
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  expect(result.body.task.state).toBe('awaiting_review');
  expect(fs.existsSync(f.commentsFile)).toBe(false);
});

test('round submission replays after changed input, rejects a second key, and permits a fresh submission after cancel', async () => {
  const f = await roundFixture();
  const input = await f.input();
  const round = input.rounds[0];
  const body = {
    connectionId: f.connection.id,
    submissionKey: 'stable',
    round: { id: round.id, version: round.version },
  };
  const first = await f.submit(body);
  expect(first.status).toBe(200);
  await f.comment({
    op: 'create',
    anchor: { page: 'main', x: 0, y: 0, group: 'options', choice: 'a' },
    text: 'a',
  });
  await f.fx.restart();
  expect((await f.submit(body)).body.task.id).toBe(first.body.task.id);
  expect((await f.submit({ ...body, submissionKey: 'duplicate' })).body.code).toBe(
    'round_already_submitted',
  );
  expect((await f.submit({ ...body, selection: [] })).body.code).toBe('invalid_submission');
  expect(
    (await f.request(`/api/artboard/demo/feedback/tasks/${first.body.task.id}/cancel`, {}, true))
      .status,
  ).toBe(200);
  expect((await f.submit({ ...body, submissionKey: 'stale-after-cancel' })).body.code).toBe(
    'feedback_changed',
  );
  const current = (await f.input()).rounds[0];
  expect(current.state).toBe('open');
  const next = await f.submit({
    ...body,
    submissionKey: 'new-after-cancel',
    round: { id: current.id, version: current.version },
  });
  expect(next.status).toBe(200);
  expect(next.body.task.id).not.toBe(first.body.task.id);
});

test('a replacement artboard can submit the same round while the original task is running', async () => {
  const f = await roundFixture();
  const [{ id, version }] = (await f.input()).rounds;
  const submission = {
    connectionId: f.connection.id,
    submissionKey: 'original-round',
    round: { id, version },
  };
  const first = await f.submit(submission);
  expect(first.status, JSON.stringify(first.body)).toBe(200);
  const claim = await f.request(`${f.remote}/feedback/tasks/${first.body.task.id}/claim`, {
    connectionId: f.connection.id,
    generation: f.connection.generation,
    claimant: 'round-session',
    requestId: 'claim',
    token: 'a'.repeat(64),
  });
  expect(claim.status, JSON.stringify(claim.body)).toBe(200);

  const identityFile = path.join(path.dirname(f.commentsFile), '.artifact-id');
  const replacementId = 'ReplacementIdentity01';
  fs.writeFileSync(identityFile, `${replacementId}\n`);
  await f.fx.restart();
  const replacementRoute = `/api/artboard/${replacementId}/feedback`;
  const input = await f.request(`${replacementRoute}/input`, undefined, true);
  expect(input.status, JSON.stringify(input.body)).toBe(200);
  expect(input.body.rounds).toMatchObject([{ id, version, state: 'open' }]);
  const second = await f.request(
    `${replacementRoute}/submit`,
    { ...submission, submissionKey: 'replacement-round' },
    true,
  );
  expect(second.status, JSON.stringify(second.body)).toBe(200);
  expect(second.body.task.id).not.toBe(first.body.task.id);
  expect(second.body.task).toMatchObject({ roundId: id, state: 'queued', claimable: true });
});

test('round version includes new related comments and canvas recommendations; paused rounds queue without fallback', async () => {
  const f = await roundFixture();
  const round = (await f.input()).rounds[0];
  await f.comment({
    op: 'create',
    anchor: { page: 'main', x: 10, y: 10, board: 'a' },
    text: 'New concern',
  });
  expect(
    (
      await f.submit({
        connectionId: f.connection.id,
        submissionKey: 'old',
        round: { id: round.id, version: round.version },
      })
    ).body.code,
  ).toBe('feedback_changed');
  const afterComment = (await f.input()).rounds[0];
  const source = path.join(f.fx.alpha, '.artdekt/artifacts/artboard/demo/canvas.json');
  const canvas = JSON.parse(fs.readFileSync(source, 'utf8'));
  canvas.groups.options.recommend = 'a';
  fs.writeFileSync(source, JSON.stringify(canvas));
  expect(
    (
      await f.submit({
        connectionId: f.connection.id,
        submissionKey: 'old-canvas',
        round: { id: afterComment.id, version: afterComment.version },
      })
    ).body.code,
  ).toBe('feedback_changed');
  await f.request(`/api/artboard/demo/feedback/connections/${f.connection.id}/pause`, {}, true);
  const current = (await f.input()).rounds[0];
  const before = fs.readFileSync(f.commentsFile, 'utf8');
  const queued = await f.submit({
    connectionId: f.connection.id,
    submissionKey: 'paused',
    round: { id: current.id, version: current.version },
  });
  expect(queued.status).toBe(200);
  expect(queued.body.task.claimable).toBe(false);
  expect(fs.readFileSync(f.commentsFile, 'utf8')).toBe(before);
  expect((await f.request('/api/remote/auth/session', {}, false, 'DELETE')).status).toBe(200);
  expect(
    (
      await f.submit({
        connectionId: f.connection.id,
        submissionKey: 'revoked',
        round: { id: current.id, version: current.version },
      })
    ).body.code,
  ).toBe('connection_unauthorized');
  expect(fs.readFileSync(f.commentsFile, 'utf8')).toBe(before);
});

test('a round committed before a dropped HTTP response replays the original intent after inputs change', async () => {
  const f = await roundFixture();
  const round = (await f.input()).rounds[0];
  const body = {
    connectionId: f.connection.id,
    submissionKey: 'lost-response',
    round: { id: round.id, version: round.version },
  };
  const end = http.ServerResponse.prototype.end;
  let dropped = false;
  const disconnect = vi.spyOn(http.ServerResponse.prototype, 'end').mockImplementation(function (
    this: http.ServerResponse,
    ...args: Parameters<typeof end>
  ) {
    if (!dropped && typeof args[0] === 'string') {
      let response;
      try {
        response = JSON.parse(args[0]);
      } catch {
        /* Not JSON. */
      }
      if (response?.task?.roundId === round.id) {
        dropped = true;
        this.destroy();
        return this;
      }
    }
    return end.apply(this, args);
  });
  await expect(f.submit(body)).rejects.toThrow();
  disconnect.mockRestore();
  expect(dropped).toBe(true);
  const before = (await f.request(`${f.remote}/feedback/tasks`)).body.tasks;
  expect(before).toHaveLength(1);
  await f.comment({
    op: 'create',
    anchor: { page: 'main', x: 0, y: 0, group: 'options', choice: 'a' },
    text: 'a',
  });
  const retry = await f.submit(body);
  expect(retry.status).toBe(200);
  expect(retry.body.task.id).toBe(before[0].id);
  expect((await f.request(`${f.remote}/feedback/tasks`)).body.tasks).toHaveLength(1);
  expect(retry.body.task.roundContext.groups[0].choice).toBe('b');
});

test('records explicit browser decisions for the visible revision and gives the scoped Agent a read-only implementation check', async () => {
  const question =
    '<ask key="implementation" prompt="Implement this revision?" options=\'[{"id":"ship","label":"Approve"},{"id":"revise","label":"Request changes"}]\' approve="ship"/>';
  const f = await ready(`<doc><p blockId="intro">draft</p>${question}</doc>`);
  const documentId = 'Z'.repeat(21);
  const directory = path.join(f.fx.alpha, '.artdekt/artifacts/document/plan');
  fs.writeFileSync(path.join(directory, '.artifact-id'), documentId);
  const route = `approvals/${documentId}`;
  const getItem = async () => (await f.browser('questions')).body.items[0];
  await vi.waitFor(async () => {
    expect((await f.call(route)).status).toBe(200);
    expect((await getItem()).approval?.currentRevision).toMatch(/^sha256:/);
  });
  const versionOfView = async () => {
    const response = await f.fx.request(`/api/document/plan/state?key=${MASTER}`);
    expect(response.status).toBe(200);
    const { snapshot, approvalAssetsRevision } = await response.json();
    const loro = new LoroDoc();
    try {
      loro.import(Buffer.from(snapshot, 'base64'));
      return {
        viewVersion: approvalViewKey(loro.frontiers()),
        assetsRevision: approvalAssetsRevision,
      };
    } finally {
      loro.free();
    }
  };
  const item = await getItem();
  const request = {
    action: 'decide',
    id: item.id,
    version: item.version,
    answer: 'ship',
    revision: item.approval.currentRevision,
    ...(await versionOfView()),
    by: { id: 'forged' },
  };
  expect((await f.call(route, request)).status).toBe(405);
  expect(
    (
      await f.fx.request('/api/document/plan/feedback/questions', {
        method: 'POST',
        headers: { ...f.login.headers, 'Origin': f.fx.origin, 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
      })
    ).status,
  ).toBe(404);
  expect(
    (
      await f.fx.request(`/api/remote/projects/${f.fx.id(f.fx.beta)}/feedback/${route}`, {
        headers: f.login.headers,
      })
    ).status,
  ).toBe(404);
  expect((await f.browser('questions', { ...request, action: 'draft' })).status).toBe(400);
  expect((await f.browser('questions', { ...request, answer: '' })).status).toBe(400);
  expect((await f.browser('questions', { ...request, viewVersion: '[]' })).status).toBe(409);
  const first = await f.browser('questions', request);
  expect(first.status, JSON.stringify(first.body)).toBe(200);
  expect(first.body.item.approval).toMatchObject({
    state: 'approved',
    decision: { documentId, revision: request.revision, choice: 'ship', by: { id: 'owner' } },
  });
  expect((await f.browser('questions', request)).status).toBe(200);
  expect((await f.call(route)).body.decisions).toHaveLength(1);

  const local = path.join(f.fx.home, 'approval-cli-project');
  const client = path.join(f.fx.home, 'approval-client');
  fs.mkdirSync(local);
  fs.mkdirSync(client);
  fs.writeFileSync(
    path.join(client, 'connections.json'),
    JSON.stringify({
      servers: {
        [f.fx.origin]: {
          token: f.login.token,
          deviceId: 'fixture',
          deviceName: 'Fixture',
          expiresAt: Date.now() + 60_000,
        },
      },
      bindings: { [local]: { origin: f.fx.origin, projectId: f.project, revisions: {} } },
    }),
    { mode: 0o600 },
  );
  const cli = () =>
    promisify(execFile)(
      process.execPath,
      [
        path.resolve('dist/cli.cjs'),
        'approval',
        '--artifact',
        `document/${documentId}`,
        '--require',
        'implementation',
        '--project-dir',
        local,
        '--json',
      ],
      { env: { ...process.env, ARTDEKT_CLIENT_HOME: client } },
    );
  expect(JSON.parse((await cli()).stdout)).toMatchObject({ currentRevision: request.revision });

  const duplicate = path.join(path.dirname(directory), 'copy');
  fs.cpSync(directory, duplicate, { recursive: true });
  expect((await f.call(route)).status).toBe(404);
  expect((await f.browser('approvals')).status).toBe(404);
  expect(await getItem()).not.toHaveProperty('approval');
  expect((await f.browser('questions', request)).body.code).toBe('approval_view_changed');
  await expect(cli()).rejects.toMatchObject({ code: 1 });
  fs.rmSync(duplicate, { recursive: true, force: true });
  expect((await f.call(route)).body.decisions).toHaveLength(1);

  fs.mkdirSync(path.join(directory, 'assets'));
  fs.writeFileSync(path.join(directory, 'assets', 'annotation.txt'), 'new revision evidence');
  const latestView = await versionOfView();
  expect(latestView.viewVersion).toBe(request.viewVersion);
  expect(latestView.assetsRevision).not.toBe(request.assetsRevision);
  expect((await f.browser('questions', request)).body.code).toBe('approval_view_changed');
  await expect(cli()).rejects.toMatchObject({
    code: 1,
    stdout: expect.stringContaining('needs_review'),
  });
  const updated = await getItem();
  expect(updated.approval).toMatchObject({
    state: 'needs_review',
    decision: { revision: request.revision },
  });
  expect(updated.approval.currentRevision).not.toBe(request.revision);
  expect(
    (
      await f.browser('questions', {
        ...request,
        revision: updated.approval.currentRevision,
      })
    ).body.code,
  ).toBe('approval_view_changed');
  const revised = await f.browser('questions', {
    ...request,
    revision: updated.approval.currentRevision,
    answer: 'revise',
    ...latestView,
  });
  expect(revised.status, JSON.stringify(revised.body)).toBe(200);
  expect(revised.body.item.approval.state).toBe('changes_requested');
  await f.fx.restart();
  await vi.waitFor(async () => {
    const final = await f.call(route);
    expect(final.body.items[0].state).toBe('changes_requested');
    expect(final.body.decisions.map(({ choice }: { choice: string }) => choice)).toEqual([
      'ship',
      'revise',
    ]);
  });
});

test('a page of answers is submitted as one, marked for watchers, and withdrawn back to drafts', async () => {
  const f = await fixture(
    '<doc><ask key="cadence" prompt="How often?" options=\'[{"id":"weekly","label":"Weekly"},{"id":"monthly","label":"Monthly"}]\'/>' +
      '<ask key="notes" prompt="What else?"/></doc>',
  );
  const browser = async (body?: unknown) => {
    const response = await f.request('/api/document/plan/feedback/questions', {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'Origin': f.origin, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() };
  };
  const marker = path.join(f.alpha, '.artdekt/artifacts/.state/document/plan/review/asks.json');
  const initial = (await browser()).body;
  expect(initial.asks).toEqual({ draft: 0, submitted: 0, settled: 0, withdrawable: false });
  expect((await browser({ action: 'submit-page', versions: {} })).body.code).toBe(
    'asks_nothing_to_submit',
  );
  const [cadence, notes] = initial.items;
  const saved = await browser({
    action: 'draft',
    id: 'cadence',
    version: cadence.version,
    answer: 'monthly',
  });
  expect(saved.body.item).toMatchObject({ answer: 'monthly', by: { kind: 'human' }, draft: true });
  await browser({ action: 'draft', id: 'notes', version: notes.version, answer: 'Staging first' });
  const drafts = (await browser()).body;
  expect(drafts.asks).toMatchObject({ draft: 2 });
  const versions = Object.fromEntries(
    drafts.items.map((item: { id: string; version: string }) => [item.id, item.version]),
  );
  expect(
    (await browser({ action: 'submit-page', versions: { ...versions, notes: 'stale' } })).body.code,
  ).toBe('feedback_changed');
  const submitted = await browser({ action: 'submit-page', versions });
  expect(submitted.status, JSON.stringify(submitted.body)).toBe(200);
  expect(submitted.body.asks).toEqual({ draft: 0, submitted: 2, settled: 0, withdrawable: true });
  expect(submitted.body.items[0]).toMatchObject({
    answer: 'monthly',
    submission: { state: 'submitted' },
  });
  expect(submitted.body.items[0]).not.toHaveProperty('draft');
  const mark = JSON.parse(fs.readFileSync(marker, 'utf8'));
  expect(mark).toMatchObject({
    latest: submitted.body.items[0].submission.id,
    count: 2,
    state: 'submitted',
  });
  expect(
    (
      await browser({
        action: 'draft',
        id: 'notes',
        version: submitted.body.items[1].version,
        answer: 'Changed',
      })
    ).body.code,
  ).toBe('ask_already_submitted');
  await f.restart();
  const withdrawn = await browser({ action: 'withdraw-page' });
  expect(withdrawn.body.asks).toEqual({ draft: 2, submitted: 0, settled: 0, withdrawable: false });
  expect(withdrawn.body.items[1]).toMatchObject({ answer: 'Staging first', draft: true });
  expect(JSON.parse(fs.readFileSync(marker, 'utf8'))).toMatchObject({ state: 'withdrawn' });
  expect((await browser({ action: 'withdraw-page' })).body.code).toBe('asks_not_withdrawable');
});
