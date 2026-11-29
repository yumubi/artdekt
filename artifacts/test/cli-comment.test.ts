import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { TREE_NAME } from '@haklex/rich-collab-loro';
import { LoroDoc } from 'loro-crdt';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { commentText } from '../src/cli/comment';
import { AGENT_MARKERS } from '../src/server/agent';
import { listen } from '../src/server/http';
import { writeArtboard, writeDocument } from './helpers';

// These tests start real CLI processes, and most start a Hub: one cold start is about 1.4 s and
// each CLI call 80 ms alone, and a full parallel run nearly doubles that. The 5 s default left
// under a second of headroom and timed out once under load; 20 s still catches a hang.
vi.setConfig({ testTimeout: 20_000 });

const cli = path.resolve(__dirname, '../../skills/artifacts/app/cli.cjs');
let projects: string[] = [];

afterEach(() => {
  for (const project of projects)
    spawnSync(process.execPath, [cli, 'stop', '--project-dir', project], {
      encoding: 'utf8',
      timeout: 15000,
    });
  projects = [];
});

function env(agent: Record<string, string>) {
  const clean: NodeJS.ProcessEnv = { ...process.env, ARTIFACTS_OPEN: '0' };
  for (const key of AGENT_MARKERS) delete clean[key];
  return { ...clean, ...agent };
}

function run(
  args: string[],
  {
    stdin,
    agent = { CODEX_THREAD_ID: 't1' },
    json = true,
  }: { stdin?: string; agent?: Record<string, string>; json?: boolean } = {},
) {
  return new Promise<{ code: number | null; stdout: string; out: Record<string, any> }>(
    (resolve) => {
      const child = spawn(process.execPath, [cli, ...args, ...(json ? ['--json'] : [])], {
        env: env(agent),
      });
      let stdout = '';
      child.stdout.on('data', (chunk) => (stdout += chunk));
      child.on('close', (code) => {
        const last = stdout.trim().split('\n').pop() ?? '';
        let out: Record<string, any> = {};
        try {
          out = JSON.parse(last);
        } catch {}
        resolve({ code, stdout, out });
      });
      child.stdin.end(stdin ?? '');
    },
  );
}

async function project({ running = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'comment-project-'));
  projects.push(dir);
  writeDocument(path.join(dir, '.artdekt', 'artifacts'), 'relay', {
    'doc.xml': '<doc><p id="b1">按事件粒度推送</p></doc>',
  });
  if (running)
    expect((await run(['start', '--project-dir', dir, '--background'])).out.type).toBe(
      'server-started',
    );
  return dir;
}

const comments = (dir: string) =>
  JSON.parse(
    fs.readFileSync(
      path.join(dir, '.artdekt', 'artifacts', 'document', 'relay', 'comments.json'),
      'utf8',
    ),
  );
