import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { createLoroBinding, TREE_NAME } from '@haklex/rich-collab-loro';
import { allHeadlessNodes } from '@haklex/rich-headless';
import { createHeadlessEditor } from '@lexical/headless';
import {
  $getRoot,
  $isElementNode,
  $isTextNode,
  $parseSerializedNode,
  $setSelection,
  type LexicalNode,
  SELECTION_INSERT_CLIPBOARD_NODES_COMMAND,
  type TextNode,
} from 'lexical';
import { LoroDoc } from 'loro-crdt';
import { afterEach, expect, test, vi } from 'vitest';

import { documentQuestions, parseDocument } from '../src/server/document-codec';
import { createDocumentHeadlessEditor } from '../src/server/document-headless';
import {
  createDocumentSession,
  type DocumentEvent,
  type DocumentSession,
  prepareNewRemoteDocument,
} from '../src/server/document-session';
import { DOCUMENT_FEATURES } from '../src/shared/document-features';
import { registerQuestionClipboard } from '../src/shared/document-question-node';

let sessions: DocumentSession[] = [];

afterEach(async () => {
  await Promise.all(sessions.map((s) => s.close()));
  sessions = [];
});

function setup(xml: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'document-session-'));
  const file = path.join(dir, 'doc.xml');
  const snapshotFile = path.join(dir, 'state', 'doc.loro');
  fs.writeFileSync(file, xml);
  return { dir, file, snapshotFile };
}

async function open(file: string, snapshotFile: string) {
  const session = await createDocumentSession({ file, snapshotFile, writeDelayMs: 5 });
  sessions.push(session);
  return session;
}

const read = (file: string) => fs.readFileSync(file, 'utf8');
const blockIds = (xml: string) => [...xml.matchAll(/^ {2}<\w+ id="([^"]+)"/gm)].map((m) => m[1]);

function $findText(node: LexicalNode, text: string): TextNode | null {
  if ($isTextNode(node) && node.getTextContent() === text) return node;
  if ($isElementNode(node)) {
    for (const child of node.getChildren()) {
      const found = $findText(child, text);
      if (found) return found;
    }
  }
  return null;
}

test('stamps block ids into the file on load', async () => {
  const { file, snapshotFile } = setup('<doc><h2>Relay</h2><p>one</p></doc>');
  const session = await open(file, snapshotFile);
  await session.flush();
  const ids = blockIds(read(file));
  expect(ids).toHaveLength(2);
  expect(new Set(ids).size).toBe(2);
});

test('a chart keeps the block id the agent gave it, so comments on it stay anchored', async () => {
  const spec =
    '{"version":1,"type":"bar","x":"day","series":[{"key":"n"}],"data":[{"day":"10-09","n":14}]}';
  const { file, snapshotFile } = setup(
    `<doc><h2 id="h1">Relay</h2><chart id="c1"><![CDATA[${spec}]]></chart></doc>`,
  );
  const session = await open(file, snapshotFile);
  await session.flush();
  expect(blockIds(read(file))).toEqual(['h1', 'c1']);
});

test('merges an agent edit and reports the block stats', async () => {
  const { file, snapshotFile } = setup('<doc><h2>Relay</h2><p>one</p></doc>');
  const session = await open(file, snapshotFile);
  await session.flush();
  const agentText = read(file).replace('</doc>', '  <p>two</p>\n</doc>');
  fs.writeFileSync(file, agentText);
  session.onFileText(agentText);
  await session.flush();
  expect(read(file)).toContain('two</p>');
  expect(blockIds(read(file))).toHaveLength(3);
  expect(session.outcome()).toEqual({ kind: 'merged', stats: '+1 ~0 -0 blocks' });
});

test('a human edit made before the agent edit lands survives the merge', async () => {
  const { file, snapshotFile } = setup('<doc><h2>Relay</h2><p>one</p></doc>');
  const session = await open(file, snapshotFile);
  await session.flush();
  const base = read(file);

  const peer = new LoroDoc();
  peer.import(session.snapshot());
  const editor = createDocumentHeadlessEditor();
  const binding = createLoroBinding(editor, peer);
  const from = peer.oplogVersion();
  editor.update(() => $findText($getRoot(), 'one')!.setTextContent('one, edited by hand'), {
    discrete: true,
  });
  session.importUpdate(peer.export({ mode: 'update', from }));
  binding.dispose();

  const agentText = base.replace('</doc>', '  <p>two</p>\n</doc>');
  fs.writeFileSync(file, agentText);
  session.onFileText(agentText);
  await session.flush();
  expect(read(file)).toContain('one, edited by hand');
  expect(read(file)).toContain('two</p>');
});

test('a rejected agent edit leaves the file alone until a valid one arrives', async () => {
  const { file, snapshotFile } = setup('<doc><p>one</p></doc>');
  const session = await open(file, snapshotFile);
  await session.flush();
  const broken = '<doc><p>one</h2></doc>';
  fs.writeFileSync(file, broken);
  session.onFileText(broken);
  await session.flush();
  expect(read(file)).toBe(broken);
  expect(session.outcome()).toEqual({ kind: 'rejected', message: '</h2> closes <p>' });

  const fixed = '<doc><p>one</p><p>fixed</p></doc>';
  fs.writeFileSync(file, fixed);
  session.onFileText(fixed);
  await session.flush();
  expect(read(file)).toContain('fixed</p>');
  expect(session.outcome().kind).toBe('merged');
});

