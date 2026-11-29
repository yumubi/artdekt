import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { resolveArtifactDir } from '../server/artifacts';
import type { CommandSpec } from './command';
import { CliError, projectPaths } from './paths';

const FILE = '.artdekt/modules.json';
const ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const MAX_TAGS = 3;
const ARTIFACT = /^(?:document|artboard|html|whiteboard|slides|storyboard)\/[a-z0-9][a-z0-9-]*$/;

export const MODULES_WRITING = `# Module vocabulary

Edit \`<project>/.artdekt/modules.json\`. A module is a lasting business area, such as billing or sharing, not a file, flag, task or ticket. Read the file immediately before edits and preserve unrelated modules and stable IDs.

\`\`\`json
{
  "version": 1,
  "modules": [
    {
      "id": "billing",
      "name": "Billing",
      "description": "Plans, quotas and invoices.",
      "paths": ["src/billing/**"],
      "aliases": []
    }
  ]
}
\`\`\`

Use readable lowercase IDs. Give modules descriptions and repository path globs so an agent can choose by the artifact's subject. Start from the repository's structure, docs and existing artifact titles; do not invent a business decision the human needs to make. A vocabulary normally has 5–15 lasting areas, rather than one module per current task.

\`modules\` lists current modules, counts and maintenance hints. \`modules --artifact <type>/<id> --set billing,sharing\` replaces that artifact's tags, at most 3; \`--set ""\` clears. Choose IDs from this file. A new subject may need different tags; a missing/retired ID needs retagging. The artifact directory must already exist.

Before adding a module, read counts and hints. Add only when no description fits and the area will outlive the task. Rename by changing name while keeping id. Merge B into A by removing B and adding B's ID to A.aliases. Split A into A1/A2 by adding A's old ID to both new aliases. Removing without an alias leaves a retired label on old artifacts. Never reuse or change an ID. Fix clear maintenance hints, leave business judgments to the human, and report edits to this vocabulary explicitly.

The CLI writes artifact tags to project configuration and preserves other settings. Do not edit server state to assign tags.`;

export interface Module {
  aliases: string[];
  description: string;
  id: string;
  name: string;
  paths: string[];
}

type Vocabulary =
  | { state: 'missing'; modules: [] }
  | { state: 'invalid'; modules: []; problem: string }
  | { state: 'ok'; modules: Module[] };

const strings = (value: unknown) =>
  value === undefined
    ? []
    : Array.isArray(value) && value.every((item) => typeof item === 'string')
      ? value
      : null;

/** The project's module vocabulary, checked: ids lowercase and unique, aliases never an id. */
export function readModules(project: string): Vocabulary {
  let raw: string;
  try {
    raw = fs.readFileSync(path.join(project, FILE), 'utf8');
  } catch {
    return { state: 'missing', modules: [] };
  }
  const invalid = (problem: string): Vocabulary => ({ state: 'invalid', modules: [], problem });
  let data: { modules?: unknown; version?: unknown };
  try {
    data = JSON.parse(raw);
  } catch {
    return invalid('not valid JSON');
  }
  if (!data || data.version !== 1 || !Array.isArray(data.modules))
    return invalid('expected {"version": 1, "modules": [...]}');
  const modules: Module[] = [];
  const taken = new Set<string>();
  for (const item of data.modules as Record<string, unknown>[]) {
    if (typeof item?.id !== 'string' || !ID.test(item.id))
      return invalid(
        `module id ${JSON.stringify(item?.id)} must be 1 to 40 lowercase letters, digits and dashes`,
      );
    if (taken.has(item.id)) return invalid(`module id "${item.id}" appears twice`);
    const aliases = strings(item.aliases);
    const paths = strings(item.paths);
    if (!aliases || !paths)
      return invalid(`module "${item.id}": aliases and paths must be lists of strings`);
    if (typeof item.name !== 'string' || !item.name.trim())
      return invalid(`module "${item.id}" needs a name`);
    for (const alias of aliases) {
      if (!ID.test(alias) || taken.has(alias))
        return invalid(`module "${item.id}": alias "${alias}" is invalid or already used`);
    }
    taken.add(item.id);
    for (const alias of aliases) taken.add(alias);
    modules.push({
      id: item.id,
      name: item.name,
      description: typeof item.description === 'string' ? item.description : '',
      paths,
      aliases,
    });
  }
  return { state: 'ok', modules };
}

