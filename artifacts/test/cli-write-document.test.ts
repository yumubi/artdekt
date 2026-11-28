import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, expect, test } from 'vitest';

const entry = path.resolve(__dirname, '../bin/artdekt.cjs');
const ORIGINAL = '<doc><p id="b1">hello</p></doc>\n';
const EDITED = '<doc><p id="b1">hello</p><p id="b2">added by the agent</p></doc>\n';

let project: string;
let scratch: string;
const docFile = () => path.join(project, '.artdekt/artifacts/document/plan/doc.xml');

beforeEach(() => {
  project = fs.mkdtempSync(path.join(os.tmpdir(), 'artdekt-write-doc-'));
  fs.mkdirSync(path.join(project, '.artdekt/artifacts'), { recursive: true });
  scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'artdekt-write-doc-input-'));
});

afterEach(() => {
  fs.rmSync(project, { recursive: true, force: true });
  fs.rmSync(scratch, { recursive: true, force: true });
});

function file(name: string, text: string) {
  const target = path.join(scratch, name);
  fs.writeFileSync(target, text);
  return target;
}

function run(args: string[]) {
  const result = spawnSync(
    process.execPath,
    [entry, 'write-document', '--json', '--project-dir', project, ...args],
    {
      encoding: 'utf8',
      env: { ...process.env, ARTDEKT_SERVER_HOME: path.join(scratch, 'server') },
    },
  );
  const last = result.stdout.trim().split('\n').pop() ?? '{}';
  return { status: result.status, out: JSON.parse(last) as Record<string, unknown> };
}

test('creates a document from --input when it does not exist yet', () => {
  const { status, out } = run([
    '--artifact',
    'document/plan',
    '--input',
    file('new.xml', ORIGINAL),
  ]);
  expect(status).toBe(0);
  expect(out).toMatchObject({ type: 'document-written', artifact: 'document/plan', created: true });
  expect(fs.readFileSync(docFile(), 'utf8')).toBe(ORIGINAL);
});

test('refuses to create over an existing document and asks for --base', () => {
  fs.mkdirSync(path.dirname(docFile()), { recursive: true });
  fs.writeFileSync(docFile(), ORIGINAL);
  const { status, out } = run(['--artifact', 'document/plan', '--input', file('new.xml', EDITED)]);
  expect(status).toBe(1);
  expect(out.error).toMatch(/--base/);
  expect(fs.readFileSync(docFile(), 'utf8')).toBe(ORIGINAL);
});

test('saves an edit when the document still matches --base', () => {
  fs.mkdirSync(path.dirname(docFile()), { recursive: true });
  fs.writeFileSync(docFile(), ORIGINAL);
  const { status, out } = run([
    '--artifact',
    'document/plan',
    '--base',
    file('base.xml', ORIGINAL),
    '--input',
    file('edited.xml', EDITED),
  ]);
  expect(status).toBe(0);
  expect(out).toMatchObject({ type: 'document-written', created: false });
  expect(fs.readFileSync(docFile(), 'utf8')).toBe(EDITED);
});

test('refuses an edit when the document changed after --base was copied', () => {
  fs.mkdirSync(path.dirname(docFile()), { recursive: true });
  const human = '<doc><p id="b1">hello, edited by a human</p></doc>\n';
  fs.writeFileSync(docFile(), human);
  const { status, out } = run([
    '--artifact',
    'document/plan',
    '--base',
    file('base.xml', ORIGINAL),
    '--input',
    file('edited.xml', EDITED),
  ]);
  expect(status).toBe(1);
  expect(out.error).toMatch(/changed since --base/);
  expect(fs.readFileSync(docFile(), 'utf8')).toBe(human);
});

test('rejects input that is not a valid document and leaves the file untouched', () => {
  const { status, out } = run([
    '--artifact',
    'document/plan',
    '--input',
    file('bad.xml', '<html>nope</html>'),
  ]);
  expect(status).toBe(1);
  expect(out.error).toMatch(/not a valid document/);
  expect(fs.existsSync(docFile())).toBe(false);
});

test('accepts only document artifacts and requires --input', () => {
  expect(run(['--artifact', 'html/plan', '--input', file('a.xml', ORIGINAL)]).out.error).toMatch(
    /document\/<id>/,
  );
  expect(run(['--artifact', 'document/plan']).out.error).toMatch(/--input/);
});

test('records the calling agent for the text it wrote', () => {
  const result = spawnSync(
    process.execPath,
    [
      entry,
      'write-document',
      '--json',
      '--project-dir',
      project,
      '--artifact',
      'document/plan',
      '--input',
      file('new.xml', ORIGINAL),
    ],
    {
      encoding: 'utf8',
      env: { ...process.env, ARTDEKT_SERVER_HOME: path.join(scratch, 'server'), AI_AGENT: 'pi' },
    },
  );
  expect(result.status).toBe(0);
  const record = JSON.parse(
    fs.readFileSync(
      path.join(project, '.artdekt/artifacts/.state/document/plan/agent-writes.json'),
      'utf8',
    ),
  );
  expect(record.writes).toEqual([expect.objectContaining({ agent: 'Pi' })]);
});