function viewerOf(session: DocumentSession) {
  const doc = new LoroDoc();
  doc.import(session.snapshot());
  const editor = createDocumentHeadlessEditor();
  const binding = createLoroBinding(editor, doc);
  const tags: string[][] = [];
  editor.registerUpdateListener((update) => tags.push([...update.tags]));
  const blocks = () =>
    editor.getEditorState().read(() =>
      $getRoot()
        .getChildren()
        .map((block) => [block.getKey(), block.getTextContent()]),
    );
  return { doc, binding, tags, blocks };
}

const AGENT_TEXT = 'A long paragraph the agent writes, which frame stepping used to split up.';

async function agentWrite(session: DocumentSession, file: string) {
  const viewer = viewerOf(session);
  const events: DocumentEvent[] = [];
  session.subscribe((event) => events.push(event));
  const text = read(file).replace('</doc>', `<h2>Two</h2><p>${AGENT_TEXT}</p></doc>`);
  fs.writeFileSync(file, text);
  session.onFileText(text);
  await session.settled();
  const updates = () => events.flatMap((event) => (event.type === 'update' ? [event.bytes] : []));
  return { viewer, events, written: updates(), updates };
}

test('writes each agent edit once, as a live agent change the viewer plays', async () => {
  const { file, snapshotFile } = setup('<doc><p>one</p></doc>');
  const session = await open(file, snapshotFile);
  await session.flush();
  const before = Math.floor(Date.now() / 1000);
  const { viewer, events, written } = await agentWrite(session, file);

  expect(written).toHaveLength(1);
  expect([...new Set(events.map((event) => event.type))].sort()).toEqual(['status', 'update']);
  viewer.binding.import(written[0]!);
  expect(viewer.tags.at(-1)).toContain('agent-write');
  const change = viewer.doc.getChangeAt(viewer.doc.frontiers()[0]!);
  expect(change.message).toMatch(/^agent: /);
  expect(change.timestamp).toBeGreaterThanOrEqual(before);
  expect(change.timestamp).toBeLessThanOrEqual(Date.now() / 1000 + 1);
  viewer.binding.dispose();
  await session.flush();
  expect(events.some((event) => event.type === 'status' && event.outcome.kind === 'merged')).toBe(
    true,
  );
});

test('a named agent edit still plays live in the viewer', async () => {
  const { file, snapshotFile } = setup('<doc><p>one</p></doc>');
  const session = await createDocumentSession({
    file,
    snapshotFile,
    writeDelayMs: 5,
    agentName: () => 'Claude (review)',
  });
  sessions.push(session);
  await session.flush();
  const { viewer, written } = await agentWrite(session, file);
  viewer.binding.import(written[0]!);
  expect(viewer.tags.at(-1)).toContain('agent-write');
  viewer.binding.dispose();
});

test('the autosave after an agent write keeps the written blocks and their text', async () => {
  const { file, snapshotFile } = setup('<doc><p>one</p></doc>');
  const session = await open(file, snapshotFile);
  await session.flush();
  const { viewer, written, updates } = await agentWrite(session, file);
  viewer.binding.import(written[0]!);
  const played = viewer.blocks();
  expect(played.map(([, text]) => text)).toEqual(['one', 'Two', AGENT_TEXT]);
  const tagged = viewer.tags.length;

  await session.flush();
  expect(blockIds(read(file))).toHaveLength(3);
  const autosaved = updates().slice(written.length);
  expect(autosaved.length).toBeGreaterThan(0);
  for (const update of autosaved) viewer.binding.import(update);
  expect(viewer.blocks()).toEqual(played);
  expect(viewer.tags.slice(tagged).flat()).not.toContain('agent-write');
  viewer.binding.dispose();
});

test('queued section writes appear once and preserve a concurrent human edit', async () => {
  const { file, snapshotFile } = setup('<doc><p id="intro">one</p></doc>');
  const session = await open(file, snapshotFile);
  await session.flush();
  const base = read(file);
  const first = base.replace('</doc>', '  <p id="second">two</p>\n</doc>');
  const second = first
    .replace('two</p>', 'two revised</p>')
    .replace('</doc>', '  <p id="third">three</p>\n</doc>');
  const third = second.replace('</doc>', '  <p id="fourth">four</p>\n</doc>');
  for (const text of [first, second, third]) {
    fs.writeFileSync(file, text);
    session.onFileText(text);
  }
  expect(session.streaming()).toBe(true);

  const peer = new LoroDoc();
  peer.import(session.snapshot());
  const editor = createDocumentHeadlessEditor();
  const binding = createLoroBinding(editor, peer);
  const from = peer.oplogVersion();
  editor.update(() => $findText($getRoot(), 'one')!.setTextContent('one, edited by hand'), {
    discrete: true,
  });
  session.importUpdate(peer.export({ mode: 'update', from }));
  binding.dispose();

  await session.flush();
  expect(read(file).match(/<p\b[^>]*>.*?<\/p>/g)).toEqual([
    '<p id="intro">one, edited by hand</p>',
    '<p id="second">two revised</p>',
    '<p id="third">three</p>',
    '<p id="fourth">four</p>',
  ]);
  expect(session.outcome().kind).toBe('merged');
  expect(session.streaming()).toBe(false);
});