const configFile = (project: string) => path.join(project, '.artdekt', 'config.json');

/** The project configuration; `strict` refuses a file it cannot read instead of starting over. */
function readConfig(project: string, strict = false): Record<string, any> {
  let text: string;
  try {
    text = fs.readFileSync(configFile(project), 'utf8');
  } catch {
    return { version: 1 };
  }
  try {
    const value = JSON.parse(text);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {
    // Reported below.
  }
  if (strict)
    throw new CliError(
      '.artdekt/config.json is not valid JSON; fix it before tagging, so its other settings are not lost',
    );
  return { version: 1 };
}

const LOCK_WAIT_MS = 5000;
const LOCK_STALE_MS = 10_000;

/** One tagging at a time per project, so two CLIs tagging at once both keep their tags. */
function withConfigLock<T>(project: string, work: () => T): T {
  const lock = `${configFile(project)}.lock`;
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    try {
      fs.writeFileSync(lock, String(process.pid), { flag: 'wx', mode: 0o600 });
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const age =
        Date.now() - (fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
      if (age > LOCK_STALE_MS) fs.rmSync(lock, { force: true });
      else if (Date.now() > deadline)
        throw new CliError('Another artdekt command is updating .artdekt/config.json; try again');
      else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  try {
    return work();
  } finally {
    fs.rmSync(lock, { force: true });
  }
}

function tagsOf(config: Record<string, any>) {
  const artifacts =
    config.artifacts && typeof config.artifacts === 'object' ? config.artifacts : {};
  const tags = new Map<string, string[] | undefined>();
  for (const [key, value] of Object.entries(artifacts as Record<string, { modules?: unknown }>))
    tags.set(
      key,
      Array.isArray(value?.modules)
        ? (value.modules.filter((id) => typeof id === 'string') as string[])
        : undefined,
    );
  return tags;
}

/** A check hint for this artifact's tags, or null: only once the project keeps a vocabulary. */
export function moduleHint(project: string, artifact: string): string | null {
  const vocabulary = readModules(project);
  if (vocabulary.state !== 'ok') return null;
  const tags = tagsOf(readConfig(project)).get(artifact);
  const command = `run artdekt modules --artifact ${artifact} --set <id>`;
  if (!tags?.length) return `no module: ${command}`;
  const known = new Set(vocabulary.modules.map(({ id }) => id));
  const retired = tags.find((id) => !known.has(id));
  return retired ? `retired module ${retired}: ${command}` : null;
}

function writeTags(project: string, artifact: string, ids: string[]) {
  withConfigLock(project, () => writeTagsLocked(project, artifact, ids));
}

function writeTagsLocked(project: string, artifact: string, ids: string[]) {
  const config = readConfig(project, true);
  const artifacts =
    config.artifacts && typeof config.artifacts === 'object' ? config.artifacts : {};
  const next = {
    ...config,
    artifacts: { ...artifacts, [artifact]: { ...artifacts[artifact], modules: ids } },
  };
  const file = configFile(project);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const staged = `${file}.${randomUUID()}.tmp`;
  fs.writeFileSync(staged, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(staged, file);
}

export const modulesCommand: CommandSpec = {
  name: 'modules',
  summary: "List the project's business modules, or set the modules an artifact serves",
  usage: ['[--artifact <type>/<id>]', '--artifact <type>/<id> --set <id>[,<id>...]'],
  details: MODULES_WRITING,
  options: {
    artifact: { type: 'string', value: '<type>/<id>', help: 'The artifact to show or tag' },
    set: {
      type: 'string',
      value: '<id>[,<id>...]',
      help: 'Replace the artifact’s modules with these ids',
    },
  },
  run({ values, projectDir }, emit) {
    const { project, root } = projectPaths(projectDir);
    const artifact = values.artifact as string | undefined;
    if (artifact !== undefined && !ARTIFACT.test(artifact))
      throw new CliError('--artifact must be <type>/<id>');
    if (values.set !== undefined && !artifact)
      throw new CliError('--set needs --artifact <type>/<id>');
    const vocabulary = readModules(project);
    if (values.set !== undefined) {
      if (vocabulary.state === 'invalid')
        throw new CliError(`${FILE} is invalid: ${vocabulary.problem}`);
      const [type, id] = artifact!.split('/') as [string, string];
      if (!resolveArtifactDir(root, type, id)) throw new CliError(`No such artifact: ${artifact}`);
      const requested = String(values.set)
        .split(',')
        .map((item) => item.trim())
        .filter(Boolean);
      const resolved: string[] = [];
      for (const item of requested) {
        const found = vocabulary.modules.find(
          ({ id: own, aliases }) => own === item || aliases.includes(item),
        );
        if (!found)
          throw new CliError(
            `Unknown module: ${item}. Choose from: ${vocabulary.modules.map(({ id: own }) => own).join(', ') || 'none'}.`,
          );
        if (!resolved.includes(found.id)) resolved.push(found.id);
      }
      if (resolved.length > MAX_TAGS) throw new CliError(`--set takes at most ${MAX_TAGS} modules`);
      resolved.sort();
      writeTags(project, artifact!, resolved);
      emit({ type: 'modules-set', artifact, modules: resolved });
      return 0;
    }
    const tags = tagsOf(readConfig(project));
    const counts = new Map<string, number>();
    for (const ids of tags.values())
      for (const id of ids ?? []) counts.set(id, (counts.get(id) ?? 0) + 1);
    const known = new Set(vocabulary.modules.map(({ id }) => id));
    const hints = [...tags]
      .flatMap(([key, ids]) =>
        (ids ?? [])
          .filter((id) => !known.has(id))
          .map((id) => `${key} carries retired module ${id}: retag it`),
      )
      .filter(() => vocabulary.state === 'ok');
    emit({
      type: 'modules',
      file: FILE,
      state: vocabulary.state,
      ...(vocabulary.state === 'invalid' ? { problem: vocabulary.problem } : {}),
      ...(artifact ? { artifact, current: tags.get(artifact) ?? null } : {}),
      modules: vocabulary.modules.map((module) => ({
        ...module,
        count: counts.get(module.id) ?? 0,
      })),
      counts: 'local',
      hints,
      project,
      write: path.join(project, FILE),
      ...(vocabulary.state === 'ok' ? {} : { writing: MODULES_WRITING }),
    });
    return 0;
  },
  view: (value) =>
    value.type === 'modules' ? { items: (value.modules as Record<string, unknown>[]) ?? [] } : null,
  text(value) {
    if (value.type === 'modules-set') {
      const ids = value.modules as string[];
      return `Modules: SET · ${value.artifact} · ${ids.length ? ids.join(', ') : 'cleared'}`;
    }
    if (value.type !== 'modules') return null;
    const modules = value.modules as (Module & { count: number })[];
    const where = value.artifact ? `${value.artifact} · ` : '';
    const head =
      value.state === 'missing'
        ? `Modules: MISSING · ${where}no vocabulary: create ${FILE}`
        : value.state === 'invalid'
          ? `Modules: INVALID · ${where}invalid: ${value.problem}`
          : `Modules: ${where}${modules.length} · ${FILE} · counts from this checkout only`;
    const current = value.artifact
      ? [
          `Current: ${(value.current as string[] | null)?.length ? (value.current as string[]).join(', ') : value.current ? 'none' : 'never tagged'}`,
        ]
      : [];
    const lines = modules.map(({ id, count, name, description, paths }) =>
      [
        '  ' + id,
        String(count),
        name,
        ...(description ? [description] : []),
        ...(paths.length ? [paths.join(', ')] : []),
      ].join(' · '),
    );
    const hints = (value.hints as string[]).map((hint) => `hint: ${hint}`);
    return [
      head,
      ...current,
      ...lines,
      ...hints,
      ...(value.writing
        ? [
            'Writing:',
            ...String(value.writing)
              .split('\n')
              .map((line) => `  ${line}`),
          ]
        : []),
    ].join('\n');
  },
};
