// Writes src/cli/icon-index.json: every Lucide icon <artdekt-icon> draws, its old names and its
// Lucide tags, for `artdekt icons`. Rerun after upgrading lucide-react (and lucide-static with it).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dir = path.join(root, 'node_modules/lucide-react/dist/esm/icons');
const version = JSON.parse(
  fs.readFileSync(path.join(root, 'node_modules/lucide-react/package.json'), 'utf8'),
).version;
const tagVersion = JSON.parse(
  fs.readFileSync(path.join(root, 'node_modules/lucide-static/package.json'), 'utf8'),
).version;
if (version !== tagVersion)
  throw new Error(`lucide-static ${tagVersion} must match lucide-react ${version}`);
const tags = JSON.parse(
  fs.readFileSync(path.join(root, 'node_modules/lucide-static/tags.json'), 'utf8'),
);
const aliases = new Map();
const names = [];
for (const file of fs
  .readdirSync(dir)
  .filter((entry) => entry.endsWith('.mjs'))
  .sort()) {
  const name = file.slice(0, -4);
  if (name === 'index') continue;
  const target = /export \{ default \} from '\.\/([a-z0-9-]+)\.mjs'/.exec(
    fs.readFileSync(path.join(dir, file), 'utf8'),
  )?.[1];
  if (target) aliases.set(target, [...(aliases.get(target) ?? []), name]);
  else names.push(name);
}
const icons = names.map((name) => [name, aliases.get(name) ?? [], tags[name] ?? []]);
fs.writeFileSync(
  path.join(root, 'src/cli/icon-index.json'),
  `${JSON.stringify({ lucide: version, icons })}\n`,
);
console.log(JSON.stringify({ icons: icons.length, aliases: [...aliases.values()].flat().length }));
