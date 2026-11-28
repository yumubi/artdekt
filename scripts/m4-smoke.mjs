#!/usr/bin/env node
// M4 startup acceptance: start `node artifacts/dist/cli.cjs <fixture> --no-open` on an isolated
// home and ports, check that the viewer and one artifact of each type answer HTTP 200 and pass
// `check`, and that a comment survives a server restart. Writes reports/m4/smoke.json.
// --keep leaves the server running and prints the links, for browser screenshots.
// --launcher <file> runs an installed entry point (a standalone package's `artdekt`, or an npm
// bin) instead of node + dist/cli.cjs. --clean-env gives it a machine with nothing configured:
// a fresh HOME, no proxy variables and only `dirname` and `ps` on PATH (M5). --with-node adds
// just `node` to that PATH, for an npm-installed bin whose launcher runs on the system Node.
// --out <dir> writes the evidence somewhere other than reports/m4.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cli = path.join(repo, 'artifacts/dist/cli.cjs');
const argv = process.argv.slice(2);
const option = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : undefined);
const keep = argv.includes('--keep');
const cleanEnv = argv.includes('--clean-env');
const withNode = argv.includes('--with-node');
const launcher = option('--launcher') && path.resolve(option('--launcher'));
const out = path.resolve(repo, option('--out') ?? 'reports/m4');
// Either `node dist/cli.cjs …` or the installed launcher itself.
const entry = launcher ? [launcher, []] : [process.execPath, [cli]];

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'artdekt-m4-'));
const project = path.join(scratch, 'fixture');
const bin = path.join(scratch, 'bin');
if (cleanEnv) {
  fs.mkdirSync(bin);
  fs.mkdirSync(path.join(scratch, 'user'));
  fs.symlinkSync('/usr/bin/dirname', path.join(bin, 'dirname'));
  if (process.platform === 'darwin') fs.symlinkSync('/bin/ps', path.join(bin, 'ps'));
  if (withNode) fs.symlinkSync(process.execPath, path.join(bin, 'node'));
}
const base = cleanEnv
  ? { PATH: bin, HOME: path.join(scratch, 'user') }
  : Object.fromEntries(
      Object.entries(process.env).filter(([key]) => !/^(?:CLAUDE|CODEX|AI_AGENT$)/.test(key)),
    );
const env = {
  ...base,
  ARTDEKT_SERVER_HOME: path.join(scratch, 'home'),
  ARTDEKT_RUNTIME_DIR: path.join(scratch, 'runtime'),
  ARTDEKT_ARTIFACTS_PORTS: '0',
  ARTDEKT_ARTIFACTS_BOARD_PORTS: '0',
  ARTDEKT_NO_UPDATE_CHECK: '1',
  ARTIFACTS_OPEN: '0',
};

