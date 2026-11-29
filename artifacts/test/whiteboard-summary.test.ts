import fs from 'node:fs';
import path from 'node:path';

import { expect, test } from 'vitest';

import { sceneLines, sceneVersion, summarizeWhiteboard } from '../src/shared/whiteboard-summary';

const sample = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, 'fixtures/whiteboard-flow.excalidraw'), 'utf8'),
);

test('a page reads as frames with their elements, elements outside frames, and arrows', () => {
  const authors = Object.fromEntries(
    ['a', 'b', 'loose', 'arr'].map((id) => [id, { author: 'agent' as const }]),
  );
  const summary = summarizeWhiteboard(sample.elements, authors);
  expect(sceneLines(summary)).toEqual([
    'frame f1 "登录流程" (2)',
    '  a rectangle "客户端" · agent',
    '  b rectangle "Hub" · agent',
    'not in a frame (1)',
    '  loose rectangle "外部服务" · agent',
    'arrows (1)',
    '  a → b · agent',
  ]);
  expect(sceneVersion(sample.elements)).toBe(8);
  expect(sceneLines(summarizeWhiteboard(sample.elements, {}, 'f1'))).toEqual([
    'frame f1 "登录流程" (2)',
    '  a rectangle "客户端" · unknown',
    '  b rectangle "Hub" · unknown',
    'arrows (1)',
    '  a → b · unknown',
  ]);
});

test('broken elements are listed without failing the read', () => {
  const summary = summarizeWhiteboard(
    [
      { id: 'x', type: 'arrow', startBinding: { elementId: 'gone' } },
      { id: 't', type: 'text', text: 'orphan', containerId: 'missing' },
      { id: 'd', type: 'rectangle', isDeleted: true },
      { type: 'rectangle' },
      { id: 'h', type: 'rectangle' },
    ],
    { h: { author: 'agent', editedBy: 'human' } },
  );
  expect(sceneLines(summary)).toEqual([
    'not in a frame (2)',
    '  t text "orphan" · unknown',
    '  h rectangle · agent, edited by human',
    'arrows (1)',
    '  gone → ? · unknown',
  ]);
});
