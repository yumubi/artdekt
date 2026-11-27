import { spawnSync } from 'node:child_process';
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