async function humanReply(dir: string, threadId: string, text: string) {
  const url = new URL(
    JSON.parse(
      fs.readFileSync(path.join(dir, '.artdekt', 'artifacts', '.state', 'server-info'), 'utf8'),
    ).url,
  );
  const key = url.searchParams.get('key');
  const res = await fetch(`${url.origin}/api/document/relay/comments?key=${key}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Origin': url.origin },
    body: JSON.stringify({ op: 'reply', threadId, text }),
  });
  expect(res.status).toBe(200);
}

const doc = (dir: string) => ['--project-dir', dir, '--artifact', 'document/relay'];

// Delivers every unread thread for the session (or the caller's own) and, unless told not to, acknowledges it.
async function deliver(
  args: string[],
  { ack = true, agent }: { ack?: boolean; agent?: Record<string, string> } = {},
) {
  const delivered = await run(
    ['comment', 'list', ...args, '--sections', 'all', '--detail'],
    agent ? { agent } : {},
  );
  if (ack && delivered.out.receipt)
    await run(
      ['comment', 'ack', ...args, '--receipt', delivered.out.receipt],
      agent ? { agent } : {},
    );
  return delivered;
}

describe('artdekt comment', () => {
  test('add reads the message from stdin and names it after the calling agent', async () => {
    const dir = await project();
    const { code, out } = await run(
      ['comment', 'add', ...doc(dir), '--block', 'b1', '--quote', '事件'],
      { stdin: '第一行\n"第二行"\n' },
    );
    expect(code).toBe(0);
    expect(out).toMatchObject({
      type: 'comment-added',
      artifact: 'document/relay',
      threadId: expect.any(String),
      messageId: expect.any(String),
    });
    expect(comments(dir).threads[0]).toMatchObject({
      anchor: { blockId: 'b1', quote: '事件' },
      messages: [{ author: 'agent', name: 'Codex', text: '第一行\n"第二行"' }],
    });
  });

  test('reply, list and resolve work on threads by id', async () => {
    const dir = await project();
    const threadId = (await run(['comment', 'add', ...doc(dir), '--block', 'b1', '--text', 'q?']))
      .out.threadId;
    expect(
      (
        await run(['comment', 'reply', ...doc(dir), `--thread=${threadId}`, '--text', 'more'], {
          agent: { CLAUDECODE: '1' },
        })
      ).out,
    ).toMatchObject({ type: 'comment-replied', threadId });
    expect(comments(dir).threads[0].messages[1]).toMatchObject({
      author: 'agent',
      name: 'Claude Code',
      text: 'more',
    });
    expect((await run(['comment', 'list', ...doc(dir)])).out).toMatchObject({
      type: 'comment-summary',
      artifact: 'document/relay',
      summary: { unread: 0 },
    });
    const all = (await run(['comment', 'list', ...doc(dir), '--section', 'threads', '--all'])).out;
    expect(all.items).toHaveLength(1);
    expect(all.items[0]).toMatchObject({ id: threadId, waitingOn: 'human' });
    expect(
      (await run(['comment', 'resolve', ...doc(dir), `--thread=${threadId}`])).out,
    ).toMatchObject({ type: 'comment-resolved', threadId });
    expect(comments(dir).threads[0]).toMatchObject({ status: 'resolved', statusBy: 'agent' });
  });

  test('list after a human reply shows it as a new message', async () => {
    const dir = await project();
    const threadId = (
      await run(['comment', 'add', ...doc(dir), '--block', 'b1', '--quote', '事件', '--text', 'q?'])
    ).out.threadId;
    await humanReply(dir, threadId, '人的回复');
    const [thread] = (await deliver(doc(dir))).out.threads;
    expect(thread).toMatchObject({ id: threadId, changes: ['new-message'], waitingOn: 'agent' });
    expect(thread.messages.at(-1)).toMatchObject({ author: 'human', text: '人的回复' });
  });

  test('explicit sessions can inspect and confirm only the captured messages', async () => {
    const dir = await project({ running: false });
    const threadId = '--AbC_09xY';
    const at = '2026-11-22T10:00:00.000Z';
    fs.writeFileSync(
      path.join(dir, '.artdekt/artifacts/document/relay/comments.json'),
      JSON.stringify({
        version: 1,
        threads: [
          {
            id: threadId,
            anchor: { blockId: 'b1', quote: '' },
            status: 'open',
            statusAt: at,
            statusBy: 'agent',
            messages: [{ id: 'question', author: 'agent', at, text: 'q?' }],
          },
        ],
      }),
    );
    expect((await run(['start', '--project-dir', dir, '--background'])).out.type).toBe(
      'server-started',
    );
    const first = ['--session', 'codex:first'];
    await humanReply(dir, threadId, 'First reply');
    const preview = await run([
      'comment',
      'list',
      ...doc(dir),
      ...first,
      '--section',
      'threads',
      '--all',
    ]);
    expect(preview.out.items).toMatchObject([{ id: threadId, unread: true }]);
    // Previews capture nothing: the same thread is still there to deliver.
    const captured = await deliver([...doc(dir), ...first], { ack: false });
    expect(captured.out.threads).toMatchObject([{ id: threadId }]);

    await humanReply(dir, threadId, 'Second reply');
    expect(
      (await run(['comment', 'ack', ...doc(dir), ...first, '--receipt', captured.out.receipt])).out,
    ).toMatchObject({ type: 'comment-ack', result: 'acknowledged' });
    const later = await deliver([...doc(dir), ...first], { ack: false });
    expect(later.out.threads[0]).toMatchObject({
      id: threadId,
      changes: ['new-message'],
      messageIds: [comments(dir).threads[0].messages[2].id],
    });
    const second = await deliver([...doc(dir), '--session', 'codex:second']);
    expect(second.out.threads[0].messageIds).toHaveLength(2);
    const unreadFor = async () =>
      (await run(['comment', 'list', ...doc(dir), ...first, '--section', 'threads', '--all'])).out
        .items[0].unread;
    expect(await unreadFor()).toBe(true);
    await run(['comment', 'ack', ...doc(dir), ...first, '--receipt', later.out.receipt]);
    expect(await unreadFor()).toBe(false);
    // Without a host session, one shared default reader keeps the same receipts.
    expect((await deliver(doc(dir), { agent: {} })).out.threads).toHaveLength(1);
    expect((await deliver(doc(dir), { agent: {} })).out.threads).toEqual([]);
    expect(
      (await run(['comment', 'reply', ...doc(dir), '--thread', threadId, '--text', 'Seen'])).out,
    ).toMatchObject({ type: 'comment-replied', threadId });
    expect(
      (await run(['comment', 'resolve', ...doc(dir), '--thread', threadId])).out,
    ).toMatchObject({
      type: 'comment-resolved',
      threadId,
    });
  }, 15_000);

  test('Codex and Claude use the same session names as their notification watchers', async () => {
    const dir = await project();
    const args = ['comment', 'list', ...doc(dir)];
    const threadId = (await run(['comment', 'add', ...doc(dir), '--block', 'b1', '--text', 'q?']))
      .out.threadId;
    await humanReply(dir, threadId, 'Review the new draft');
    const uuid = '8f46e9e2-96ca-4489-aa20-caf3f3e516f6';
    for (const [agent, host] of [
      [{ CODEX_THREAD_ID: uuid }, 'codex'],
      [{ CLAUDE_CODE_SESSION_ID: uuid }, 'claude'],
    ] as const) {
      const first = await run(args, { agent });
      expect(first.out).toMatchObject({ session: `${host}:${uuid}`, summary: { unread: 1 } });
      await deliver(doc(dir), { agent });
      expect((await run([...args, '--session', `${host}:${uuid}`])).out.summary.unread).toBe(0);
    }
    const nested = { CODEX_THREAD_ID: uuid, CLAUDE_CODE_SESSION_ID: uuid };
    expect((await run(args, { agent: nested })).out.error).toContain('--session');
    expect(
      (await run(args, { agent: { ...nested, ARTDEKT_COMMENT_HOST: 'claude' } })).out.session,
    ).toBe(`claude:${uuid}`);
  });

  test('a reply from a session cites only the messages that session had read', async () => {
    const dir = await project();
    const threadId = (await run(['comment', 'add', ...doc(dir), '--block', 'b1', '--text', 'q?']))
      .out.threadId;
    await humanReply(dir, threadId, 'Shorten it');
    const agent = { CLAUDE_CODE_SESSION_ID: '8f46e9e2-96ca-4489-aa20-caf3f3e516f6' };
    await deliver(doc(dir), { agent });
    await humanReply(dir, threadId, 'And rename it');
    await run(['comment', 'reply', ...doc(dir), '--thread', threadId, '--text', 'Shortened.'], {
      agent,
    });
    const file = JSON.parse(
      fs.readFileSync(path.join(dir, '.artdekt/artifacts/document/relay/comments.json'), 'utf8'),
    );
    const messages = file.threads[0].messages as { id: string; text: string; answers?: string[] }[];
    const asked = messages.find((m) => m.text === 'Shorten it')!;
    expect(messages.at(-1)).toMatchObject({ text: 'Shortened.', answers: [asked.id] });
  });

  test('large comment histories are acknowledged in separate requests', async () => {
    const dir = await project({ running: false });
    const time = '2026-11-22T10:00:00.000Z';
    fs.writeFileSync(
      path.join(dir, '.artdekt/artifacts/document/relay/comments.json'),
      JSON.stringify({
        version: 1,
        threads: [
          {
            id: 'batch',
            anchor: { blockId: 'b1', quote: '' },
            status: 'open',
            statusAt: time,
            messages: Array.from({ length: 1450 }, (_, index) => ({
              id: `m-${index}`,
              author: 'human',
              at: time,
              text: 'Feedback',
            })),
          },
        ],
      }),
    );
    expect((await run(['start', '--project-dir', dir, '--background'])).out.type).toBe(
      'server-started',
    );
    const args = [...doc(dir), '--session', 'large-session'];
    const first = await deliver(args);
    expect(first.code).toBe(0);
    expect(first.out.threads[0].messages).toHaveLength(1450);
    expect((await run(['comment', 'list', ...args])).out.summary.unread).toBe(0);
  });

  test('rejects a missing message, a non-document artifact and an unknown action', async () => {
    const dir = await project({ running: false });
    expect(
      (await run(['comment', 'add', ...doc(dir), '--block', 'b1'], { stdin: '  ' })).out.error,
    ).toMatch(/text/i);
    expect(
      (await run(['comment', 'list', '--project-dir', dir, '--artifact', 'html/x'])).out.error,
    ).toContain('document/<id>');
    expect((await run(['comment', 'erase', ...doc(dir)])).out.error).toContain(
      'list, read, ack, add, reply, resolve, choose, submit, pass, reject, answer, note or waive',
    );
    expect((await run(['comment', 'reply', ...doc(dir), '--text', 'x'])).out.error).toContain(
      '--thread',
    );
  });

  test('asks for the server to be started when none is running', async () => {
    const dir = await project({ running: false });
    const { code, out } = await run(['comment', 'list', ...doc(dir)]);
    expect(code).toBe(1);
    expect(out.error).toContain('artdekt start');
  });

  test('tells the agent to restart an older server that has no comment route', async () => {
    const dir = await project({ running: false });
    const old = http.createServer((_req, res) => res.writeHead(404).end('Not found'));
    const port = await listen(old, '127.0.0.1', 0);
    const state = path.join(dir, '.artdekt', 'artifacts', '.state');
    fs.mkdirSync(state, { recursive: true });
    fs.writeFileSync(
      path.join(state, 'server-info'),
      JSON.stringify({ url: `http://127.0.0.1:${port}/?key=k` }),
    );
    const { code, out } = await run(['comment', 'list', ...doc(dir)]);
    old.close();
    expect(code).toBe(1);
    expect(out.error).toContain('older than this CLI');
    expect(out.error).toContain('start --project-dir');
  });

  test('reports server errors such as an unknown block', async () => {
    const dir = await project();
    const { code, out } = await run([
      'comment',
      'add',
      ...doc(dir),
      '--block',
      'nope',
      '--text',
      'x',
    ]);
    expect(code).toBe(1);
    expect(out.error).toContain('no block nope');
  });
});

