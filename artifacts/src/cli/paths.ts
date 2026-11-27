import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface ProjectPaths {
  agent: string;
  info: string;
  lock: string;
  log: string;
  owners: string;
  pid: string;
  project: string;
  root: string;
  serverId: string;
  state: string;
  stopped: string;
  version: string;
}

export class CliError extends Error {
  constructor(
    message: string,
    readonly fields: Record<string, unknown> = {},
    readonly code = 1,
  ) {
    super(message);
  }
}

// Launchers before this release ship hooks that read the given directory, so only a launcher that says so gets resolution.
const resolvesRoot = () =>
  !process.env.ARTDEKT_ARTIFACTS_COMMAND || process.env.ARTDEKT_ARTIFACTS_RESOLVE_ROOT === '1';

function projectRoot(dir: string) {
  let home = '';
  try {
    home = fs.realpathSync(os.homedir());
  } catch {}
  const chain: string[] = [];
  for (let current = dir; ; current = path.dirname(current)) {
    chain.push(current);
    if (fs.existsSync(path.join(current, '.git')) && (current !== home || dir === home)) break;
    if (path.dirname(current) === current) return dir;
  }
  return (
    chain.find((candidate) => fs.existsSync(path.join(candidate, '.artdekt', 'artifacts'))) ??
    chain.at(-1)!
  );
}

export function projectPaths(dir: string): ProjectPaths {
  let project: string;
  try {
    project = fs.realpathSync(path.resolve(dir));
    if (!fs.statSync(project).isDirectory()) throw new Error('Not a directory');
  } catch {
    throw new CliError(`Project directory not found: ${dir}`);
  }
  if (resolvesRoot()) project = projectRoot(project);
  const root = path.join(project, '.artdekt', 'artifacts');
  const state = path.join(root, '.state');
  return {
    project,
    root,
    state,
    pid: path.join(state, 'server.pid'),
    log: path.join(state, 'server.log'),
    serverId: path.join(state, 'server-instance-id'),
    info: path.join(state, 'server-info'),
    version: path.join(state, 'server-version'),
    owners: path.join(state, 'owners'),
    agent: path.join(state, 'agent'),
    stopped: path.join(state, 'server-stopped'),
    lock: path.join(state, 'start.lock'),
  };
}

// The skill runs the CLI through its launcher, so `artdekt` is not on its PATH.
export const invocation = () => process.env.ARTDEKT_ARTIFACTS_COMMAND || 'artdekt';

export const ARTIFACT_PATTERN = /^(artboard|document|html|slides|storyboard|whiteboard)\/[a-z0-9][a-z0-9-]*$/;
export const ARTIFACT_ERROR =
  '--artifact must be <type>/<id>: type artboard, document, html, slides, storyboard or whiteboard, id of lowercase letters, digits and hyphens';
