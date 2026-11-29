import fs from 'node:fs';
import path from 'node:path';

import { CliError } from './paths';
import {
  applyLocalFiles,
  authenticatedRequest,
  backupHome,
  bindingFor,
  filesHash,
  localFiles,
  type RemoteArtifact,
  type RemoteBinding,
  remoteTarget,
  saveRevision,
  targetRoute,
  validateFiles,
  withArtifactLock,
} from './remote-core';
import type { Emit } from './start';

export const permissionError = (status: number, json: Record<string, any>) =>
  new CliError(typeof json.error === 'string' ? json.error : `Remote API returned HTTP ${status}`);

export const validSnapshot = (
  artifact: string,
  value: Record<string, any>,
): value is RemoteArtifact => {
  if (
    !(value.revision === null || typeof value.revision === 'string') ||
    !value.files ||
    typeof value.files !== 'object'
  )
    return false;
  try {
    validateFiles(artifact, value.files as Record<string, string>);
    if (!artifact.startsWith('slides/') && !artifact.startsWith('storyboard/')) return true;
    const empty = Object.keys(value.files).length === 0;
    return value.revision === null ? empty : !empty && /^sha256:[a-f0-9]{64}$/.test(value.revision);
  } catch {
    return false;
  }
};

/** What a pull did, or would do, to one artifact. */
export type PullStatus =
  | 'created'
  | 'updated'
  | 'bound'
  | 'up_to_date'
  | 'local_ahead'
  | 'conflict'
  | 'name_clash'
  | 'failed';
export const PULL_STATUSES: PullStatus[] = [
  'created',
  'updated',
  'bound',
  'up_to_date',
  'local_ahead',
  'conflict',
  'name_clash',
  'failed',
];

export interface PullResult {
  /** The local artifact. */
  artifact: string;
  backup?: string;
  error?: string;
  /** The Hub project it comes from, when that is not the linked one. */
  projectId?: string;
  /** The Hub artifact, when its id differs from the local one. */
  source?: string;
  status: PullStatus;
}

export interface PullOptions {
  /** One artifact; without it (and without a link), every artifact of the project. */
  artifact?: string;
  /** With one target: the local id to pull it under. */
  as?: string;
  dryRun: boolean;
  force: boolean;
  /** A Hub link to one artifact. */
  link?: string;
  /** Another Hub project, by id or name; its artifacts keep pushing there. */
  project?: string;
}

interface Target {
  local: string;
  projectId: string;
  remote: string;
}

/** The Hub project's artifacts, each with the local artifact it lands in. */
async function listTargets(dir: string, binding: RemoteBinding, projectId: string) {
  const result = await authenticatedRequest(
    dir,
    `/api/remote/projects/${encodeURIComponent(projectId)}/artifacts`,
  );
  if (result.status === 404 && !Array.isArray(result.json.artifacts))
    throw new CliError(
      'This Hub cannot list a project; update it, or pull one artifact with --artifact <type>/<id>',
    );
  if (result.status !== 200 || !Array.isArray(result.json.artifacts))
    throw permissionError(result.status, result.json);
  // An artifact pulled earlier under another id stays there.
  const placed = new Map(
    Object.keys(binding.revisions).map((local) => {
      const target = remoteTarget(binding, local);
      return [`${target.projectId} ${target.artifact}`, local];
    }),
  );
  return (result.json.artifacts as { artifact: string; url?: unknown }[])
    .filter((entry) => typeof entry?.artifact === 'string')
    .map(({ artifact, url }) => ({
      local: placed.get(`${projectId} ${artifact}`) ?? artifact,
      projectId,
      remote: artifact,
      url: typeof url === 'string' ? url : null,
    }));
}