describe('comment text output', () => {
  test('says when there is nothing new, or nothing at all', () => {
    expect(commentText({ type: 'comments', artifact: 'document/relay', threads: [] })).toBe(
      'No new comments on document/relay.',
    );
    expect(
      commentText({ type: 'comments', artifact: 'document/relay', threads: [], all: true }),
    ).toBe('No comments on document/relay.');
  });

  test('shows each thread with its id, state, quote and messages', () => {
    const text = commentText({
      type: 'comments',
      artifact: 'document/relay',
      threads: [
        {
          id: 't1',
          status: 'open',
          anchor: { blockId: 'b1', quote: '事件' },
          waitingOn: 'agent',
          changes: ['new-message'],
          messages: [
            { author: 'agent', name: 'Codex', text: 'q?' },
            { author: 'human', name: 'innei', text: '第一行\n第二行' },
            { author: 'human', text: '', deleted: true },
          ],
        },
      ],
    });
    expect(text).toBe(
      [
        'thread t1 (open · waiting on agent · new-message)',
        '  on block b1 "事件"',
        '  agent (Codex): q?',
        '  human (innei): 第一行\n    第二行',
        '  human: [deleted]',
      ].join('\n'),
    );
  });
});

describe('artboard comments', () => {
  const board = (dir: string) => ['--project-dir', dir, '--artifact', 'artboard/review'];
  async function artboardProject(extra: Record<string, unknown> = {}) {
    const dir = await project({ running: false });
    writeArtboard(
      path.join(dir, '.artdekt', 'artifacts'),
      'review',
      {
        version: 1,
        pages: [{ id: 'p', name: 'P' }],
        boards: { a: { file: 'pages/a.html', page: 'p', x: 0, y: 0, w: 640, h: 400 } },
        ...extra,
      },
      { 'pages/a.html': '<html><body><p>a</p></body></html>' },
    );
    expect((await run(['start', '--project-dir', dir, '--background'])).out.type).toBe(
      'server-started',
    );
    return dir;
  }

  test('add puts a thread on a board, at its top-right corner unless told where', async () => {
    const dir = await artboardProject();
    const added = await run([
      'comment',
      'add',
      ...board(dir),
      '--board',
      'a',
      '--text',
      '这里不确定',
    ]);
    expect(added.out).toMatchObject({
      type: 'comment-added',
      artifact: 'artboard/review',
      threadId: expect.any(String),
    });
    await run([
      'comment',
      'add',
      ...board(dir),
      '--board',
      'a',
      '--x',
      '12',
      '--y',
      '30',
      '--text',
      '还有这里',
    ]);
    const all = (await deliver([...board(dir), '--all'], { ack: false })).out;
    expect(all.threads.map((t: { anchor: unknown }) => t.anchor)).toEqual([
      expect.objectContaining({ page: 'p', board: 'a', x: 640, y: 0 }),
      expect.objectContaining({ page: 'p', board: 'a', x: 12, y: 30 }),
    ]);
    expect(all.threads[0]).toMatchObject({ stale: false, files: { a: 'pages/a.html' } });
  });

  test('list passes each verify group and its verdict through', async () => {
    const dir = await artboardProject({
      groups: { g: { title: '验收', boards: ['a'], verify: true } },
    });
    const listed = (await run(['comment', 'list', ...board(dir), '--section', 'groups'])).out;
    expect(listed.items).toEqual([
      {
        id: 'g',
        kind: 'verify',
        page: 'p',
        title: '验收',
        verdict: 'pending',
        evidenceUpdated: false,
        rejectThreads: 0,
        boards: ['a'],
      },
    ]);
  });

  test('text output lists the verify groups after the threads', () => {
    const group = { page: 'p', evidenceUpdated: false, rejectThreads: 0, boards: ['a'] };
    expect(
      commentText({
        type: 'comments',
        artifact: 'artboard/r',
        threads: [],
        groups: [
          { ...group, id: 'notify', title: '通知设置', verdict: 'pass' },
          { ...group, id: 'digest', verdict: 'reject', rejectThreads: 1 },
          { ...group, id: 'onboard', verdict: 'pending', evidenceUpdated: true, rejectThreads: 2 },
        ],
      }),
    ).toBe(
      [
        'No new comments on artboard/r.',
        '',
        'Verify groups:',
        '  notify (通知设置): passed',
        '  digest: rejected · 1 open reject thread',
        '  onboard: waiting for a verdict · evidence replaced since the last verdict · 2 open reject threads',
      ].join('\n'),
    );
  });

  test('add on an artboard needs --board, and the board must exist', async () => {
    const dir = await artboardProject();
    expect((await run(['comment', 'add', ...board(dir), '--text', 'x'])).out.error).toContain(
      '--board',
    );
    expect(
      (await run(['comment', 'add', ...board(dir), '--board', 'zz', '--text', 'x'])).out.error,
    ).toContain('no board zz');
  });

  test('artboard groups filter by kind and by whether a choice was made', async () => {
    const dir = await artboardProject({
      boards: {
        a: { file: 'pages/a.html', page: 'p', x: 0, y: 0, w: 640, h: 400 },
        b: { file: 'pages/a.html', page: 'p', x: 720, y: 0, w: 640, h: 400 },
      },
      groups: {
        q1: { boards: ['a'], choose: true },
        q2: { boards: ['b'], choose: true },
        g: { title: '验收', boards: ['a'], verify: true },
      },
    });
    await run(['comment', 'choose', ...board(dir), '--group', 'q1', '--board', 'a']);
    const groups = (...extra: string[]) =>
      run(['comment', 'list', ...board(dir), '--section', 'groups', '--all', ...extra]);
    expect((await groups('--kind', 'verify')).out.items.map((g: { id: string }) => g.id)).toEqual([
      'g',
    ]);
    expect(
      (await groups('--kind', 'choose', '--choice-state', 'empty')).out.items.map(
        (g: { id: string }) => g.id,
      ),
    ).toEqual(['q2']);
    expect(
      (await groups('--kind', 'choose', '--choice-state', 'chosen')).out.items.map(
        (g: { id: string }) => g.id,
      ),
    ).toEqual(['q1']);
  }, 20_000);

  test('the old peek-then-read flow still works, and the summary does not reuse threads', async () => {
    const dir = await project();
    const created = await run(['comment', 'add', ...doc(dir), '--block', 'b1', '--text', 'q?']);
    await humanReply(dir, created.out.threadId, '离线怎么办？');
    const S = ['--session', 'codex:legacy'];
    const peek = await run(['comment', 'list', ...doc(dir), ...S, '--peek']);
    expect(peek.out).toMatchObject({ type: 'comments', session: 'codex:legacy' });
    expect(Array.isArray(peek.out.threads)).toBe(true);
    const file = path.join(dir, 'peek.json');
    fs.writeFileSync(file, peek.stdout.trim().split('\n').pop()!);
    expect((await run(['comment', 'read', ...doc(dir), ...S, '--snapshot', file])).code).toBe(0);
    const summary = (await run(['comment', 'list', ...doc(dir), ...S])).out;
    expect(summary.threads).toBeUndefined();
    expect(summary.summary).toMatchObject({ unread: 0, waitingOnAgent: 0 });
  }, 20_000);

  test('a comment can point at a Mermaid node or edge, and the target must exist', async () => {
    const dir = await project({ running: false });
    fs.writeFileSync(
      path.join(dir, '.artdekt/artifacts/document/relay/doc.xml'),
      '<doc><p id="b1">按事件粒度推送</p><mermaid id="m"><![CDATA[flowchart LR\n  A --> B\n  A --> B]]></mermaid></doc>',
    );
    expect((await run(['start', '--project-dir', dir, '--background'])).out.type).toBe(
      'server-started',
    );
    expect(
      (await run(['comment', 'add', ...doc(dir), '--block', 'm', '--node', 'B', '--text', '改名']))
        .code,
    ).toBe(0);
    expect(
      (
        await run([
          'comment',
          'add',
          ...doc(dir),
          '--block',
          'm',
          '--edge',
          'A->B#2',
          '--text',
          '这条多余',
        ])
      ).code,
    ).toBe(0);
    expect(
      comments(dir).threads.map((t: { anchor: { diagram?: unknown } }) => t.anchor.diagram),
    ).toEqual([
      { kind: 'node', id: 'B' },
      { kind: 'edge', from: 'A', to: 'B', index: 1 },
    ]);
    expect(
      (await run(['comment', 'add', ...doc(dir), '--block', 'm', '--node', 'Z', '--text', 'x'])).out
        .error,
    ).toMatch(/no node Z.*A, B/);
    expect(
      (await run(['comment', 'add', ...doc(dir), '--block', 'b1', '--node', 'A', '--text', 'x']))
        .out.error,
    ).toMatch(/b1 is not a Mermaid block/);
    expect(
      (
        await run([
          'comment',
          'add',
          ...doc(dir),
          '--block',
          'm',
          '--node',
          'A',
          '--edge',
          'A->B',
          '--text',
          'x',
        ])
      ).out.error,
    ).toMatch(/--node or --edge/);
  }, 20_000);

  test('pass and reject record a verdict on a verify group, marked as the agent', async () => {
    const dir = await artboardProject({
      boards: {
        a: { file: 'pages/a.html', page: 'p', x: 0, y: 0, w: 640, h: 400 },
        b: { file: 'pages/a.html', page: 'p', x: 720, y: 0, w: 640, h: 400 },
      },
      groups: {
        g: { title: '首页', boards: ['a'], verify: true },
        h: { title: '设置', boards: ['b'], verify: true },
      },
    });
    const verdicts = async () =>
      Object.fromEntries(
        (
          await run([
            'comment',
            'list',
            ...board(dir),
            '--section',
            'groups',
            '--kind',
            'verify',
            '--all',
          ])
        ).out.items.map((g: { id: string; verdict: string }) => [g.id, g.verdict]),
      );
    expect((await run(['comment', 'reject', ...board(dir), '--group', 'g'])).out.error).toMatch(
      /--text/,
    );
    expect(
      (await run(['comment', 'reject', ...board(dir), '--group', 'g', '--text', '字号小了'])).out,
    ).toMatchObject({
      type: 'verdict-recorded',
      group: 'g',
      verdict: 'reject',
    });
    expect(await verdicts()).toEqual({ g: 'reject', h: 'pending' });
    expect(
      (await run(['comment', 'pass', ...board(dir), '--all', '--text', '你在终端里确认通过'])).code,
    ).toBe(0);
    expect(await verdicts()).toEqual({ g: 'pass', h: 'pass' });
    const groups = (await run(['comment', 'list', ...board(dir), '--section', 'groups', '--all']))
      .out.items;
    expect(groups.find((g: { id: string }) => g.id === 'g').rejectThreads).toBe(0);
    const recorded = JSON.parse(
      fs.readFileSync(path.join(dir, '.artdekt/artifacts/artboard/review/comments.json'), 'utf8'),
    );
    expect(recorded.threads.at(-1).messages[0]).toMatchObject({
      author: 'agent',
      text: '你在终端里确认通过',
    });
    expect((await run(['comment', 'pass', ...board(dir), '--group', 'nope'])).out.error).toMatch(
      /no verify group nope/,
    );
  }, 20_000);

  test('choose and submit record a terminal answer on the board', async () => {
    const dir = await artboardProject({
      boards: {
        a: { file: 'pages/a.html', page: 'p', x: 0, y: 0, w: 640, h: 400 },
        b: { file: 'pages/a.html', page: 'p', x: 720, y: 0, w: 640, h: 400 },
      },
      groups: { q1: { boards: ['a', 'b'], choose: true, recommend: 'a' } },
    });
    expect((await run(['comment', 'choose', ...board(dir), '--board', 'b'])).out.error).toContain(
      '--group',
    );
    expect(
      (await run(['comment', 'choose', ...board(dir), '--group', 'q1', '--board', 'b'])).out,
    ).toMatchObject({ type: 'choice-recorded', artifact: 'artboard/review', group: 'q1' });
    expect(
      (await run(['comment', 'submit', ...board(dir), '--round', 'page:p'])).out,
    ).toMatchObject({ type: 'round-submitted', round: 'page:p', submitted: true });
    const groups = (await run(['comment', 'list', ...board(dir), '--section', 'groups', '--all']))
      .out;
    expect(groups.items).toEqual([expect.objectContaining({ id: 'q1', choice: 'b' })]);
    const rounds = (await run(['comment', 'list', ...board(dir), '--section', 'rounds', '--all']))
      .out;
    expect(rounds.items).toEqual([expect.objectContaining({ id: 'page:p', state: 'submitted' })]);
  });

  test('text output prints one line per choice group and per round', () => {
    const text = commentText({
      type: 'comments',
      artifact: 'artboard/review',
      threads: [],
      all: true,
      groups: [
        {
          id: 'q1',
          kind: 'choose',
          round: 'r1',
          choice: 'q1-b',
          byRecommendation: false,
          threads: 1,
        },
        {
          id: 'q2',
          kind: 'choose',
          round: 'r1',
          choice: null,
          byRecommendation: false,
          threads: 0,
        },
        {
          id: 'q3',
          kind: 'choose',
          round: 'r1',
          choice: 'q3-a',
          byRecommendation: true,
          threads: 2,
        },
      ],
      rounds: [
        {
          id: 'r1',
          page: 'p',
          title: 'Round 1',
          state: 'submitted',
          submitted: '2026-11-01T08:04:00.000Z',
        },
      ],
    });
    expect(text).toBe(
      [
        'No comments on artboard/review.',
        '',
        'Choice groups:',
        '  q1 → q1-b (1 comment)',
        '  q2 → no choice',
        '  q3 → q3-a by recommendation (2 comments)',
        '',
        'Rounds:',
        '  r1 (Round 1): submitted 2026-11-01T08:04:00.000Z',
      ].join('\n'),
    );
  });

  test('text output names the page, board file, nodes, offset and staleness', () => {
    const text = commentText({
      type: 'comments',
      artifact: 'artboard/review',
      threads: [
        {
          id: 't1',
          status: 'open',
          anchor: {
            page: 'p',
            board: 'a',
            x: 510,
            y: 172,
            nodes: [{ board: 'a', path: 'body > img' }],
            offset: { x: 0.91, y: 0.45 },
          },
          stale: true,
          files: { a: 'pages/a.html' },
          waitingOn: 'agent',
          messages: [{ author: 'human', name: 'innei', text: '开关没对齐' }],
        },
        {
          id: 't2',
          status: 'open',
          anchor: { page: 'p', x: -40, y: 1200 },
          stale: false,
          files: {},
          waitingOn: null,
          messages: [{ author: 'agent', text: '整体' }],
        },
      ],
    });
    expect(text).toBe(
      [
        'thread t1 (open · waiting on agent · stale)',
        '  on page p, board a (pages/a.html) at 510,172',
        '  node a: body > img at 91%, 45%',
        '  the board changed since this comment; the node may have moved',
        '  human (innei): 开关没对齐',
        '',
        'thread t2 (open)',
        '  on page p at -40,1200',
        '  agent: 整体',
      ].join('\n'),
    );
  });
});

