import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { CliError, projectPaths } from './paths';

// A delivery is the exact set of read tokens one complete read handed to a session; acknowledging
// it confirms those and nothing later. A snapshot is a captured list a later page or --detail read
// continues from. Both live beside the artifact's server state and end with the server instance
// that produced them, since a restart can renumber what a token or a page means.

const RECEIPT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export const EXPIRED = 'Review token expired; restart the read.';

interface Delivery {
  acknowledged?: boolean;
  artifact: string;
  createdAt: number;
  initialize: boolean;
  session: string;
  tokens: string[];
}

export interface Snapshot<T> {
  artifact: string;
  createdAt: number;
  instance: string;
  session: string;
  value: T;
}

function reviewDir(projectDir: string, artifact: string) {
  const { state } = projectPaths(projectDir);
  return path.join(state, artifact, 'review');
}

/**
 * The running server process: its pid and start time. A Hub rewrites server-info whenever a
 * project registers, so that file's age says nothing about a restart; the status endpoint does.
 */
export async function serverInstance(server: {
  call: (
    method: string,
    route: string,
  ) => Promise<{ status: number; json: Record<string, unknown> }>;
}): Promise<string> {
  const { status, json } = await server.call('GET', '/api/status');
  if (status < 200 || status >= 300 || typeof json.startedAt !== 'number')
    throw new CliError('The running artifacts server did not report its status; run start again.');
  return `${json.pid ?? ''}:${json.startedAt}`;
}

function write(file: string, value: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(value), { mode: 0o600 });
  fs.renameSync(temporary, file);
}

function read<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

function prune(dir: string) {
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  const oldest = Date.now() - MAX_AGE_MS;
  for (const name of names) {
    const file = path.join(dir, name);
    try {
      if (fs.statSync(file).mtimeMs < oldest) fs.rmSync(file, { force: true });
    } catch {
      // Another process may be pruning the same directory.
    }
  }
}

const expired = () =>
  new CliError(EXPIRED, {
    code: 'E_CURSOR_EXPIRED',
    nextStep: 'run the read again without --cursor or --snapshot',
  });

export function createDelivery(
  projectDir: string,
  artifact: string,
  session: string,
  tokens: string[],
  initialize: boolean,
) {
  const dir = path.join(reviewDir(projectDir, artifact), 'deliveries');
  prune(dir);
  const receipt = randomUUID();
  write(path.join(dir, `${receipt}.json`), {
    artifact,
    createdAt: Date.now(),
    initialize,
    session,
    tokens: [...new Set(tokens)],
  } satisfies Delivery);
  return receipt;
}

/** The delivery a receipt names, for this session; throws E_CURSOR_EXPIRED for anything else. */
export function deliveryFor(
  projectDir: string,
  artifact: string,
  session: string,
  receipt: string,
) {
  if (!RECEIPT.test(receipt)) throw expired();
  const file = path.join(reviewDir(projectDir, artifact), 'deliveries', `${receipt}.json`);
  const delivery = read<Delivery>(file);
  if (!delivery || delivery.artifact !== artifact || delivery.session !== session) throw expired();
  return {
    ...delivery,
    markAcknowledged: () => write(file, { ...delivery, acknowledged: true }),
  };
}

export function saveSnapshot<T>(
  projectDir: string,
  artifact: string,
  session: string,
  instance: string,
  value: T,
) {
  const dir = path.join(reviewDir(projectDir, artifact), 'snapshots');
  prune(dir);
  const id = randomUUID();
  write(path.join(dir, `${id}.json`), {
    artifact,
    createdAt: Date.now(),
    instance,
    session,
    value,
  } satisfies Snapshot<T>);
  return id;
}

export function readSnapshot<T>(
  projectDir: string,
  artifact: string,
  session: string,
  instance: string,
  id: string,
) {
  if (!RECEIPT.test(id)) throw expired();
  const snapshot = read<Snapshot<T>>(
    path.join(reviewDir(projectDir, artifact), 'snapshots', `${id}.json`),
  );
  if (
    !snapshot ||
    snapshot.artifact !== artifact ||
    snapshot.session !== session ||
    snapshot.instance !== instance
  )
    throw expired();
  return snapshot.value;
}

// The last document version a session acknowledged through `changes ack`; later reads start there.
const seenFile = (projectDir: string, artifact: string, session: string) =>
  path.join(
    reviewDir(projectDir, artifact),
    'changes-seen',
    `${createHash('sha256').update(session).digest('hex').slice(0, 32)}.json`,
  );

export function seenVersion(projectDir: string, artifact: string, session: string): string | null {
  const seen = read<{ session: string; version: string }>(seenFile(projectDir, artifact, session));
  return seen?.session === session && typeof seen.version === 'string' ? seen.version : null;
}

export function saveSeenVersion(
  projectDir: string,
  artifact: string,
  session: string,
  version: string,
) {
  write(seenFile(projectDir, artifact, session), { session, version });
}
