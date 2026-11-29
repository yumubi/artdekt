import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, expect, test } from 'vitest';

import { checkText } from '../src/cli/check';
import { moduleHint, modulesCommand } from '../src/cli/modules';
import { writeDocument } from './helpers';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function project(modules?: unknown) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cli-modules-')));
  roots.push(root);
  writeDocument(path.join(root, '.artdekt', 'artifacts'), 'plan', {
    'doc.xml': '<doc><h1 id="h">Plan</h1></doc>',
  });
  if (modules !== undefined)
    fs.writeFileSync(path.join(root, '.artdekt', 'modules.json'), JSON.stringify(modules));
  return root;
}

const vocabulary = {
  version: 1,
  modules: [
    {
      id: 'billing',
      name: 'Billing',
      description: 'Plans, quotas and invoices.',
      paths: ['src/billing/**'],
      aliases: ['payments'],
    },
    {
      id: 'sharing',
      name: 'Sharing',
      description: 'Links and access.',
      paths: ['src/share/**'],
      aliases: [],
    },
    { id: 'empty', name: 'Empty' },
  ],
};

async function run(dir: string, values: Record<string, string | boolean | undefined> = {}) {
  let output: Record<string, unknown> | undefined;
  try {
    const code = await modulesCommand.run({ positionals: [], values, projectDir: dir }, (value) => {
      output = value;
    });
    return {
      code,
      output: output!,
      text: modulesCommand.text!(output!)!,
      error: undefined as string | undefined,
    };
  } catch (error) {
    return {
      code: 1,
      error: (error as Error).message,
      output: {} as Record<string, unknown>,
      text: '',
    };
  }
}

test('without a vocabulary the command says how to write one', async () => {
  const dir = project();
  const listed = await run(dir);
  expect(listed.text.split('\n')[0]).toBe(
    'Modules: MISSING · no vocabulary: create .artdekt/modules.json',
  );
  expect(listed.text).toContain('Writing:');
  expect(listed.text).toContain('# Module vocabulary');
  expect(listed.output).toMatchObject({
    state: 'missing',
    file: '.artdekt/modules.json',
    modules: [],
  });
});

test('an invalid vocabulary is named and blocks tagging', async () => {
  const dir = project({ version: 1, modules: [{ id: 'Bad ID', name: 'x' }] });
  expect((await run(dir)).text.split('\n')[0]).toBe(
    'Modules: INVALID · invalid: module id "Bad ID" must be 1 to 40 lowercase letters, digits and dashes',
  );
  expect((await run(dir, { artifact: 'document/plan', set: 'billing' })).error).toBe(
    '.artdekt/modules.json is invalid: module id "Bad ID" must be 1 to 40 lowercase letters, digits and dashes',
  );
});

test('tags are set, deduplicated, resolved from old names, cleared and counted', async () => {
  const dir = project(vocabulary);
  expect((await run(dir, { artifact: 'document/plan', set: 'billing,sharing' })).text).toBe(
    'Modules: SET · document/plan · billing, sharing',
  );
  const shown = await run(dir, { artifact: 'document/plan' });
  expect(shown.text.split('\n').slice(0, 2)).toEqual([
    'Modules: document/plan · 3 · .artdekt/modules.json · counts from this checkout only',
    'Current: billing, sharing',
  ]);
  expect((await run(dir, { artifact: 'document/plan', set: 'billing,nope' })).error).toBe(
    'Unknown module: nope. Choose from: billing, sharing, empty.',
  );
  expect(
    (await run(dir, { artifact: 'document/plan', set: 'billing,sharing,empty,billing' })).text,
  ).toBe('Modules: SET · document/plan · billing, empty, sharing');
  expect((await run(dir, { artifact: 'document/missing', set: 'billing' })).error).toBe(
    'No such artifact: document/missing',
  );
  expect((await run(dir, { artifact: 'document/plan', set: 'payments' })).text).toBe(
    'Modules: SET · document/plan · billing',
  );
  const listed = await run(dir);
  expect(listed.text.split('\n')).toEqual([
    'Modules: 3 · .artdekt/modules.json · counts from this checkout only',
    '  billing · 1 · Billing · Plans, quotas and invoices. · src/billing/**',
    '  sharing · 0 · Sharing · Links and access. · src/share/**',
    '  empty · 0 · Empty',
  ]);
  expect((await run(dir, { artifact: 'document/plan', set: '' })).text).toBe(
    'Modules: SET · document/plan · cleared',
  );
  // Other settings in the configuration survive.
  const file = path.join(dir, '.artdekt', 'config.json');
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.writeFileSync(file, JSON.stringify({ ...config, theme: 'dark' }));
  await run(dir, { artifact: 'document/plan', set: 'sharing' });
  expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({
    theme: 'dark',
    artifacts: { 'document/plan': { modules: ['sharing'] } },
  });
});