test('reads document changes and saved review evidence without consuming comments', async () => {
  const dir = await project({ running: false });
  const root = path.join(dir, '.artdekt', 'artifacts');
  const state = path.join(root, '.state', 'document', 'relay');
  const source = path.join(root, 'document', 'relay', 'doc.xml');
  const commentFile = path.join(root, 'document', 'relay', 'comments.json');
  const snapshotFile = path.join(state, 'doc.loro');
  const original = fs.readFileSync(source, 'utf8');
  const at = '2026-01-01T00:00:00.000Z';
  const saved = `${JSON.stringify(
    {
      version: 1,
      threads: [
        {
          id: 'review',
          anchor: { blockId: 'b1', quote: '事件' },
          status: 'open',
          statusAt: at,
          messages: [
            { id: 'initial', author: 'human', name: 'Reviewer', text: 'Please verify.', at },
          ],
        },
      ],
    },
    null,
    2,
  )}\n`;
  const loro = new LoroDoc();
  loro.setPeerId('1');
  const block = loro.getTree(TREE_NAME).createNode().createNode();
  block.data.set('$', { blockId: 'b1' });
  loro.commit({ timestamp: 100, message: 'session start' });
  block.data.set('change', 'reviewed by a human');
  loro.commit({ timestamp: 200, message: 'human' });
  const snapshot = loro.export({ mode: 'snapshot' });
  loro.free();

  fs.mkdirSync(state, { recursive: true });
  fs.writeFileSync(commentFile, saved);
  fs.writeFileSync(snapshotFile, snapshot);
  expect((await run(['start', '--project-dir', dir, '--background'])).out.type).toBe(
    'server-started',
  );

  const versions = await run(['changes', ...doc(dir), '--versions']);
  expect(versions.code).toBe(0);
  expect(versions.out).toMatchObject({
    type: 'document-changes',
    versions: [
      { source: 'human', version: expect.any(String) },
      { source: 'session', version: expect.any(String) },
    ],
  });
  const from = versions.out.versions[1].version;
  const latest = versions.out.latest;
  const changes = await run(['changes', ...doc(dir), '--from', from]);
  expect(changes.code).toBe(0);
  expect(changes.out).toMatchObject({
    from,
    to: latest,
    empty: false,
    changes: [
      {
        author: { source: 'human', peer: '1' },
        blocks: [{ blockId: 'b1' }],
      },
    ],
  });
  expect((await run(['changes', ...doc(dir), '--from', latest])).out).toMatchObject({
    empty: true,
  });
  expect((await run(['changes', ...doc(dir), '--from', 'invalid'])).code).toBe(1);

  const review = await run(['review', ...doc(dir)]);
  expect(review.code).toBe(0);
  expect(review.out).toMatchObject({
    type: 'review',
    threads: [{ id: 'review', messages: [{ id: 'initial' }] }],
  });
  expect((await run(['review', ...doc(dir)])).out).toEqual(review.out);
  const address = 'AbCdEfGhIjKlMnOpQrStU';
  fs.writeFileSync(path.join(root, 'document', 'relay', '.artifact-id'), address + '\n');
  const addressed = ['--project-dir', dir, '--artifact', 'document/' + address];
  expect((await run(['changes', ...addressed, '--versions'])).out).toMatchObject({
    type: 'document-changes',
    latest,
  });
  expect((await run(['review', ...addressed])).out).toEqual({
    ...review.out,
    artifact: 'document/' + address,
  });
  expect(fs.readFileSync(source, 'utf8')).toBe(original);
  expect(fs.readFileSync(commentFile, 'utf8')).toBe(saved);
  expect(fs.readFileSync(snapshotFile)).toEqual(Buffer.from(snapshot));
  const unread = await deliver(doc(dir), { ack: false });
  expect(JSON.stringify(unread.out)).toContain('Please verify.');
});

