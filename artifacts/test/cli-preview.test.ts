import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { afterAll, beforeAll, expect, test } from 'vitest';

const launcher = path.resolve(__dirname, '../../skills/artifacts/app/artdekt.cjs');
const exec = promisify(execFile);
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cli-preview-')));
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
let dev: http.Server;
let devUrl: string;

async function run(...args: string[]) {
  try {
    const format = args.includes('--json') ? [] : ['--format', 'brief'];
    const { stdout } = await exec(
      process.execPath,
      [launcher, ...args, ...format, '--project-dir', project],
      { env },
    );
    return { code: 0, out: stdout };
  } catch (error) {
    const failed = error as { code: number; stdout: string; stderr: string };
    return { code: failed.code, out: failed.stdout + failed.stderr };
  }
}
const json = async (...args: string[]) => {
  const result = await run(...args, '--json');
  return { code: result.code, json: JSON.parse(result.out) };
};

beforeAll(async () => {
  fs.mkdirSync(path.join(project, '.artdekt', 'artifacts'), { recursive: true });
  dev = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<html><head></head><body><button id="pay">立即支付</button></body></html>');
  });
  await new Promise<void>((resolve) => dev.listen(0, '127.0.0.1', resolve));
  devUrl = `http://localhost:${(dev.address() as AddressInfo).port}`;
  await run('start', '--no-open', '--background');
}, 30_000);

afterAll(async () => {
  await run('stop');
  dev.closeAllConnections();
  dev.close();
  fs.rmSync(root, { recursive: true, force: true });
});

const anchor = (route: string, selector: string, text: string) => ({
  route,
  viewport: { w: 388, h: 532 },
  kind: 'element',
  rect: { x: 8, y: 88, w: 69, h: 25 },
  selector,
  tag: 'button',
  text,
});

test('the preview commands open, list, deliver, answer and acknowledge as 1.111.4 does', async () => {
  const bad = await run('preview', 'open', '--url', 'http://example.com');
  expect(bad.code).toBe(1);
  expect(bad.out).toContain('--url must be a local loopback http URL');

  const opened = await run('preview', 'open', '--url', devUrl);
  expect(opened.code, opened.out).toBe(0);
  expect(opened.out).toContain('Preview open: READY · preview/dev');
  expect(opened.out).toContain(`Target: ${devUrl}`);
  expect(opened.out).toContain('Upstream: online');
  const link = /Open: (\S+)/.exec(opened.out)![1]!;
  expect(link).toContain('/preview/dev?project=');
  expect((await run('preview', 'list')).out).toContain(`dev · ${devUrl}/`);

  // The page, served by the Hub, reads its preview and comments through the referer's project.
  const page = new URL(link);
  page.hostname = '127.0.0.1';
  const headers = {
    'Origin': page.origin,
    'Referer': page.href,
    'Content-Type': 'application/json',
  };
  const state = await fetch(new URL('/api/dev-preview/dev', page), { headers });
  expect(state.status, await state.clone().text()).toBe(200);
  for (const [route, selector, text, message] of [
    ['/', '#pay', '立即支付', '默认样式太丑了'],
    ['/settings', '#save', '保存设置', '有没有icon化的表达？'],
  ])
    expect(
      (
        await fetch(new URL('/api/dev-preview/dev/comments', page), {
          method: 'POST',
          headers,
          body: JSON.stringify({
            op: 'create',
            anchor: anchor(route!, selector!, text!),
            text: message,
          }),
        })
      ).status,
    ).toBe(200);

  const comments = await run('preview', 'comments');
  expect(comments.out).toContain('Preview comments: OK · preview/dev');
  const receipt = /Receipt: (\S+)/.exec(comments.out)![1]!;
  expect(comments.out).toMatch(
    /\n {2}\S+ \[open\] · \/ · #pay "立即支付" · 388x532\n {4}\S+ human: 默认样式太丑了/,
  );
  expect(comments.out).toMatch(/\S+ \[open\] · \/settings · #save "保存设置" · 388x532/);
  const thread = /\n {2}(\S+) \[open\] · \/ ·/.exec(comments.out)![1]!;
  expect((await run('preview', 'comments', '--detail')).out).toContain('E_OPTION_UNSUPPORTED');

  const acked = await run('preview', 'ack', '--receipt', receipt);
  expect(acked.out).toContain(`Acknowledged receipt ${receipt}`);
  expect((await run('preview', 'comments')).out).toContain('No unread preview comments.');
  expect(
    (await run('preview', 'ack', '--receipt', '00000000-0000-0000-0000-000000000000')).out,
  ).toContain('Review token expired; restart the read.');

  expect(
    (
      await run(
        'preview',
        'reply',
        '--thread',
        thread,
        '--text',
        '已改成主色按钮',
        '--agent',
        'Claude Code',
      )
    ).out,
  ).toContain(`Replied to preview/dev thread ${thread}`);
  expect((await run('preview', 'resolve', '--thread', thread)).out).toContain(
    `Resolved preview/dev thread ${thread}`,
  );
  const all = await run('preview', 'comments', '--all');
  expect(all.out).toContain(`${thread} [resolved]`);
  expect(all.out).toMatch(/\S+ Claude Code: 已改成主色按钮/);

  // The same comments are reachable through comment, with its receipts.
  const listed = await json(
    'comment',
    'list',
    '--artifact',
    'preview/dev',
    '--section',
    'threads',
    '--all',
  );
  expect(listed.code, JSON.stringify(listed.json)).toBe(0);
  expect((listed.json.data ?? listed.json).items.length).toBe(2);

  const opened2 = await json('preview', 'open', '--url', devUrl, '--id', 'app2');
  expect(opened2.json.data ?? opened2.json).toMatchObject({
    id: 'app2',
    url: devUrl,
    upstreamAlive: true,
  });
}, 60_000);

test('a stopped dev server reads as offline with what to do', async () => {
  const stopped = http.createServer();
  await new Promise<void>((resolve) => stopped.listen(0, '127.0.0.1', resolve));
  const url = `http://localhost:${(stopped.address() as AddressInfo).port}`;
  await new Promise<void>((resolve) => stopped.close(() => resolve()));
  const opened = await run('preview', 'open', '--url', url, '--id', 'down');
  expect(opened.code).toBe(0);
  expect(opened.out).toContain('Upstream: offline');
  expect(opened.out).toContain(
    `Upstream ${url} is not listening yet; start your dev server and reload.`,
  );
}, 30_000);