test('check hints at an untagged artifact or a retired tag without failing', async () => {
  const none = project();
  expect(moduleHint(none, 'document/plan')).toBeNull();
  const dir = project(vocabulary);
  expect(moduleHint(dir, 'document/plan')).toBe(
    'no module: run artdekt modules --artifact document/plan --set <id>',
  );
  await run(dir, { artifact: 'document/plan', set: 'billing' });
  expect(moduleHint(dir, 'document/plan')).toBeNull();
  const file = path.join(dir, '.artdekt', 'config.json');
  fs.writeFileSync(
    file,
    JSON.stringify({ version: 1, artifacts: { 'document/plan': { modules: ['retired-one'] } } }),
  );
  expect(moduleHint(dir, 'document/plan')).toBe(
    'retired module retired-one: run artdekt modules --artifact document/plan --set <id>',
  );
  expect(
    checkText({
      type: 'checked',
      artifact: 'document/plan',
      warnings: [],
      hints: ['no module: x'],
    }),
  ).toBe('document/plan: no warnings\nhint: no module: x');
});

test('an unreadable configuration is never overwritten, and parallel tagging keeps every tag', async () => {
  const dir = project(vocabulary);
  const file = path.join(dir, '.artdekt', 'config.json');
  fs.writeFileSync(file, '{"version": 1, "theme": "dark",}');
  const refused = await run(dir, { artifact: 'document/plan', set: 'billing' });
  expect(refused.error).toContain('.artdekt/config.json is not valid JSON');
  expect(fs.readFileSync(file, 'utf8')).toBe('{"version": 1, "theme": "dark",}');
  fs.writeFileSync(file, JSON.stringify({ version: 1 }));
  const ids = Array.from({ length: 8 }, (_, n) => `doc-${n}`);
  for (const id of ids)
    writeDocument(path.join(dir, '.artdekt', 'artifacts'), id, {
      'doc.xml': '<doc><h1 id="h">D</h1></doc>',
    });
  const launcher = path.resolve(__dirname, '../../skills/artifacts/app/artdekt.cjs');
  const { execFile } = await import('node:child_process');
  await Promise.all(
    ids.map(
      (id) =>
        new Promise<void>((resolve, reject) =>
          execFile(
            process.execPath,
            [
              launcher,
              'modules',
              '--artifact',
              `document/${id}`,
              '--set',
              'billing',
              '--project-dir',
              dir,
              '--json',
            ],
            {
              env: {
                ...process.env,
                CLAUDECODE: '',
                CLAUDE_CODE_SESSION_ID: '',
                CODEX_THREAD_ID: '',
              },
            },
            (error) => (error ? reject(error) : resolve()),
          ),
        ),
    ),
  );
  const saved = JSON.parse(fs.readFileSync(file, 'utf8')).artifacts;
  expect(ids.filter((id) => saved[`document/${id}`]?.modules?.[0] === 'billing')).toEqual(ids);
}, 60_000);