function write(relative, text) {
  const file = path.join(project, '.artdekt/artifacts', relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

const page = (body) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>M4</title></head><body>${body}</body></html>`;

// One artifact per type the SPEC names: html, document, artboard, slides.
function fixture() {
  write('html/tuner/index.html', page('<h1>M4 HTML 冒烟</h1><button id="go">点我</button>'));
  write(
    'document/plan/doc.xml',
    '<doc title="M4 文档冒烟">\n  <h1 id="h1">M4 文档冒烟</h1>\n  <p id="p1">文档能打开、能渲染。</p>\n</doc>\n',
  );
  write('artboard/nav/pages/p/a.html', page('<h2>方案 A</h2>'));
  write('artboard/nav/pages/p/b.html', page('<h2>方案 B</h2>'));
  write(
    'artboard/nav/canvas.json',
    JSON.stringify(
      {
        activePage: 'p',
        title: 'M4 画板冒烟',
        version: 1,
        pages: [{ id: 'p', name: '导航' }],
        boards: {
          'q1-a': {
            file: 'pages/p/a.html',
            page: 'p',
            x: 0,
            y: 0,
            w: 640,
            h: 400,
            title: '方案 A',
          },
          'q1-b': {
            file: 'pages/p/b.html',
            page: 'p',
            x: 720,
            y: 0,
            w: 640,
            h: 400,
            title: '方案 B',
          },
        },
        groups: {
          q1: { title: '导航布局', boards: ['q1-a', 'q1-b'], choose: true, recommend: 'q1-a' },
        },
        notes: { intro: { page: 'p', kind: 'title', x: 0, y: -300, text: '导航 — 第 1 轮' } },
      },
      null,
      2,
    ),
  );
  write(
    'slides/talk/index.html',
    page(
      '<div class="reveal"><div class="slides"><section><h1>M4 幻灯片冒烟</h1></section><section><h2>第 2 页</h2></section></div></div>',
    ),
  );
}

function run(...args) {
  const result = spawnSync(entry[0], [...entry[1], ...args, '--json', '--project-dir', project], {
    env,
    encoding: 'utf8',
    timeout: 60000,
  });
  if (result.error) return { code: null, json: { error: String(result.error) }, stderr: '' };
  const last = result.stdout.trim().split('\n').filter(Boolean).pop() ?? '{}';
  let json;
  try {
    json = JSON.parse(last);
  } catch {
    json = { raw: last };
  }
  return { code: result.status, json, stderr: result.stderr.trim() };
}

function startForeground() {
  const child = spawn(entry[0], [...entry[1], project, '--no-open'], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return new Promise((resolve, reject) => {
    let text = '';
    const timer = setTimeout(() => reject(new Error(`no URL printed: ${text}`)), 30000);
    child.stdout.on('data', (chunk) => {
      text += chunk;
      const url = /^(http:\/\/\S+)/m.exec(text)?.[1];
      if (url) {
        clearTimeout(timer);
        resolve({ child, url, printed: text.trim() });
      }
    });
    child.on('exit', (code) => reject(new Error(`exited ${code}: ${text}`)));
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

async function stopForeground(child) {
  if (child.exitCode !== null) return;
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.kill('SIGINT');
  await exited;
}

async function status(url) {
  const res = await fetch(url, { redirect: 'manual' });
  return { url, status: res.status, type: res.headers.get('content-type') };
}

const ARTIFACTS = ['html/tuner', 'document/plan', 'artboard/nav', 'slides/talk'];
const EXPECTED_TITLES = {
  'document/plan': 'M4 文档冒烟',
  'artboard/nav': 'M4 画板冒烟',
  'slides/talk': 'M4 幻灯片冒烟',
};

const evidence = path.join(out, 'smoke.json');
let report;
let server;

function writeReport() {
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(evidence, `${JSON.stringify(report, null, 2)}\n`);
}

async function main() {
  // Never leave an earlier run's result behind: a crash below writes a failed report instead.
  fs.rmSync(evidence, { force: true });
  fixture();
  report = {
    startedAt: new Date().toISOString(),
    command: launcher
      ? `${launcher} <fixture> --no-open`
      : `node artifacts/dist/cli.cjs <fixture> --no-open`,
    cleanEnv,
    withNode,
    home: cleanEnv ? path.join(scratch, 'user') : os.homedir(),
    version: run('version').json,
    steps: [],
  };
  const step = (name, ok, detail) => {
    report.steps.push({ name, ok, ...detail });
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  };

  server = await startForeground();
  step('foreground start prints the viewer URL', /^http:\/\/[^/\s]+\/$/.test(server.url), {
    printed: server.printed,
  });
  const root = await status(server.url);
  step('viewer home answers HTTP 200', root.status === 200, root);

  const links = {};
  for (const artifact of ARTIFACTS) {
    const opened = run('start', '--background', '--no-open', '--artifact', artifact);
    links[artifact] = opened.json.link;
    const reused = opened.json.reused === true;
    const pageStatus = opened.json.link ? await status(opened.json.link) : { status: null };
    step(
      `${artifact} page answers HTTP 200 on the same server`,
      reused && pageStatus.status === 200,
      {
        link: opened.json.link,
        reused,
        status: pageStatus.status,
      },
    );
    const checked = run('check', '--artifact', artifact);
    step(`${artifact} check has no warnings`, checked.code === 0, {
      code: checked.code,
      warnings: checked.json.warnings,
    });
  }

  // A page route answers 200 for any id (the viewer is a single-page app), so content is
  // proven through the APIs: the hub lists each artifact with the title it parsed from its file.
  const listed = await (await fetch(new URL('/api/hub/artifacts', server.url))).json();
  const titles = Object.fromEntries(
    listed.artifacts.map((entry) => [`${entry.type}/${entry.id}`, entry.title]),
  );
  for (const [artifact, title] of Object.entries(EXPECTED_TITLES))
    step(`${artifact} is listed with the title parsed from its file`, titles[artifact] === title, {
      title: titles[artifact],
    });
  const missingPage = await status(new URL('/document/doesNotExist123', server.url).href);
  report.notes = [
    `A page route for a missing artifact also answers ${missingPage.status}; page status alone proves the viewer is served, not that an artifact opens.`,
  ];
  const state = await status(new URL('/api/document/plan/state', server.url).href);
  step('document state API answers HTTP 200', state.status === 200, state);
  const missing = await status(new URL('/api/document/doesNotExist123/state', server.url).href);
  step('a missing document state answers 404 (negative control)', missing.status === 404, missing);

  const added = run(
    'comment',
    'add',
    '--artifact',
    'document/plan',
    '--block',
    'p1',
    '--text',
    'M4 持久化检查',
  );
  step('a comment is added to the document', added.code === 0, {
    code: added.code,
    result: added.json.type,
  });
  await stopForeground(server);
  server = await startForeground();
  const comments = run('comment', 'list', '--artifact', 'document/plan', '--all');
  const kept = JSON.stringify(comments.json).includes('M4 持久化检查');
  step('the comment survives a server restart', kept, { code: comments.code });

  report.links = links;
  report.finishedAt = new Date().toISOString();
  report.passed = report.steps.every((entry) => entry.ok);
  writeReport();
  console.log(`${report.passed ? 'ALL PASSED' : 'FAILED'} · ${path.relative(repo, evidence)}`);

  if (keep) {
    console.log(JSON.stringify({ links, project, stop: 'Ctrl+C' }));
    await new Promise((resolve) => {
      process.once('SIGINT', resolve);
      process.once('SIGTERM', resolve);
    });
  }
  await stopForeground(server);
  run('stop');
  fs.rmSync(scratch, { recursive: true, force: true });
  process.exitCode = report.passed ? 0 : 1;
}

main().catch(async (error) => {
  console.error(error);
  report = {
    ...report,
    finishedAt: new Date().toISOString(),
    passed: false,
    error: String(error?.stack ?? error),
  };
  writeReport();
  console.log(`FAILED · ${path.relative(repo, evidence)}`);
  if (server) await stopForeground(server).catch(() => {});
  run('stop');
  fs.rmSync(scratch, { recursive: true, force: true });
  process.exitCode = 1;
});
