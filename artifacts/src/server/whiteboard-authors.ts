import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export type WhiteboardAuthor = 'human' | 'agent' | 'unknown';
/** Who added an element, and who changed it last when that was the other side. */
export interface ElementAuthor {
  author: WhiteboardAuthor;
  editedBy?: WhiteboardAuthor;
}

interface Record {
  pages: { [page: string]: { [id: string]: ElementAuthor & { hash: string } } };
  version: 1;
}

// Excalidraw rewrites these itself, also when nothing visible changed: version stamps, the
// fractional drawing order, bound elements derived from the other side of a binding.
const VOLATILE = new Set([
  'version',
  'versionNonce',
  'updated',
  'seed',
  'index',
  'boundElements',
  'lastCommittedPoint',
]);
// A text element's size and baseline are measured from its font when the page loads it.
const MEASURED = new Set(['width', 'height', 'baseline', 'lineHeight', 'autoResize']);

const fileOf = (stateDir: string, id: string) =>
  path.join(stateDir, 'whiteboard', id, 'authors.json');

function hashOf(element: { [key: string]: unknown }) {
  const kept = Object.fromEntries(
    Object.entries(element)
      // A field the page adds as null is the same as one left out.
      .filter(
        ([key, value]) =>
          value !== null &&
          value !== undefined &&
          !VOLATILE.has(key) &&
          !(element.type === 'text' && MEASURED.has(key)),
      )
      .sort(([a], [b]) => a.localeCompare(b)),
  );
  return createHash('sha256').update(JSON.stringify(kept)).digest('hex').slice(0, 16);
}

function read(stateDir: string, id: string): Record {
  try {
    const value = JSON.parse(fs.readFileSync(fileOf(stateDir, id), 'utf8'));
    if (value?.version === 1 && value.pages && typeof value.pages === 'object') return value;
  } catch {
    // A missing or broken record starts over.
  }
  return { version: 1, pages: {} };
}

export const hasWhiteboardAuthors = (stateDir: string, id: string, page: string) =>
  read(stateDir, id).pages[page] !== undefined;

/**
 * Record one save of a page. `baseline` marks what was already there as unknown; `human` is a
 * save from the page; `agent` is a file written outside the page. An element whose content did
 * not change keeps its record, so the watcher seeing the page's own save attributes nothing.
 */
export function recordWhiteboardAuthors(
  stateDir: string,
  id: string,
  page: string,
  elements: readonly { [key: string]: unknown }[],
  source: 'human' | 'agent' | 'baseline',
) {
  const record = read(stateDir, id);
  const before = record.pages[page] ?? {};
  const after: Record['pages'][string] = {};
  let changed = record.pages[page] === undefined;
  for (const element of elements) {
    if (typeof element.id !== 'string' || element.isDeleted === true) continue;
    const hash = hashOf(element);
    const known = before[element.id];
    if (!known) {
      after[element.id] = { author: source === 'baseline' ? 'unknown' : source, hash };
      changed = true;
    } else if (known.hash !== hash && source !== 'baseline') {
      const { editedBy: _previous, ...rest } = known;
      after[element.id] = {
        ...rest,
        hash,
        ...(known.author === source ? {} : { editedBy: source }),
      };
      changed = true;
    } else after[element.id] = known;
  }
  if (Object.keys(before).some((key) => !after[key])) changed = true;
  if (!changed) return;
  record.pages[page] = after;
  const file = fileOf(stateDir, id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const staged = `${file}.${randomUUID()}.tmp`;
  fs.writeFileSync(staged, JSON.stringify(record), { mode: 0o600 });
  fs.renameSync(staged, file);
}

export function readWhiteboardAuthors(
  stateDir: string,
  id: string,
  page: string,
): { [id: string]: ElementAuthor } {
  const entries = read(stateDir, id).pages[page] ?? {};
  return Object.fromEntries(
    Object.entries(entries).map(([key, { hash: _hash, ...author }]) => [key, author]),
  );
}

/** Record every page of a whiteboard as it is on disk; pages that cannot be read are skipped. */
export function recordWhiteboardFromDisk(
  stateDir: string,
  id: string,
  pages: { id: string }[],
  readPage: (page: string) => { elements: readonly { [key: string]: unknown }[] },
  source: 'agent' | 'baseline',
) {
  for (const page of pages) {
    if (source === 'baseline' && hasWhiteboardAuthors(stateDir, id, page.id)) continue;
    try {
      recordWhiteboardAuthors(stateDir, id, page.id, readPage(page.id).elements, source);
    } catch {
      // A page being written or broken is recorded on its next change.
    }
  }
}