test('reopens from the snapshot and takes a file written while it was closed', async () => {
  const { file, snapshotFile } = setup('<doc><p>one</p></doc>');
  const first = await open(file, snapshotFile);
  await first.flush();
  await first.close();
  sessions = [];
  expect(fs.existsSync(snapshotFile)).toBe(true);

  fs.writeFileSync(file, read(file).replace('</doc>', '<p>written offline</p></doc>'));
  const second = await open(file, snapshotFile);
  await second.flush();
  const xml = read(file);
  expect(xml).toContain('written offline');
  expect(xml.match(/one<\/p>/g)).toHaveLength(1);
});

test('an agent write from a copy older than the human edit does not revert it', async () => {
  const { file, snapshotFile } = setup('<doc><h2>Relay</h2><p>one</p></doc>');
  const session = await open(file, snapshotFile);
  await session.flush();
  const stale = read(file);

  const peer = new LoroDoc();
  peer.import(session.snapshot());
  const editor = createDocumentHeadlessEditor();
  const binding = createLoroBinding(editor, peer);
  const from = peer.oplogVersion();
  editor.update(() => $findText($getRoot(), 'one')!.setTextContent('one, edited by hand'), {
    discrete: true,
  });
  session.importUpdate(peer.export({ mode: 'update', from }));
  binding.dispose();
  await session.flush();
  expect(read(file)).toContain('one, edited by hand');

  const agentText = stale.replace('</doc>', '  <p>two</p>\n</doc>');
  fs.writeFileSync(file, agentText);
  session.onFileText(agentText);
  await session.flush();
  expect(read(file)).toContain('one, edited by hand');
  expect(read(file)).toContain('two</p>');
});

test('a pending block survives load and an agent edit that fills the section before it', async () => {
  const { file, snapshotFile } = setup(
    '<doc><h2 id="a">One</h2><pending id="p1" intent="first"/><h2 id="b">Two</h2><pending id="p2" intent="second"/></doc>',
  );
  const session = await open(file, snapshotFile);
  await session.flush();
  expect(read(file)).toContain('<pending id="p1" intent="first" />');
  const agentText = read(file).replace('<pending id="p1" intent="first" />', '<p>filled</p>');
  fs.writeFileSync(file, agentText);
  session.onFileText(agentText);
  await session.flush();
  expect(session.outcome().kind).toBe('merged');
  expect(read(file)).toContain('filled</p>');
  expect(read(file)).not.toContain('intent="first"');
  expect(read(file)).toContain('<pending id="p2" intent="second" />');
});

test('agent activity starts at the file time and moves only with agent writes', async () => {
  const { file, snapshotFile } = setup('<doc><p>one</p></doc>');
  const written = new Date(Date.now() - 60_000);
  fs.utimesSync(file, written, written);
  const session = await open(file, snapshotFile);
  await session.flush();
  expect(session.agentActiveAt()).toBe(written.getTime());

  const peer = new LoroDoc();
  peer.import(session.snapshot());
  const editor = createDocumentHeadlessEditor();
  const binding = createLoroBinding(editor, peer);
  const from = peer.oplogVersion();
  editor.update(() => $findText($getRoot(), 'one')!.setTextContent('one by hand'), {
    discrete: true,
  });
  session.importUpdate(peer.export({ mode: 'update', from }));
  binding.dispose();
  await session.flush();
  expect(session.agentActiveAt()).toBe(written.getTime());

  const events: DocumentEvent[] = [];
  session.subscribe((event) => events.push(event));
  const before = Date.now();
  const broken = '<doc><p>one</h2></doc>';
  fs.writeFileSync(file, broken);
  session.onFileText(broken);
  expect(session.agentActiveAt()).toBeGreaterThanOrEqual(before);
  expect(
    events.some(
      (event) => event.type === 'status' && event.agentActiveAt === session.agentActiveAt(),
    ),
  ).toBe(true);
});

const protectedBlocks = [
  {
    feature: 'pending',
    xml: '<pending intent="first" />',
    marker: 'intent="first"',
  },
  {
    feature: 'artifact-reference',
    xml: '<ref type="artboard" target="AB12ab12ab12ab12ab12x" label="Review" />',
    marker: 'label="Review"',
  },
];

test.each(protectedBlocks)(
  'a client that cannot show $feature blocks is refused instead of wiping the document',
  async ({ xml, marker }) => {
    const { file, snapshotFile } = setup(`<doc><h2>One</h2><p>keep me</p>${xml}</doc>`);
    const session = await open(file, snapshotFile);
    await session.flush();

    const peer = new LoroDoc();
    const updates: Uint8Array[] = [];
    peer.subscribeLocalUpdates((bytes) => updates.push(bytes));
    const binding = createLoroBinding(
      createHeadlessEditor({ nodes: allHeadlessNodes, onError: () => {} }),
      peer,
    );
    binding.import(session.snapshot());
    binding.dispose();
    expect(updates.length).toBeGreaterThan(0);

    for (const update of updates)
      expect(() => session.importUpdate(update)).toThrow('reload the page');
    await session.flush();
    expect(read(file)).toContain('keep me');
    expect(read(file)).toContain(marker);
  },
);