/** The Hub project `wanted` names, by id or by name, among those this device may read. */
async function resolveProject(dir: string, wanted: string | undefined, linked: string) {
  const response = await authenticatedRequest(dir, '/api/remote/projects').catch(() => null);
  const projects = Array.isArray(response?.json.projects)
    ? (response!.json.projects as { id: string; name: string }[])
    : [];
  if (wanted === undefined) {
    // The Hub answers a project this device may no longer read like a route it lacks.
    if (response?.status === 200 && !projects.some((entry) => entry.id === linked))
      throw new CliError(
        `This device can no longer read project ${linked}; run artdekt link again, or ask the Hub owner to grant it`,
      );
    return { id: linked, name: projects.find((entry) => entry.id === linked)?.name };
  }
  if (!response || response.status !== 200)
    throw permissionError(response?.status ?? 0, response?.json ?? {});
  const byId = projects.find((entry) => entry.id === wanted);
  if (byId) return byId;
  const named = projects.filter((entry) => entry.name === wanted);
  if (named.length > 1)
    throw new CliError(
      `Two or more projects are named ${wanted}: ${named.map((entry) => entry.id).join(', ')}; pass --project <id>`,
    );
  if (named.length === 1) return named[0]!;
  throw new CliError(
    `This device has no access to project ${wanted}; projects: ${projects.map((entry) => `${entry.name} (${entry.id})`).join(', ') || 'none'}`,
  );
}

const AS_ID = /^[a-z0-9][a-z0-9-]*$/;

function backupOf(artifact: string, files: Record<string, string>) {
  const backup = path.join(
    backupHome(),
    `${Date.now()}-${process.pid}-${artifact.replace('/', '-')}.json`,
  );
  fs.writeFileSync(backup, JSON.stringify({ artifact, files }), { flag: 'wx', mode: 0o600 });
  return backup;
}

async function pullOne(
  dir: string,
  binding: RemoteBinding,
  target: Target,
  options: PullOptions,
): Promise<PullResult> {
  const where = {
    ...(target.remote !== target.local ? { source: target.remote } : {}),
    ...(target.projectId !== binding.projectId ? { projectId: target.projectId } : {}),
  };
  const result = (status: PullStatus, extra: Partial<PullResult> = {}): PullResult => ({
    artifact: target.local,
    ...where,
    status,
    ...extra,
  });
  try {
    return await withArtifactLock(dir, target.local, async () => {
      const response = await authenticatedRequest(
        dir,
        targetRoute(target.projectId, target.remote),
      );
      if (response.status !== 200) throw permissionError(response.status, response.json);
      if (!validSnapshot(target.remote, response.json))
        throw new CliError('Remote returned an invalid artifact snapshot');
      const remote = response.json;
      if (remote.revision === null) throw new CliError(`${target.remote} does not exist remotely`);
      const files = localFiles(dir, target.local);
      const localHash = filesHash(files);
      const exists = Object.keys(files).length > 0;
      const current = bindingFor(dir).binding;
      const synced = current.revisions[target.local];
      // Bound to a different artifact on the Hub (another project, or another id): that is
      // something else in this directory, not an older copy of this one.
      const bound = remoteTarget(current, target.local);
      const elsewhere =
        synced !== undefined &&
        (bound.projectId !== target.projectId || bound.artifact !== target.remote);
      const edited = exists && (!synced || synced.local !== localHash);
      let status: PullStatus;
      if (!exists) status = 'created';
      else if (elsewhere) status = 'name_clash';
      else if (!synced) status = localHash === filesHash(remote.files) ? 'bound' : 'name_clash';
      else if (synced.remote === remote.revision)
        // Unedited but not the Hub's bytes: a push whose local refresh did not finish.
        status = edited
          ? 'local_ahead'
          : synced.local === filesHash(remote.files)
            ? 'up_to_date'
            : 'updated';
      else status = edited ? 'conflict' : 'updated';
      const forced = options.force && (status === 'conflict' || status === 'name_clash');
      if (forced) status = 'updated';
      const writes = status === 'created' || status === 'updated' || status === 'bound';
      if (options.dryRun || !writes) return result(status);
      const now = bindingFor(dir).binding;
      if (now.origin !== binding.origin || now.projectId !== binding.projectId)
        throw new CliError('Project binding changed during pull; no local files were replaced');
      const backup = forced ? backupOf(target.local, files) : undefined;
      if (status !== 'bound') applyLocalFiles(dir, target.local, remote.files, localHash);
      saveRevision(dir, target.local, remote.revision, filesHash(remote.files), binding, {
        source: target.remote,
        projectId: target.projectId,
      });
      return result(status, backup ? { backup } : {});
    });
  } catch (error) {
    return result('failed', { error: error instanceof Error ? error.message : String(error) });
  }
}

