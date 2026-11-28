/** Where on a Mermaid block a document comment points: one node, or the nth edge between two nodes. */
export type DiagramAnchor =
  { kind: 'node'; id: string } | { kind: 'edge'; from: string; to: string; index: number };

export interface DiagramTargets {
  edges: { from: string; to: string }[];
  nodes: string[];
}

// A node id may hold - and . between its characters, but never where a link symbol starts.
const ID = /^[\p{L}\p{N}_](?:[\p{L}\p{N}_]|[.-](?=[\p{L}\p{N}_]))*/u;
// A link with its text inside it: -- yes -->, == yes ==>, -. yes .->.
const TEXT_LINK = /^\s*<?(?:--|==|-\.)(?![->=.])[^|]+?(?:-{2,}[->ox]|={2,}[=>]|\.-+>)\s*/;
// Flowchart links: -->, ---, -.->, ==>, --o, --x, <-->, ~~~, with an optional |label| after them.
const LINK = /^\s*<?(?:-{2,}|={2,}|-\.+-?|~{3,})[->ox]?\s*(?:\|[^|]*\|)?\s*/;
// Sequence messages: ->, ->>, -->, -->>, -x, --x, -), --).
const MESSAGE = /^\s*(\S+?)\s*-{1,2}(?:>>|[>x)])\s*(?:[+-]\s*)?([^:\s]+)\s*:/;

function skipShape(text: string): string {
  // Mermaid 11 shapes: A@{ shape: rect }.
  if (text.startsWith('@{')) {
    const end = text.indexOf('}');
    return end === -1 ? '' : text.slice(end + 1);
  }
  const open = text[0];
  const close = { '[': ']', '(': ')', '{': '}', '>': ']' }[open ?? ''];
  if (!close) return text;
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    // A quoted label may hold brackets of its own.
    if (ch === '"') {
      const end = text.indexOf('"', i + 1);
      if (end === -1) return '';
      i = end;
      continue;
    }
    if (ch === open && open !== '>') depth++;
    else if (ch === close && --depth <= 0) return text.slice(i + 1);
    if (open === '>' && ch === ']') return text.slice(i + 1);
  }
  return '';
}

function readGroup(text: string): { ids: string[]; rest: string } | null {
  const ids: string[] = [];
  let rest = text;
  for (;;) {
    const id = ID.exec(rest.trimStart());
    if (!id) return ids.length ? { ids, rest } : null;
    ids.push(id[0]);
    rest = skipShape(rest.trimStart().slice(id[0].length)).replace(/^:::[\w-]+/, '');
    const and = /^\s*&\s*/.exec(rest);
    if (!and) return { ids, rest };
    rest = rest.slice(and[0].length);
  }
}

const KEYWORDS = new Set([
  'subgraph',
  'end',
  'direction',
  'classDef',
  'class',
  'style',
  'linkStyle',
  'click',
]);

function flowchart(lines: string[]): DiagramTargets {
  const nodes: string[] = [];
  const edges: DiagramTargets['edges'] = [];
  const see = (id: string) => {
    if (!nodes.includes(id)) nodes.push(id);
  };
  for (const raw of lines) {
    for (const statement of raw.split(';')) {
      const line = statement.trim();
      if (!line || line.startsWith('%%') || KEYWORDS.has(line.split(/\s/)[0]!)) continue;
      let group = readGroup(line);
      if (!group) continue;
      group.ids.forEach(see);
      for (;;) {
        const link = TEXT_LINK.exec(group.rest) ?? LINK.exec(group.rest);
        if (!link) break;
        const next = readGroup(group.rest.slice(link[0].length));
        if (!next) break;
        next.ids.forEach(see);
        for (const from of group.ids) for (const to of next.ids) edges.push({ from, to });
        group = next;
      }
    }
  }
  return { nodes, edges };
}

function sequence(lines: string[]): DiagramTargets {
  const nodes: string[] = [];
  const edges: DiagramTargets['edges'] = [];
  const see = (id: string) => {
    if (!nodes.includes(id)) nodes.push(id);
  };
  for (const raw of lines) {
    const line = raw.trim();
    const declared = /^(?:participant|actor)\s+(\S+)/.exec(line);
    if (declared) {
      see(declared[1]!);
      continue;
    }
    const message = MESSAGE.exec(line);
    if (message) {
      see(message[1]!);
      see(message[2]!);
      edges.push({ from: message[1]!, to: message[2]! });
    }
  }
  return { nodes, edges };
}

