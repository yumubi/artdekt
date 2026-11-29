import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';
import { icons } from 'lucide-react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const root = fileURLToPath(new URL('..', import.meta.url));
const glyphs = {};
for (const Icon of Object.values(icons)) {
  const svg = renderToStaticMarkup(createElement(Icon));
  const name = /\blucide-([a-z0-9-]+)/.exec(svg)?.[1];
  if (name) glyphs[name] = svg;
}
// Old names (lucide-react's alias files) draw the icon they now name.
const iconDir = path.join(root, 'node_modules/lucide-react/dist/esm/icons');
const aliases = {};
for (const file of fs.readdirSync(iconDir).filter((entry) => entry.endsWith('.mjs'))) {
  const target = /export \{ default \} from '\.\/([a-z0-9-]+)\.mjs'/.exec(
    fs.readFileSync(path.join(iconDir, file), 'utf8'),
  )?.[1];
  if (target && glyphs[target]) aliases[file.slice(0, -4)] = target;
}
// A short name kept for older pages, only where Lucide has none of its own.
if (!glyphs.refresh && glyphs['refresh-cw']) aliases.refresh = 'refresh-cw';
const outfile = path.join(root, 'dist/runtime/artdekt-icons.js');
await build({
  stdin: {
    contents: `import { registerIcons } from './src/runtime/icons'; registerIcons(${JSON.stringify(glyphs)}, ${JSON.stringify(aliases)});`,
    resolveDir: root,
    loader: 'ts',
  },
  outfile,
  bundle: true,
  minify: true,
  format: 'iife',
  target: 'es2022',
  banner: {
    js: `/*!\n${fs.readFileSync(path.join(root, 'node_modules/lucide-react/LICENSE'), 'utf8')}\n*/`,
  },
});
fs.copyFileSync(outfile, path.join(root, '../skills/artifacts/app/runtime/artdekt-icons.js'));
console.log(
  JSON.stringify({
    icons: Object.keys(glyphs).length,
    aliases: Object.keys(aliases).length,
    bytes: fs.statSync(outfile).size,
  }),
);
