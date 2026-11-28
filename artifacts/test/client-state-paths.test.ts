import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, expect, test } from 'vitest';

import { backupHome, readConfig, updateConfig } from '../src/cli/remote-core';

let scratch: string;
const previous = process.env.ARTDEKT_CLIENT_HOME;

beforeEach(() => {
  scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'artdekt-client-paths-')));
});
afterEach(() => {
  if (previous === undefined) delete process.env.ARTDEKT_CLIENT_HOME;
  else process.env.ARTDEKT_CLIENT_HOME = previous;
  fs.rmSync(scratch, { recursive: true, force: true });
});

// A home reached through a symlinked ancestor, like macOS /var or a Linux /home on another disk.
function linkedHome() {
  fs.mkdirSync(path.join(scratch, 'real'));
  fs.symlinkSync(path.join(scratch, 'real'), path.join(scratch, 'linked'));
  return path.join(scratch, 'linked', 'client');
}

test('a client home under a symlinked ancestor is usable', () => {
  process.env.ARTDEKT_CLIENT_HOME = linkedHome();
  expect(readConfig()).toMatchObject({ servers: {}, bindings: {} });
  updateConfig(() => {});
  expect(fs.existsSync(path.join(scratch, 'real', 'client', 'connections.json'))).toBe(true);
  expect(fs.existsSync(backupHome())).toBe(true);
});

test('a symlink inside the client home is still refused', () => {
  const home = linkedHome();
  process.env.ARTDEKT_CLIENT_HOME = home;
  fs.mkdirSync(path.join(scratch, 'real', 'client'), { recursive: true });
  fs.mkdirSync(path.join(scratch, 'elsewhere'));
  fs.symlinkSync(path.join(scratch, 'elsewhere'), path.join(scratch, 'real', 'client', 'backups'));
  expect(() => backupHome()).toThrow(/Refusing symlink in client state path/);
  fs.writeFileSync(path.join(scratch, 'elsewhere', 'connections.json'), '{}', { mode: 0o600 });
  fs.symlinkSync(
    path.join(scratch, 'elsewhere', 'connections.json'),
    path.join(scratch, 'real', 'client', 'connections.json'),
  );
  expect(() => readConfig()).toThrow(/Refusing symlink in client state path/);
});

test('a dangling symlink inside the client home is refused before anything is written through it', () => {
  const home = linkedHome();
  process.env.ARTDEKT_CLIENT_HOME = home;
  fs.mkdirSync(path.join(scratch, 'real', 'client'), { recursive: true, mode: 0o700 });
  const target = path.join(scratch, 'elsewhere', 'connections.json');
  fs.symlinkSync(target, path.join(scratch, 'real', 'client', 'connections.json'));
  expect(() => updateConfig(() => {})).toThrow(/Refusing symlink in client state path/);
  expect(fs.existsSync(target)).toBe(false);
});
