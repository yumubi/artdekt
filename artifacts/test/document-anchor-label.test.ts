// @vitest-environment happy-dom
import { expect, test } from 'vitest';

import { anchorLabel } from '../src/viewer/document/anchor';

test('a comment on a Mermaid node or edge is labelled with where it points', () => {
  expect(anchorLabel({ blockId: 'm', quote: '', diagram: { kind: 'node', id: 'B' } })).toBe(
    'Node B',
  );
  expect(
    anchorLabel({
      blockId: 'm',
      quote: '',
      diagram: { kind: 'edge', from: 'A', to: 'B', index: 1 },
    }),
  ).toBe('A → B #2');
  expect(anchorLabel({ blockId: 'm', quote: '' })).toBe('Whole block');
});

test('a waived unverified item is labelled as waived', () => {
  expect(anchorLabel({ blockId: 'gap-1', quote: '', verdict: 'waived' })).toBe('Waived');
});