test('a document with questions and references rejects a nested reference and still accepts edits', async () => {
  const xml =
    '<doc><p>one</p><ask key="ready" prompt="Ready?"/>' + protectedBlocks[1]!.xml + '</doc>';
  const { file, snapshotFile } = setup(xml);
  const session = await open(file, snapshotFile);
  await session.flush();
  const before = read(file);

  const invalidPeer = new LoroDoc();
  invalidPeer.import(session.snapshot());
  const invalidFrom = invalidPeer.oplogVersion();
  const [paragraph, , reference] = invalidPeer.getTree(TREE_NAME).roots()[0]!.children()!;
  reference!.move(paragraph);
  const invalidUpdate = invalidPeer.export({ mode: 'update', from: invalidFrom });
  expect(() => session.importUpdate(invalidUpdate, DOCUMENT_FEATURES)).toThrow(
    '<ref> must be a top-level block',
  );
  expect(() => session.saveUpdate(invalidUpdate, DOCUMENT_FEATURES)).toThrow(
    '<ref> must be a top-level block',
  );
  await session.flush();
  expect(read(file)).toBe(before);

  const peer = new LoroDoc();
  peer.import(session.snapshot());
  const editor = createDocumentHeadlessEditor();
  const binding = createLoroBinding(editor, peer);
  const from = peer.oplogVersion();
  editor.update(() => $findText($getRoot(), 'one')!.setTextContent('edited'), { discrete: true });
  session.importUpdate(peer.export({ mode: 'update', from }), DOCUMENT_FEATURES);
  binding.dispose();
  await session.flush();
  expect(read(file)).toContain('edited');
  expect(read(file)).toContain('key="ready"');
  expect(read(file)).toContain('label="Review"');
});

test.each(protectedBlocks)(
  'a client that declares $feature support edits a document that has those blocks',
  async ({ feature, xml, marker }) => {
    const { file, snapshotFile } = setup(`<doc><p>one</p>${xml}</doc>`);
    const session = await open(file, snapshotFile);
    await session.flush();
    const peer = new LoroDoc();
    peer.import(session.snapshot());
    const editor = createDocumentHeadlessEditor();
    const binding = createLoroBinding(editor, peer);
    const from = peer.oplogVersion();
    editor.update(() => $findText($getRoot(), 'one')!.setTextContent('one by hand'), {
      discrete: true,
    });
    session.importUpdate(peer.export({ mode: 'update', from }), [feature]);
    binding.dispose();
    await session.flush();
    expect(read(file)).toContain('one by hand');
    expect(read(file)).toContain(marker);
  },
);

test.each([
  ['copy', ['first', expect.stringMatching(/^q-/)]],
  ['cut', ['first']],
])('pasting after a %s preserves the original question identity', (action, expectedKeys) => {
  const editor = createDocumentHeadlessEditor();
  const unregister = registerQuestionClipboard(editor);
  const source = parseDocument('<doc><ask key="first" prompt="Ready?"/><p>text</p></doc>');
  editor.setEditorState(editor.parseEditorState(source));
  if (action === 'cut')
    editor.update(() => $getRoot().getFirstChild()!.remove(), { discrete: true });
  editor.update(
    () => {
      const copy = $parseSerializedNode(source.root.children[0]!);
      const selection = $getRoot().getLastChild()!.selectEnd();
      $setSelection(selection);
      expect(
        editor.dispatchCommand(SELECTION_INSERT_CLIPBOARD_NODES_COMMAND, {
          nodes: [copy],
          selection,
        }),
      ).toBe(false);
      selection.insertNodes([copy]);
    },
    { discrete: true },
  );
  const questions = documentQuestions(editor.getEditorState().toJSON());
  expect(questions.map(({ id }) => id)).toEqual(expectedKeys);
  unregister();
});

test('rejects a duplicate question update without changing the live or saved document', async () => {
  const xml = '<doc><ask id="block" key="first" prompt="Ready?"/></doc>';
  const { file, snapshotFile } = setup(xml);
  const session = await open(file, snapshotFile);
  await session.flush();
  const before = read(file);
  const peer = new LoroDoc();
  peer.import(session.snapshot());
  const editor = createDocumentHeadlessEditor();
  const binding = createLoroBinding(editor, peer);
  const from = peer.oplogVersion();
  const source = parseDocument(xml);
  editor.update(
    () => {
      $getRoot().append($parseSerializedNode(source.root.children[0]!));
    },
    { discrete: true },
  );
  const update = peer.export({ mode: 'update', from });
  from.free();
  binding.dispose();

  expect(() => session.importUpdate(update, ['question'])).toThrow('duplicate key "first"');
  expect(() => session.saveUpdate(update, ['question'])).toThrow('duplicate key "first"');
  await session.flush();
  expect(documentQuestions(session.state())).toEqual([{ id: 'first', prompt: 'Ready?' }]);
  expect(read(file)).toBe(before);
  expect(documentQuestions(parseDocument(read(file)))).toEqual(documentQuestions(session.state()));
});

