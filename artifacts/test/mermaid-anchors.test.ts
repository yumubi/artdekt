import { expect, test } from 'vitest';

import { diagramAnchor, diagramTargets, parseEdgeRef } from '../src/shared/mermaid-anchors';

const flow =
  'flowchart LR\n  A[开始] --> B{判断}\n  B -->|是| C((完成))\n  B -.-> C\n  C --- D & E';

test('a flowchart lists its node ids and its edges in source order', () => {
  expect(diagramTargets(flow)).toEqual({
    nodes: ['A', 'B', 'C', 'D', 'E'],
    edges: [
      { from: 'A', to: 'B' },
      { from: 'B', to: 'C' },
      { from: 'B', to: 'C' },
      { from: 'C', to: 'D' },
      { from: 'C', to: 'E' },
    ],
  });
});

test('a sequence diagram addresses participants and messages', () => {
  const seq = 'sequenceDiagram\n  participant C as 客户端\n  C->>S: ack(41)\n  S-->>C: ok';
  expect(diagramTargets(seq)).toEqual({
    nodes: ['C', 'S'],
    edges: [
      { from: 'C', to: 'S' },
      { from: 'S', to: 'C' },
    ],
  });
});

test('an edge ref counts repeats from #1 and stores a 0-based index', () => {
  expect(parseEdgeRef('B->C')).toEqual({ from: 'B', to: 'C', index: 0 });
  expect(parseEdgeRef('B -> C #2')).toEqual({ from: 'B', to: 'C', index: 1 });
  expect(parseEdgeRef('B')).toBeNull();
  expect(diagramAnchor(flow, { edge: parseEdgeRef('B->C#2')! })).toEqual({
    kind: 'edge',
    from: 'B',
    to: 'C',
    index: 1,
  });
});

test('a missing node or edge is refused with the ones that exist', () => {
  expect(() => diagramAnchor(flow, { node: 'Z' })).toThrow(/no node Z.*A, B, C, D, E/);
  expect(() => diagramAnchor(flow, { edge: parseEdgeRef('B->C#3')! })).toThrow(
    /no edge B -> C #3.*A -> B, B -> C #1, B -> C #2/,
  );
  expect(() => diagramAnchor('pie\n  "a": 1', { node: 'a' })).toThrow(/flowchart.*sequenceDiagram/);
});

test('links written without spaces, with dots or with text inside them still split into nodes and edges', () => {
  const targets = (body: string) => diagramTargets(`flowchart LR\n  ${body}`);
  expect(targets('A-->B')).toEqual({ nodes: ['A', 'B'], edges: [{ from: 'A', to: 'B' }] });
  expect(targets('A-->B-->C')!.edges).toEqual([
    { from: 'A', to: 'B' },
    { from: 'B', to: 'C' },
  ]);
  expect(targets('A-.->B')!.edges).toEqual([{ from: 'A', to: 'B' }]);
  expect(targets('A1-- text -->B1')).toEqual({
    nodes: ['A1', 'B1'],
    edges: [{ from: 'A1', to: 'B1' }],
  });
  expect(targets('A -- yes --> B')).toEqual({ nodes: ['A', 'B'], edges: [{ from: 'A', to: 'B' }] });
  expect(targets('A == yes ==> B')).toEqual({ nodes: ['A', 'B'], edges: [{ from: 'A', to: 'B' }] });
  expect(targets('A["has ] bracket"] --> B')!.edges).toEqual([{ from: 'A', to: 'B' }]);
  expect(targets('A@{ shape: rect } --> B')!.edges).toEqual([{ from: 'A', to: 'B' }]);
  expect(targets('my-node --> other.node')).toEqual({
    nodes: ['my-node', 'other.node'],
    edges: [{ from: 'my-node', to: 'other.node' }],
  });
});

test('an edge ref accepts --> as well as ->', () => {
  expect(parseEdgeRef('A-->B')).toEqual({ from: 'A', to: 'B', index: 0 });
});
