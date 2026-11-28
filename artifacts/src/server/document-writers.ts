import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// write-document leaves "this exact text came from this agent" here, so the server can name the
// caller instead of whichever agent last registered for the document.
const FILE = 'agent-writes.json';
const LIMIT = 20;

interface Write {
  agent: string;
  at: number;
  sha256: string;
}

const digest = (text: string) => createHash('sha256').update(text).digest('hex');

function readWrites(stateDir: string): Write[] {
  try {
    const writes = JSON.parse(fs.readFileSync(path.join(stateDir, FILE), 'utf8')).writes;
    return Array.isArray(writes)
      ? writes.filter(
          (write): write is Write =>
            typeof write?.agent === 'string' && typeof write.sha256 === 'string',
        )
      : [];
  } catch {
    return [];
  }
}

export function recordDocumentWrite(stateDir: string, text: string, agent: string) {
  const sha256 = digest(text);
  const writes = [
    ...readWrites(stateDir).filter((write) => write.sha256 !== sha256),
    { sha256, agent, at: Date.now() },
  ].slice(-LIMIT);
  fs.mkdirSync(stateDir, { recursive: true });
  const target = path.join(stateDir, FILE);
  const temporary = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, `${JSON.stringify({ writes })}\n`);
  fs.renameSync(temporary, target);
}

export function documentWriterOf(stateDir: string, text: string): string | undefined {
  const sha256 = digest(text);
  return readWrites(stateDir)
    .filter((write) => write.sha256 === sha256)
    .at(-1)?.agent;
}