test('rejects an Agent upload that conflicts with a question added since its base', async () => {
  const { file, snapshotFile } = setup('<doc><p id="intro">One</p></doc>');
  const session = await open(file, snapshotFile);
  await session.flush();
  const base = read(file);
  const peer = new LoroDoc();
  peer.import(session.snapshot());
  const editor = createDocumentHeadlessEditor();
  const binding = createLoroBinding(editor, peer);
  const from = peer.oplogVersion();
  const source = parseDocument('<ask id="browser" key="first" prompt="Browser question"/>');
  editor.update(
    () => {
      $getRoot().append($parseSerializedNode(source.root.children[0]!));
    },
    { discrete: true },
  );
  session.importUpdate(peer.export({ mode: 'update', from }), ['question']);
  from.free();
  binding.dispose();
  await session.flush();
  const before = read(file);

  const incoming = base.replace(
    '</doc>',
    '  <ask id="agent" key="first" prompt="Agent question"/>\n</doc>',
  );
  expect(() => session.prepareRemoteText(incoming)).toThrow('duplicate key "first"');
  expect(documentQuestions(session.state())).toEqual([{ id: 'first', prompt: 'Browser question' }]);
  expect(read(file)).toBe(before);
});

test('agent activity survives a restart even when a human autosave touched the file since', async () => {
  const { file, snapshotFile } = setup('<doc><p>one</p><pending intent="later"/></doc>');
  const first = await open(file, snapshotFile);
  await first.flush();
  const agentText = read(file).replace('</doc>', '  <p>two</p>\n</doc>');
  fs.writeFileSync(file, agentText);
  first.onFileText(agentText);
  await first.flush();
  const wrote = first.agentActiveAt();
  await first.close();
  sessions = sessions.filter((s) => s !== first);

  const later = new Date(Date.now() + 3_600_000);
  fs.utimesSync(file, later, later);
  const second = await open(file, snapshotFile);
  expect(second.agentActiveAt()).toBe(wrote);
});

test('an agent that replaces a large block with a small one removes the large block', async () => {
  const art = Array.from({ length: 12 }, (_, i) => `│ row ${i} │`).join('\n');
  const { file, snapshotFile } = setup('<doc><h2>Flow</h2><p>intro</p></doc>');
  const session = await open(file, snapshotFile);
  await session.flush();
  const withArt = read(file).replace(
    '</doc>',
    `  <codeblock id="flow" lang="text"><![CDATA[${art}]]></codeblock>\n</doc>`,
  );
  fs.writeFileSync(file, withArt);
  session.onFileText(withArt);
  await session.flush();
  const current = read(file);
  const replaced = current.replace(
    /<codeblock id="flow"[\s\S]*?<\/codeblock>/,
    '<mermaid id="flow"><![CDATA[flowchart TD\n  A --> B]]></mermaid>',
  );
  fs.writeFileSync(file, replaced);
  session.onFileText(replaced);
  await session.flush();
  expect(read(file)).not.toContain('row 0');
  expect(read(file)).toContain('<mermaid');
  expect(read(file).match(/<h2/g)).toHaveLength(1);
});

test('an agent that removes a block it added earlier removes it', async () => {
  const { file, snapshotFile } = setup('<doc><h2>Flow</h2><p>intro</p></doc>');
  const session = await open(file, snapshotFile);
  await session.flush();
  const before = read(file);
  const added = before.replace('</doc>', '  <p>temporary section</p>\n</doc>');
  fs.writeFileSync(file, added);
  session.onFileText(added);
  await session.flush();
  const removed = read(file).replace(/\s*<p id="[^"]+">temporary section<\/p>/, '');
  fs.writeFileSync(file, removed);
  session.onFileText(removed);
  await session.flush();
  expect(read(file)).not.toContain('temporary section');
});

test('prepared remote edit counts the exact persisted XML and collaboration delta', async () => {
  const { file, snapshotFile } = setup('<doc><p>first</p></doc>');
  const session = await open(file, snapshotFile);
  await session.flush();
  const before = fs.statSync(file).size + fs.statSync(snapshotFile).size;
  const activityFile = path.join(path.dirname(snapshotFile), 'agent-active');
  const planned = session.prepareRemoteText('<doc><p>other</p></doc>');
  const projected =
    Buffer.byteLength(planned.xml) - fs.statSync(file).size + planned.stateDeltaBytes;
  planned.validate();
  planned.stage();
  fs.writeFileSync(file, planned.xml);
  planned.commit();
  await session.flush();
  const actual =
    fs.statSync(file).size + fs.statSync(snapshotFile).size + fs.statSync(activityFile).size;
  expect(actual - before).toBe(projected);
  expect(fs.readFileSync(file, 'utf8')).toContain('other');
});

