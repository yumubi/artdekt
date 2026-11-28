import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, expect, test } from 'vitest';

import { documentWriterOf, recordDocumentWrite } from '../src/server/document-writers';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'artdekt-writers-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

test('names the agent that wrote exactly this text', () => {
  recordDocumentWrite(dir, '<doc><p>one</p></doc>', 'Pi');
  recordDocumentWrite(dir, '<doc><p>two</p></doc>', 'Codex');
  expect(documentWriterOf(dir, '<doc><p>one</p></doc>')).toBe('Pi');
  expect(documentWriterOf(dir, '<doc><p>two</p></doc>')).toBe('Codex');
  expect(documentWriterOf(dir, '<doc><p>three</p></doc>')).toBeUndefined();
});

test('keeps only the most recent writes', () => {
  for (let i = 0; i < 40; i++) recordDocumentWrite(dir, `<doc><p>${i}</p></doc>`, `agent ${i}`);
  expect(documentWriterOf(dir, '<doc><p>0</p></doc>')).toBeUndefined();
  expect(documentWriterOf(dir, '<doc><p>39</p></doc>')).toBe('agent 39');
});

test('an unreadable record names nobody', () => {
  fs.writeFileSync(path.join(dir, 'agent-writes.json'), '{not json');
  expect(documentWriterOf(dir, '<doc></doc>')).toBeUndefined();
});
