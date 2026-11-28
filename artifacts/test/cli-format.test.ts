import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, expect, test } from 'vitest';

const entry = path.resolve(__dirname, '../bin/artdekt.cjs');
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function run(args: string[]) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'artdekt-format-'));
  dirs.push(cwd);
  const result = spawnSync(process.execPath, [entry, ...args], { cwd, encoding: 'utf8' });
  const lines = result.stdout.trim().split('\n').filter(Boolean);
  return { status: result.status, lines, stderr: result.stderr };
}

test('--format json wraps a successful result in the artdekt.cli/v1 envelope', () => {
  const { status, lines } = run(['version', '--format', 'json']);
  expect(status).toBe(0);
  expect(lines).toHaveLength(1);
  expect(JSON.parse(lines[0]!)).toMatchObject({
    schema: 'artdekt.cli/v1',
    command: 'version',
    outcome: 'success',
    data: { type: 'cli-version', version: expect.any(String) },
    next: [],
  });
});

test('--format=json reports a failure as outcome error with the message in data', () => {
  const { status, lines } = run(['stop', '--format=json', '--no-such-option']);
  expect(status).toBe(1);
  const envelope = JSON.parse(lines.at(-1)!);
  expect(envelope).toMatchObject({ schema: 'artdekt.cli/v1', command: 'stop', outcome: 'error' });
  expect(envelope.data.error).toMatch(/no-such-option/);
});

test('--json keeps the legacy single-line shape without an envelope', () => {
  const { status, lines } = run(['version', '--json']);
  expect(status).toBe(0);
  const value = JSON.parse(lines[0]!);
  expect(value.type).toBe('cli-version');
  expect(value.schema).toBeUndefined();
});

test('an unknown --format value is rejected and names the accepted values', () => {
  const { status, lines, stderr } = run(['version', '--format', 'yaml']);
  expect(status).toBe(1);
  expect(`${lines.join('\n')}\n${stderr}`).toMatch(/--format.*json.*text/);
});

test('--format json wraps an unexpected failure in the envelope too', () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'artdekt-format-project-'));
  dirs.push(project);
  const documents = path.join(project, '.artdekt/artifacts/document');
  fs.mkdirSync(documents, { recursive: true });
  const input = path.join(project, 'in.xml');
  fs.writeFileSync(input, '<doc><p>x</p></doc>');
  fs.chmodSync(documents, 0o500);
  try {
    const { status, lines } = run([
      'write-document',
      '--artifact',
      'document/x',
      '--input',
      input,
      '--project-dir',
      project,
      '--format',
      'json',
    ]);
    expect(status).toBe(1);
    expect(JSON.parse(lines.at(-1)!)).toMatchObject({
      schema: 'artdekt.cli/v1',
      command: 'write-document',
      outcome: 'error',
      data: { error: expect.stringMatching(/EACCES/) },
    });
  } finally {
    fs.chmodSync(documents, 0o700);
  }
});

test('--format json gives opening a project an envelope instead of a bare URL', async () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'artdekt-format-open-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'artdekt-format-home-'));
  dirs.push(project, home);
  const env = {
    ...process.env,
    ARTDEKT_SERVER_HOME: path.join(home, 's'),
    ARTDEKT_RUNTIME_DIR: path.join(home, 'r'),
    ARTDEKT_ARTIFACTS_PORTS: '0',
    ARTDEKT_ARTIFACTS_BOARD_PORTS: '0',
    ARTDEKT_NO_UPDATE_CHECK: '1',
  };
  const child = spawn(process.execPath, [entry, project, '--no-open', '--format', 'json'], { env });
  try {
    const line = await new Promise<string>((resolve, reject) => {
      let out = '';
      const timer = setTimeout(() => reject(new Error(`no output: ${out}`)), 20000);
      child.stdout.on('data', (chunk) => {
        out += chunk;
        const first = out.split('\n')[0];
        if (out.includes('\n')) {
          clearTimeout(timer);
          resolve(first!);
        }
      });
    });
    expect(JSON.parse(line)).toMatchObject({
      schema: 'artdekt.cli/v1',
      command: 'open',
      outcome: 'success',
      data: { type: 'server-started', url: expect.stringMatching(/^http:\/\//) },
    });
  } finally {
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGINT');
    await exited;
    spawnSync(process.execPath, [entry, 'stop'], { env, timeout: 15000 });
  }
}, 40000);