test('prepared remote edit becomes invalid after another collaboration update', async () => {
  const { file, snapshotFile } = setup('<doc><p>first</p></doc>');
  const session = await open(file, snapshotFile);
  await session.flush();
  const planned = session.prepareRemoteText('<doc><p>other</p></doc>');
  const peer = new LoroDoc();
  peer.import(session.snapshot());
  const editor = createDocumentHeadlessEditor();
  const binding = createLoroBinding(editor, peer);
  const from = peer.oplogVersion();
  editor.update(() => $findText($getRoot(), 'first')!.setTextContent('human edit'), {
    discrete: true,
  });
  session.importUpdate(peer.export({ mode: 'update', from }));
  binding.dispose();
  expect(() => planned.validate()).toThrow('changed during upload');
});

test('first remote document keeps its prepared collaboration size on initial open', async () => {
  const { file, snapshotFile } = setup('<doc><p>placeholder</p></doc>');
  fs.rmSync(file);
  const planned = prepareNewRemoteDocument('<doc><p>new</p></doc>', snapshotFile);
  planned.stage();
  fs.writeFileSync(file, planned.xml);
  planned.commit();
  expect(fs.statSync(snapshotFile).size).toBe(planned.stateDeltaBytes);
  const session = await open(file, snapshotFile);
  await session.flush();
  expect(fs.statSync(snapshotFile).size).toBe(planned.stateDeltaBytes);
  expect(fs.readFileSync(file, 'utf8')).toBe(planned.xml);
});

test('prepared remote document preserves a concurrent human edit already in the live session', async () => {
  const { file, snapshotFile } = setup('<doc><p>first</p></doc>');
  const session = await open(file, snapshotFile);
  await session.flush();
  const base = fs.readFileSync(file, 'utf8');
  const peer = new LoroDoc();
  peer.import(session.snapshot());
  const editor = createDocumentHeadlessEditor();
  const binding = createLoroBinding(editor, peer);
  const from = peer.oplogVersion();
  editor.update(() => $findText($getRoot(), 'first')!.setTextContent('human edit'), {
    discrete: true,
  });
  session.importUpdate(peer.export({ mode: 'update', from }));
  binding.dispose();
  await session.flush();
  const beforeBytes = fs.statSync(file).size + fs.statSync(snapshotFile).size;
  const planned = session.prepareRemoteText(base.replace('</doc>', '<p>agent edit</p></doc>'));
  const projectedDelta =
    Buffer.byteLength(planned.xml) - fs.statSync(file).size + planned.stateDeltaBytes;
  planned.stage();
  fs.writeFileSync(file, planned.xml);
  planned.commit();
  await session.flush();
  const xml = fs.readFileSync(file, 'utf8');
  expect(xml).toContain('human edit');
  expect(xml).toContain('agent edit');
  const activityFile = path.join(path.dirname(snapshotFile), 'agent-active');
  const afterBytes =
    fs.statSync(file).size + fs.statSync(snapshotFile).size + fs.statSync(activityFile).size;
  expect(afterBytes - beforeBytes).toBeLessThanOrEqual(projectedDelta);
});

test('a failed snapshot write can be retried without poisoning later flushes', async () => {
  const { file, snapshotFile } = setup('<doc><p>first</p></doc>');
  const session = await open(file, snapshotFile);
  const rename = fs.renameSync.bind(fs);
  let fail = true;
  const spy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    if (to === snapshotFile && fail) {
      fail = false;
      throw new Error('temporary storage failure');
    }
    return rename(from, to);
  });
  try {
    await expect(session.flush()).rejects.toThrow('Document could not be saved');
  } finally {
    spy.mockRestore();
  }
  await session.flush();
  expect(fs.statSync(snapshotFile).size).toBeGreaterThan(0);
});

test('a throwing document subscriber does not roll back the committed remote edit', async () => {
  const { file, snapshotFile } = setup('<doc><p>before</p></doc>');
  const session = await createDocumentSession({
    file,
    snapshotFile,
    writeDelayMs: 5,
    log: () => {
      throw new Error('logger failed');
    },
  });
  sessions.push(session);
  await session.flush();
  const unsubscribe = session.subscribe(() => {
    throw new Error('observer failed');
  });
  const planned = session.prepareRemoteText('<doc><p>after</p></doc>');
  planned.stage();
  fs.writeFileSync(file, planned.xml);
  planned.commit();
  planned.finalize();
  unsubscribe();
  await session.flush();
  expect(fs.readFileSync(file, 'utf8')).toContain('after');
});

test('unchanged document repairs a missing or replaced snapshot on flush', async () => {
  const { file, snapshotFile } = setup('<doc><p>first</p></doc>');
  const session = await open(file, snapshotFile);
  await session.flush();
  const original = fs.readFileSync(snapshotFile);
  fs.rmSync(snapshotFile);
  await session.flush();
  expect(fs.readFileSync(snapshotFile).equals(original)).toBe(true);
  fs.writeFileSync(snapshotFile, Buffer.alloc(original.length, 0));
  await session.flush();
  expect(fs.readFileSync(snapshotFile).equals(original)).toBe(true);
});