/** The node ids and edges a comment can point at; null for a diagram type without them. */
export function diagramTargets(source: string): DiagramTargets | null {
  const lines = source
    .split('\n')
    .map((line) => line.replace(/%%.*$/, ''))
    .filter((line) => line.trim());
  // A leading --- … --- block is front matter (title, config), not the diagram.
  const end =
    lines[0]?.trim() === '---' ? lines.findIndex((line, i) => i > 0 && line.trim() === '---') : -1;
  const header = end + 1;
  const type = lines[header]?.trim().split(/\s/)[0];
  if (type === 'flowchart' || type === 'graph') return flowchart(lines.slice(header + 1));
  if (type === 'sequenceDiagram') return sequence(lines.slice(header + 1));
  return null;
}

/** Reads `A->B` or `A->B#2` (repeats count from 1) into a 0-based index. */
export function parseEdgeRef(value: string): { from: string; to: string; index: number } | null {
  // The first run of dashes ending in > is the arrow: A->B, A-->B.
  const arrow = /-+>/.exec(value);
  if (!arrow) return null;
  const from = value.slice(0, arrow.index).trim();
  const [, to, count] =
    /^\s*([^\s#]+)\s*(?:#\s*(\d+)\s*)?$/.exec(value.slice(arrow.index + arrow[0].length)) ?? [];
  if (!from || /\s/.test(from) || !to) return null;
  const nth = count ? Number(count) : 1;
  if (!Number.isSafeInteger(nth) || nth < 1) return null;
  return { from, to, index: nth - 1 };
}

const edgeName = (from: string, to: string, nth: number, repeated: boolean) =>
  `${from} -> ${to}${repeated ? ` #${nth}` : ''}`;

/** Checks the target against the diagram and returns the anchor to store; throws naming the valid targets. */
export function diagramAnchor(
  source: string,
  target: { node: string } | { edge: { from: string; to: string; index: number } },
): DiagramAnchor {
  const targets = diagramTargets(source);
  if (!targets)
    throw new Error(
      'only flowchart, graph and sequenceDiagram blocks have nodes and edges to point at; comment on the block instead',
    );
  if ('node' in target) {
    if (!targets.nodes.includes(target.node))
      throw new Error(
        `no node ${target.node} in this diagram. Nodes: ${targets.nodes.join(', ') || 'none'}`,
      );
    return { kind: 'node', id: target.node };
  }
  const { from, to, index } = target.edge;
  const matching = targets.edges.filter((edge) => edge.from === from && edge.to === to);
  if (index >= matching.length) {
    const counts = new Map<string, number>();
    for (const edge of targets.edges)
      counts.set(`${edge.from}\0${edge.to}`, (counts.get(`${edge.from}\0${edge.to}`) ?? 0) + 1);
    const seen = new Map<string, number>();
    const names = targets.edges.map((edge) => {
      const key = `${edge.from}\0${edge.to}`;
      const nth = (seen.get(key) ?? 0) + 1;
      seen.set(key, nth);
      return edgeName(edge.from, edge.to, nth, counts.get(key)! > 1);
    });
    throw new Error(
      `no edge ${edgeName(from, to, index + 1, index > 0)} in this diagram. Edges: ${names.join(', ') || 'none'}`,
    );
  }
  return { kind: 'edge', from, to, index };
}

/** The label the page and the terminal show for a diagram anchor. */
export function diagramLabel(anchor: DiagramAnchor, zh: boolean): string {
  if (anchor.kind === 'node') return zh ? `节点 ${anchor.id}` : `Node ${anchor.id}`;
  return `${anchor.from} → ${anchor.to}${anchor.index > 0 ? ` #${anchor.index + 1}` : ''}`;
}

export function readDiagramAnchor(value: unknown): DiagramAnchor | null {
  if (typeof value !== 'object' || value === null) return null;
  const v = value as Record<string, unknown>;
  const id = (x: unknown): x is string => typeof x === 'string' && x.length > 0 && x.length <= 100;
  if (v.kind === 'node' && id(v.id)) return { kind: 'node', id: v.id };
  if (
    v.kind === 'edge' &&
    id(v.from) &&
    id(v.to) &&
    Number.isSafeInteger(v.index) &&
    (v.index as number) >= 0
  )
    return { kind: 'edge', from: v.from, to: v.to, index: v.index as number };
  return null;
}
