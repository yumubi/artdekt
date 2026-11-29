import fs from 'node:fs';
import path from 'node:path';

import { icons as lucideIcons } from 'lucide-react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';

import index from '../src/cli/icon-index.json';
import { iconsCommand, searchIcons } from '../src/cli/icons';

async function run(
  positionals: string[],
  values: Record<string, string | boolean | undefined> = {},
) {
  let output: Record<string, unknown> | undefined;
  let error: unknown;
  try {
    const code = await iconsCommand.run({ positionals, values, projectDir: '/tmp' }, (value) => {
      output = value;
    });
    return { code, output, text: output ? iconsCommand.text!(output) : null };
  } catch (caught) {
    error = caught;
    return { code: 1, error: error as Error & { fields?: { code?: string } } };
  }
}

test('icons fitting every word come first, with their tags and old names', async () => {
  const found = searchIcons(['delete', 'trash'], 10);
  expect(found[0]).toMatchObject({ name: 'trash', aliases: ['trash-2'] });
  expect(found.find(({ name }) => name === 'trash-2')).toBeUndefined();
  const result = await run(['delete', 'trash']);
  expect(result.code).toBe(0);
  const lines = result.text!.split('\n');
  expect(lines[0]).toBe(
    'Icons: delete trash · 10 Lucide icons · use the first column as <artdekt-icon name>',
  );
  expect(lines[1]).toMatch(/^ {2}trash · /);
  expect(lines[1]).toMatch(/ · also trash-2$/);
  expect((await run(['circle', 'x'])).text).toMatch(/circle-x · .* · also x-circle/);
  expect(searchIcons(['arrow'], 3)).toHaveLength(3);
});

test('icons reports nothing found, a missing word and an out-of-range limit', async () => {
  const none = await run(['zzzqqq']);
  expect(none.code).toBe(0);
  expect(none.text).toBe('Icons: NONE · zzzqqq · no Lucide icon fits; try other English words');
  const empty = await run([]);
  expect(empty.error?.message).toContain('artdekt icons <words>');
  expect(empty.error?.fields?.code).toBe('E_ARGUMENT_INVALID');
  expect((await run(['a'], { limit: '99' })).error?.message).toBe(
    '--limit must be a whole number from 1 to 50',
  );
  expect((await run(['a'], { limit: '3' })).output).toMatchObject({ icons: expect.any(Array) });
});

test('every name and old name the search offers is one <artdekt-icon> draws', () => {
  // The runtime draws lucide-react's icons by the class name they render with.
  const drawn = new Set<string>();
  for (const Icon of Object.values(lucideIcons)) {
    const name = /\blucide-([a-z0-9-]+)/.exec(renderToStaticMarkup(createElement(Icon)))?.[1];
    if (name) drawn.add(name);
  }
  const aliasFiles = path.join(__dirname, '../node_modules/lucide-react/dist/esm/icons');
  const runtimeAliases = new Set(
    fs
      .readdirSync(aliasFiles)
      .filter(
        (file) =>
          file.endsWith('.mjs') &&
          /export \{ default \} from/.test(fs.readFileSync(path.join(aliasFiles, file), 'utf8')),
      )
      .map((file) => file.slice(0, -4)),
  );
  for (const [name, aliases] of index.icons as [string, string[], string[]][]) {
    expect(drawn.has(name), name).toBe(true);
    for (const alias of aliases) expect(runtimeAliases.has(alias), alias).toBe(true);
  }
  expect((index.icons as unknown[]).length).toBe(drawn.size);
});