test('quiesce keeps the session alive and defers autosaves until resume', async () => {
  const { file, snapshotFile } = setup('<doc><p>before</p></doc>');
  const session = await createDocumentSession({
    file,
    snapshotFile,
    writeDelayMs: 5,
    snapshotIntervalMs: 5,
  });
  sessions.push(session);
  const resume = await session.quiesce();
  expect(fs.existsSync(snapshotFile)).toBe(true);
  await expect(session.quiesce()).rejects.toThrow('already paused');
  const peer = new LoroDoc();
  peer.import(session.snapshot());
  const editor = createDocumentHeadlessEditor();
  const binding = createLoroBinding(editor, peer);
  const from = peer.oplogVersion();
  editor.update(() => $findText($getRoot(), 'before')!.setTextContent('after'), { discrete: true });
  session.importUpdate(peer.export({ mode: 'update', from }));
  binding.dispose();
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(read(file)).not.toContain('after');
  resume();
  await vi.waitFor(() => expect(read(file)).toContain('after'));
  await session.flush();
  expect(fs.existsSync(snapshotFile)).toBe(true);
  const secondResume = await session.quiesce();
  resume();
  await expect(session.quiesce()).rejects.toThrow('already paused');
  secondResume();
});

test('failed quiesce restores autosave and permits a later quiesce', async () => {
  const { file, snapshotFile } = setup('<doc><p>before</p></doc>');
  const session = await createDocumentSession({ file, snapshotFile, writeDelayMs: 5 });
  sessions.push(session);
  const rename = fs.renameSync.bind(fs);
  let failed = false;
  const spy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    if (to === file && !failed) {
      failed = true;
      throw new Error('disk unavailable');
    }
    return rename(from, to);
  });
  await expect(session.quiesce()).rejects.toThrow('Document could not be saved');
  spy.mockRestore();
  await vi.waitFor(() => expect(read(file)).toContain('id="'));
  const resume = await session.quiesce();
  resume();
});

test('quota rejection and snapshot installation failure preserve document state before retry', async () => {
  const { file, snapshotFile } = setup('<doc><p>one</p></doc>');
  const session = await open(file, snapshotFile);
  await session.readyForRemoteUpload();
  const peer = new LoroDoc();
  peer.import(session.snapshot());
  const editor = createDocumentHeadlessEditor();
  const binding = createLoroBinding(editor, peer);
  const from = peer.oplogVersion();
  editor.update(() => $findText($getRoot(), 'one')!.setTextContent('one, saved transactionally'), {
    discrete: true,
  });
  const update = peer.export({ mode: 'update', from });
  binding.dispose();
  const oldXml = read(file);
  const oldSnapshot = fs.readFileSync(snapshotFile);
  const oldState = session.state();
  const events: DocumentEvent[] = [];
  session.subscribe((event) => events.push(event));
  expect(() =>
    session.saveUpdate(update, [], () => {
      throw new Error('quota exceeded');
    }),
  ).toThrow('quota exceeded');
  expect(read(file)).toBe(oldXml);
  expect(fs.readFileSync(snapshotFile)).toEqual(oldSnapshot);
  expect(session.state()).toEqual(oldState);
  expect(events).toEqual([]);
  const rename = fs.renameSync.bind(fs);
  const spy = vi.spyOn(fs, 'renameSync').mockImplementation((source, target) => {
    if (target === snapshotFile && String(source).endsWith('.tmp'))
      throw new Error('snapshot write failed');
    rename(source, target);
  });
  try {
    expect(() => session.saveUpdate(update)).toThrow('Document could not be saved');
  } finally {
    spy.mockRestore();
  }
  expect(read(file)).toBe(oldXml);
  expect(fs.readFileSync(snapshotFile)).toEqual(oldSnapshot);
  expect(session.state()).toEqual(oldState);
  expect(events).toEqual([]);
  let delta = 0;
  session.saveUpdate(update, [], (bytes) => {
    delta = bytes;
  });
  expect(read(file)).toContain('one, saved transactionally');
  expect(delta).toBe(
    fs.statSync(file).size +
      fs.statSync(snapshotFile).size -
      Buffer.byteLength(oldXml) -
      oldSnapshot.byteLength,
  );
  expect(events.map((event) => event.type)).toEqual(['update', 'saved']);
  await session.flush();
  expect(read(file)).toContain('one, saved transactionally');
});

test('background flush rolls back both files when snapshot installation fails and acknowledges only the retry', async () => {
  const { file, snapshotFile } = setup('<doc><p>one</p></doc>');
  const session = await createDocumentSession({ file, snapshotFile, writeDelayMs: 60_000 });
  sessions.push(session);
  await session.flush();
  const oldXml = read(file);
  const oldSnapshot = fs.readFileSync(snapshotFile);
  const peer = new LoroDoc();
  peer.import(session.snapshot());
  const editor = createDocumentHeadlessEditor();
  const binding = createLoroBinding(editor, peer);
  const from = peer.oplogVersion();
  editor.update(() => $findText($getRoot(), 'one')!.setTextContent('pending background edit'), {
    discrete: true,
  });
  session.importUpdate(peer.export({ mode: 'update', from }));
  binding.dispose();
  const events: DocumentEvent[] = [];
  session.subscribe((event) => events.push(event));
  const rename = fs.renameSync.bind(fs);
  const spy = vi.spyOn(fs, 'renameSync').mockImplementation((source, target) => {
    if (target === snapshotFile && String(source).endsWith('.tmp'))
      throw new Error('snapshot disk failure');
    rename(source, target);
  });
  try {
    await expect(session.flush()).rejects.toThrow('Document could not be saved');
    expect(read(file)).toBe(oldXml);
    expect(fs.readFileSync(snapshotFile)).toEqual(oldSnapshot);
    expect(events.filter((event) => event.type === 'saved')).toEqual([]);
    expect(JSON.stringify(session.state())).toContain('pending background edit');
  } finally {
    spy.mockRestore();
  }
  await session.flush();
  expect(read(file)).toContain('pending background edit');
  expect(events.filter((event) => event.type === 'saved')).toHaveLength(1);
  const restored = new LoroDoc();
  restored.import(fs.readFileSync(snapshotFile));
  const restoredEditor = createDocumentHeadlessEditor();
  const restoredBinding = createLoroBinding(restoredEditor, restored);
  try {
    expect(restoredEditor.getEditorState().toJSON()).toEqual(session.state());
  } finally {
    restoredBinding.dispose();
  }
});