/**
 * Pull the linked project's artifacts, or one of them, giving each a status that says what to
 * do next. Exit 0 when nothing waits; 2 when a conflict or name clash waits for a person; 5 when
 * a download or write failed (the others still went on).
 */
export async function pullArtifacts(dir: string, options: PullOptions, emit: Emit) {
  if (options.as !== undefined) {
    if (Boolean(options.artifact) === Boolean(options.link))
      throw new CliError('--as needs one target: --artifact <type>/<id> or a Hub link');
    if (!AS_ID.test(options.as))
      throw new CliError('--as must be lowercase letters, digits and hyphens');
  }
  if (options.artifact && options.link)
    throw new CliError('Give either --artifact or a link, not both');
  const { binding } = bindingFor(dir);
  const project = await resolveProject(dir, options.project, binding.projectId);
  const projectId = project.id;
  let targets: Target[];
  if (options.link) {
    let link: URL;
    try {
      link = new URL(options.link);
    } catch {
      throw new CliError(`Not a Hub link: ${options.link}`);
    }
    if (link.origin !== new URL(binding.origin).origin)
      throw new CliError(`This link is not on the linked Hub ${binding.origin}`);
    const found = (await listTargets(dir, binding, projectId)).find(
      (entry) => entry.url !== null && new URL(entry.url).pathname === link.pathname,
    );
    if (!found)
      throw new CliError(`No artifact of project ${project.name ?? projectId} has this link`);
    targets = [found];
  } else if (options.artifact) {
    const bound = remoteTarget(binding, options.artifact);
    targets = [
      options.project === undefined
        ? { local: options.artifact, projectId: bound.projectId, remote: bound.artifact }
        : { local: options.artifact, projectId, remote: options.artifact },
    ];
  } else targets = await listTargets(dir, binding, projectId);
  if (options.as !== undefined)
    targets = targets.map((target) => ({
      ...target,
      local: `${target.remote.split('/')[0]}/${options.as}`,
    }));
  const results: PullResult[] = [];
  for (const target of targets) results.push(await pullOne(dir, binding, target, options));
  const name = project.name;
  emit({
    type: 'remote-pull',
    project: projectId,
    ...(name ? { projectName: name } : {}),
    dryRun: options.dryRun,
    results,
  });
  if (results.some((entry) => entry.status === 'failed')) return 5;
  if (results.some((entry) => entry.status === 'conflict' || entry.status === 'name_clash'))
    return 2;
  return 0;
}

const HINTS: Partial<Record<PullStatus, (artifact: string) => string>> = {
  local_ahead: (artifact) => `edited here; push it: artdekt push --artifact ${artifact}`,
  conflict: (artifact) =>
    `edited here and changed on the Hub; compare with get, then pull --artifact ${artifact} --force`,
  name_clash: () =>
    'the directory holds something else; pull it under another id with --as <id>, or replace it with --force',
};

export function pullText(value: Record<string, unknown>) {
  const results = value.results as PullResult[];
  const counts = PULL_STATUSES.flatMap((status) => {
    const count = results.filter((entry) => entry.status === status).length;
    return count ? [`${count} ${status}`] : [];
  });
  const from = (value.projectName as string | undefined) ?? (value.project as string);
  const head = `Pull${value.dryRun ? ' (dry run, nothing written)' : ''}: ${results.length} artifact${results.length === 1 ? '' : 's'} from ${from}${counts.length ? ` · ${counts.join(' · ')}` : ''}`;
  const lines = results.map((entry) => {
    const project =
      entry.projectId && entry.projectId === value.project && value.projectName
        ? (value.projectName as string)
        : entry.projectId;
    const origin =
      entry.source || entry.projectId
        ? ` (from ${project ? `${project} ` : ''}${entry.source ?? entry.artifact})`
        : '';
    const note =
      entry.status === 'failed'
        ? entry.error
        : entry.backup
          ? `local copy: ${entry.backup}`
          : HINTS[entry.status]?.(entry.artifact);
    return `  ${entry.status.padEnd(11)} ${entry.artifact}${origin}${note ? ` · ${note}` : ''}`;
  });
  return [head, ...lines].join('\n');
}