test('comment add --quiet prints only the new thread id', async () => {
  const dir = await project();
  const { stdout } = await run(
    ['comment', 'add', ...doc(dir), '--block', 'b1', '--text', 'quiet', '--quiet'],
    { json: false },
  );
  expect(stdout.trim()).toMatch(/^[\w-]{10}$/);
});

describe('the review protocol: preview, read, acknowledge', () => {
  async function humanCreate(dir: string, blockId: string, text: string) {
    const url = new URL(
      JSON.parse(
        fs.readFileSync(path.join(dir, '.artdekt', 'artifacts', '.state', 'server-info'), 'utf8'),
      ).url,
    );
    const res = await fetch(
      `${url.origin}/api/document/relay/comments?key=${url.searchParams.get('key')}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Origin': url.origin },
        body: JSON.stringify({ op: 'create', blockId, quote: '', text }),
      },
    );
    expect(res.status).toBe(200);
    return comments(dir).threads.at(-1).id as string;
  }
  const session = ['--session', 'claude:review'];

  test('list previews without consuming, read delivers a receipt and ack confirms it', async () => {
    const dir = await project();
    const first = await humanCreate(dir, 'b1', '改成按批次推送');
    const second = await humanCreate(dir, 'b1', '另一条意见');

    const summary = await run(['comment', 'list', ...doc(dir), ...session]);
    expect(summary.out).toMatchObject({
      type: 'comment-summary',
      summary: { unread: 2, waitingOnAgent: 2 },
    });
    expect((await run(['comment', 'list', ...doc(dir), ...session])).out.summary.unread).toBe(2);

    const section = await run(['comment', 'list', ...doc(dir), ...session, '--section', 'threads']);
    expect(section.out.items.map((item: { id: string }) => item.id).sort()).toEqual(
      [first, second].sort(),
    );
    expect(section.out.next).toContainEqual(
      expect.objectContaining({
        label: 'Read',
        command: expect.stringMatching(/--detail --snapshot \S+/),
      }),
    );

    const read = await run(['comment', 'read', ...doc(dir), ...session, '--thread', first]);
    expect(read.out).toMatchObject({ type: 'comment-delivery', threads: [{ id: first }] });
    const receipt = read.out.receipt as string;
    expect(receipt).toMatch(/^[0-9a-f-]{36}$/);

    expect(
      (await run(['comment', 'ack', ...doc(dir), ...session, '--receipt', receipt])).out,
    ).toMatchObject({
      type: 'comment-ack',
      result: 'acknowledged',
    });
    const after = await run(['comment', 'list', ...doc(dir), ...session, '--section', 'threads']);
    expect(after.out.items.map((item: { id: string }) => item.id)).toEqual([second]);

    expect(
      (await run(['comment', 'ack', ...doc(dir), ...session, '--receipt', receipt])).out,
    ).toMatchObject({
      result: 'unchanged',
    });
    const bogus = await run([
      'comment',
      'ack',
      ...doc(dir),
      ...session,
      '--receipt',
      '00000000-0000-0000-0000-000000000000',
    ]);
    expect(bogus.code).toBe(1);
    expect(bogus.out).toMatchObject({ code: 'E_CURSOR_EXPIRED' });
  }, 20_000);

  test('pages through threads with --limit and --cursor, and filters by status and who replies', async () => {
    const dir = await project();
    const ids = [
      await humanCreate(dir, 'b1', 'one'),
      await humanCreate(dir, 'b1', 'two'),
      await humanCreate(dir, 'b1', 'three'),
    ];
    const list = (...extra: string[]) =>
      run(['comment', 'list', ...doc(dir), ...session, '--section', 'threads', ...extra]);
    const first = await list('--limit', '1');
    expect(first.out.items).toHaveLength(1);
    expect(first.out.page).toEqual({ returned: 1, total: 3, hasMore: true });
    const more = (first.out.next as { label: string; command: string }[]).find(
      (n) => n.label === 'More',
    );
    const cursor = /--cursor (\S+)/.exec(more!.command)![1]!;
    const second = await list('--limit', '1', '--cursor', cursor);
    expect(second.out.items).toHaveLength(1);
    expect(second.out.items[0].id).not.toBe(first.out.items[0].id);
    expect(ids).toContain(second.out.items[0].id);

    const page = await run([
      'comment',
      'list',
      ...doc(dir),
      ...session,
      '--section',
      'threads',
      '--detail',
      '--snapshot',
      first.out.snapshot,
      '--limit',
      '1',
    ]);
    expect(page.out.threads.map((t: { id: string }) => t.id)).toEqual([first.out.items[0].id]);

    expect((await list('--waiting-on', 'human')).out.items).toEqual([]);
    expect((await list('--waiting-on', 'agent')).out.items).toHaveLength(3);
    await run(['comment', 'resolve', ...doc(dir), '--thread', ids[0]!]);
    expect(
      (await list('--all', '--status', 'resolved')).out.items.map((t: { id: string }) => t.id),
    ).toEqual([ids[0]]);
    expect(
      (await run(['comment', 'list', ...doc(dir), ...session, '--all', '--status', 'resolved'])).out
        .summary,
    ).toMatchObject({ matched: 1 });

    await run(['stop', '--project-dir', dir]);
    await run(['start', '--project-dir', dir, '--background']);
    const stale = await list('--limit', '1', '--cursor', cursor);
    expect(stale.code).toBe(1);
    expect(stale.out).toMatchObject({ code: 'E_CURSOR_EXPIRED' });
  }, 30_000);

  test('--sections all --detail delivers every unread thread under one receipt', async () => {
    const dir = await project();
    await humanCreate(dir, 'b1', 'one');
    await humanCreate(dir, 'b1', 'two');
    const delivered = await run([
      'comment',
      'list',
      ...doc(dir),
      ...session,
      '--sections',
      'all',
      '--detail',
    ]);
    expect(delivered.out.threads).toHaveLength(2);
    await run(['comment', 'ack', ...doc(dir), ...session, '--receipt', delivered.out.receipt]);
    expect((await run(['comment', 'list', ...doc(dir), ...session])).out.summary.unread).toBe(0);
  }, 20_000);
});

describe('the review protocol on whiteboards and artboard groups', () => {
  test('a whiteboard comment is delivered with a receipt and acknowledged once', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'comment-whiteboard-'));
    projects.push(dir);
    const board = path.join(dir, '.artdekt', 'artifacts', 'whiteboard', 'flow');
    fs.mkdirSync(board, { recursive: true });
    fs.writeFileSync(
      path.join(board, 'scene.excalidraw'),
      JSON.stringify({
        type: 'excalidraw',
        version: 2,
        elements: [{ id: 'a', type: 'rectangle', x: 0, y: 0, width: 10, height: 10 }],
        appState: {},
        files: {},
      }),
    );
    expect((await run(['start', '--project-dir', dir, '--background'])).out.type).toBe(
      'server-started',
    );
    const url = new URL(
      JSON.parse(
        fs.readFileSync(path.join(dir, '.artdekt', 'artifacts', '.state', 'server-info'), 'utf8'),
      ).url,
    );
    const created = await fetch(
      `${url.origin}/api/whiteboard/flow/comments?key=${url.searchParams.get('key')}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Origin': url.origin },
        body: JSON.stringify({ op: 'create', elementIds: ['a'], text: '放大一点' }),
      },
    );
    expect(created.status).toBe(200);
    const wb = ['--project-dir', dir, '--artifact', 'whiteboard/flow', '--session', 'claude:wb'];
    expect((await run(['comment', 'list', ...wb])).out.summary.unread).toBe(1);
    const delivered = await run(['comment', 'list', ...wb, '--sections', 'all', '--detail']);
    expect(delivered.out.threads[0]).toMatchObject({ anchor: { elementIds: ['a'] } });
    expect(
      (await run(['comment', 'ack', ...wb, '--receipt', delivered.out.receipt])).out.result,
    ).toBe('acknowledged');
    expect((await run(['comment', 'list', ...wb])).out.summary.unread).toBe(0);
    const added = await run(['comment', 'add', ...wb, '--element', 'a', '--text', '已放大']);
    expect(added.code).toBe(0);
    const whiteboardComments = JSON.parse(
      fs.readFileSync(path.join(board, 'comments.json'), 'utf8'),
    );
    expect(whiteboardComments.threads.at(-1).anchor.elementIds).toEqual(['a']);
    expect(
      (await run(['comment', 'add', ...wb, '--element', 'a', '--elements', 'a', '--text', 'x'])).out
        .error,
    ).toMatch(/pass one/);
  }, 20_000);
});