test('invalid external XML preserves pending collaborative edits in a recovery snapshot', async () => {
  const { file, snapshotFile } = setup('<doc><p>one</p></doc>');
  const session = await createDocumentSession({ file, snapshotFile, writeDelayMs: 60_000 });
  sessions.push(session);
  await session.flush();
  const peer = new LoroDoc();
  peer.import(session.snapshot());
  const editor = createDocumentHeadlessEditor();
  const binding = createLoroBinding(editor, peer);
  const from = peer.oplogVersion();
  editor.update(() => $findText($getRoot(), 'one')!.setTextContent('recover this edit'), {
    discrete: true,
  });
  session.importUpdate(peer.export({ mode: 'update', from }));
  binding.dispose();
  fs.writeFileSync(file, '<doc><invalid');
  session.onFileText('<doc><invalid');
  const events: DocumentEvent[] = [];
  session.subscribe((event) => events.push(event));
  await session.flush();
  expect(read(file)).toBe('<doc><invalid');
  expect(events.filter((event) => event.type === 'saved')).toEqual([]);
  await session.close();
  sessions = sessions.filter((item) => item !== session);
  const reopened = await open(file, snapshotFile);
  expect(reopened.outcome().kind).toBe('rejected');
  expect(JSON.stringify(reopened.state())).toContain('recover this edit');
});

test.each(['valid', 'invalid'] as const)(
  'flush admission includes activity and snapshot for %s external edits',
  async (kind) => {
    const { file, snapshotFile } = setup('<doc><p>one</p></doc>');
    const session = await createDocumentSession({ file, snapshotFile, writeDelayMs: 60_000 });
    sessions.push(session);
    await session.flush();
    const activityFile = path.join(path.dirname(snapshotFile), 'agent-active');
    const oldSnapshot = fs.readFileSync(snapshotFile);
    const external = kind === 'valid' ? '<doc><p>two</p></doc>' : '<doc><invalid';
    fs.writeFileSync(file, external);
    session.onFileText(external);
    await expect(
      session.flush(() => {
        throw new Error('quota');
      }),
    ).rejects.toThrow('quota');
    expect(read(file)).toBe(external);
    expect(fs.readFileSync(snapshotFile)).toEqual(oldSnapshot);
    expect(fs.existsSync(activityFile)).toBe(false);
    let admitted = 0;
    await session.flush((delta) => {
      admitted += delta;
    });
    const actual =
      fs.statSync(file).size -
      Buffer.byteLength(external) +
      fs.statSync(snapshotFile).size -
      oldSnapshot.byteLength +
      fs.statSync(activityFile).size;
    expect(admitted).toBe(actual);
    expect(read(activityFile)).toBe(String(session.agentActiveAt()));
    if (kind === 'invalid') expect(read(file)).toBe(external);
    else expect(read(file)).toContain('two');
  },
);

test('queued background saves use current state, obey admission and stop while paused or closed', async () => {
  const { file, snapshotFile } = setup('<doc><p>one</p></doc>');
  const writes: Array<(admit: (delta: number) => void) => void> = [];
  const session = await createDocumentSession({
    file,
    snapshotFile,
    writeDelayMs: 5,
    enqueueWrite: (work) => {
      writes.push(work);
    },
  });
  sessions.push(session);
  await vi.waitFor(() => expect(writes.length).toBeGreaterThan(0));
  const original = read(file);
  expect(() =>
    writes[0]!(() => {
      throw new Error('quota');
    }),
  ).toThrow('quota');
  expect(read(file)).toBe(original);
  expect(fs.existsSync(snapshotFile)).toBe(false);
  fs.writeFileSync(file, '<doc><p>latest external edit</p></doc>');
  session.onFileText(read(file));
  await session.settled();
  writes[0]!(() => {});
  expect(read(file)).toContain('latest external edit');
  expect(fs.existsSync(snapshotFile)).toBe(true);
  const resume = await session.quiesce();
  let admitted = false;
  writes[0]!(() => {
    admitted = true;
  });
  expect(admitted).toBe(false);
  resume();
  await session.close();
  sessions = sessions.filter((item) => item !== session);
  fs.rmSync(snapshotFile);
  writes[0]!(() => {
    admitted = true;
  });
  expect(admitted).toBe(false);
  expect(fs.existsSync(snapshotFile)).toBe(false);
});
