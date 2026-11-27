import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { parseRevealDeck } from '../src/shared/slides-html';
import { readSlideDeck, SlideDeckError, writeSlideDeck } from '../src/server/slides';

const DECK = `<!doctype html>
<div class="reveal"><div class="slides">
  <section id="opening">
    <h1>Launch briefing</h1>
    <p>What ships this week</p>
    <aside class="notes">Ask each lead for status.</aside>
  </section>
  <section id="timeline"><h2>Timeline</h2><ul><li>Pilot on Monday</li><li>Rollout &amp; review</li></ul></section>
</div></div>`;

let dir: string;

beforeEach(() => {
  dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'artdekt-slides-html-')), 'deck');
  fs.mkdirSync(dir);
});

afterEach(() => fs.rmSync(path.dirname(dir), { recursive: true, force: true }));

describe('parseRevealDeck', () => {
  it('turns each section into a slide with title, body text and notes', () => {
    expect(parseRevealDeck(DECK, 'deck')).toEqual({
      version: 1,
      title: 'Launch briefing',
      slides: [
        {
          id: 'opening',
          title: 'Launch briefing',
          body: 'What ships this week',
          notes: 'Ask each lead for status.',
        },
        { id: 'timeline', title: 'Timeline', body: 'Pilot on Monday\nRollout & review', notes: '' },
      ],
    });
  });

  it('flattens vertical stacks and numbers slides that lack a usable id', () => {
    const html = `<div class="reveal theme"><div class="slides">
      <section><section id="a"><h1>A</h1></section><section><h1>B</h1></section></section>
      <section id="Not Valid"><p>no heading</p></section>
    </div></div>`;
    const deck = parseRevealDeck(html, 'fallback');
    expect(deck?.slides.map((slide) => [slide.id, slide.title, slide.body])).toEqual([
      ['a', 'A', ''],
      ['slide-2', 'B', ''],
      ['slide-3', '', 'no heading'],
    ]);
    expect(deck?.title).toBe('A');
  });

  it('ignores script and style content and returns null without the reveal wrapper', () => {
    const html = `<div class="reveal"><div class="slides"><section id="s"><h1>T</h1><script>alert(1)</script><style>p{}</style><p>Body</p></section></div></div>`;
    expect(parseRevealDeck(html, 'x')?.slides[0]).toMatchObject({ title: 'T', body: 'Body' });
    expect(parseRevealDeck('<section id="s"><h1>T</h1></section>', 'x')).toBeNull();
  });
});

describe('readSlideDeck with index.html', () => {
  it('reads a reveal index.html when deck.json is absent', () => {
    fs.writeFileSync(path.join(dir, 'index.html'), DECK);
    const result = readSlideDeck(dir);
    expect(result.deck.slides.map((slide) => slide.id)).toEqual(['opening', 'timeline']);
    expect(result.revision).toMatch(/^[a-f0-9]{64}$/);
    expect(result.source).toBe('html');
  });

  it('reports an index.html without the reveal structure instead of showing a blank deck', () => {
    fs.writeFileSync(path.join(dir, 'index.html'), '<section id="s1"><h1>One</h1></section>');
    expect(() => readSlideDeck(dir)).toThrow(SlideDeckError);
    expect(() => readSlideDeck(dir)).toThrow(
      'Slide HTML is missing the reveal layout: index.html needs a <div class="reveal"><div class="slides"> container',
    );
  });

  it('prefers deck.json when both files exist', () => {
    fs.writeFileSync(path.join(dir, 'index.html'), DECK);
    fs.writeFileSync(
      path.join(dir, 'deck.json'),
      JSON.stringify({ version: 1, title: 'J', slides: [{ id: 'j', title: 'J', body: '', notes: '' }] }),
    );
    const result = readSlideDeck(dir);
    expect(result.deck.title).toBe('J');
    expect(result.source).toBe('json');
  });

  it('refuses to save over an HTML deck and leaves no deck.json behind', () => {
    fs.writeFileSync(path.join(dir, 'index.html'), DECK);
    const { deck, revision } = readSlideDeck(dir);
    let error: unknown;
    try {
      writeSlideDeck(dir, deck, revision);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(SlideDeckError);
    expect((error as SlideDeckError).status).toBe(409);
    expect((error as Error).message).toMatch(/index\.html/);
    expect(fs.existsSync(path.join(dir, 'deck.json'))).toBe(false);
  });
});

describe('deckFilesChanged', () => {
  it('refreshes for deck.json, index.html or an unspecified change, and ignores other files', async () => {
    const { deckFilesChanged } = await import('../src/shared/slides-html');
    expect(deckFilesChanged([])).toBe(true);
    expect(deckFilesChanged(['deck.json'])).toBe(true);
    expect(deckFilesChanged(['index.html'])).toBe(true);
    expect(deckFilesChanged(['comments.json'])).toBe(false);
  });
});

describe('deckLoadError', () => {
  it('surfaces the server reason for a client error and hides it otherwise', async () => {
    const { deckLoadError } = await import('../src/shared/slides-html');
    const json = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    await expect(
      deckLoadError(json(422, { error: 'Slide HTML is missing the reveal layout: index.html needs a <div class="reveal"><div class="slides"> container' })),
    ).resolves.toBe('Slide HTML is missing the reveal layout: index.html needs a <div class="reveal"><div class="slides"> container');
    await expect(deckLoadError(json(500, { error: 'stack trace' }))).resolves.toBeNull();
    await expect(deckLoadError(new Response('not json', { status: 404 }))).resolves.toBeNull();
  });
});
