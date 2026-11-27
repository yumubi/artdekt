import {
  isSlideId,
  MAX_SLIDE_TEXT,
  MAX_SLIDE_TITLE,
  MAX_SLIDES,
  SLIDE_DECK_FILE,
  type SlideDeck,
} from './slides';

/** File name of a deck written as reveal.js HTML: one `<section id>` per slide. */
export const SLIDE_HTML_FILE = 'index.html';
export const REVEAL_STRUCTURE = '<div class="reveal"><div class="slides">';

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

function decode(text: string) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name: string) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

const BLOCK = /<\/?(?:p|div|li|ul|ol|h[1-6]|br|tr|table|pre|blockquote|section|aside|figure|figcaption)\b[^>]*>/gi;

/** Plain text of an HTML fragment: block tags become line breaks, blank lines are dropped. */
function textOf(html: string) {
  return decode(html.replace(BLOCK, '\n').replace(/<[^>]*>/g, ''))
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

function hasClass(tag: string, name: string) {
  const match = /\bclass\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
  const value = match?.[1] ?? match?.[2] ?? match?.[3] ?? '';
  return value.split(/\s+/).includes(name);
}

function idOf(tag: string) {
  const match = /\bid\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
  return match?.[1] ?? match?.[2] ?? match?.[3] ?? null;
}

/** Inner HTML of the `.slides` container inside `.reveal`, or null when the structure is missing. */
function slidesContainer(html: string) {
  const divs = /<div\b[^>]*>/gi;
  let reveal = false;
  for (let match = divs.exec(html); match; match = divs.exec(html)) {
    if (!reveal) {
      reveal = hasClass(match[0], 'reveal');
      continue;
    }
    if (hasClass(match[0], 'slides')) return html.slice(match.index + match[0].length);
  }
  return null;
}

interface Section {
  inner: string;
  open: string;
}

/** Leaf sections in document order; a section holding sections is a vertical stack. */
function leafSections(html: string) {
  const tags = /<(\/?)section\b[^>]*>/gi;
  const stack: { open: string; start: number; nested: boolean }[] = [];
  const leaves: Section[] = [];
  for (let match = tags.exec(html); match; match = tags.exec(html)) {
    if (!match[1]) {
      if (stack.length) stack.at(-1)!.nested = true;
      stack.push({ open: match[0], start: match.index + match[0].length, nested: false });
      continue;
    }
    const section = stack.pop();
    if (!section) break;
    if (!section.nested) leaves.push({ open: section.open, inner: html.slice(section.start, match.index) });
  }
  return leaves;
}

/**
 * Reads a reveal.js deck into the plain-text SlideDeck model for display.
 * Returns null when the page lacks `.reveal > .slides`.
 */
export function parseRevealDeck(html: string, fallbackTitle: string): SlideDeck | null {
  const cleaned = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  const container = slidesContainer(cleaned);
  if (container == null) return null;
  const used = new Set<string>();
  const slides = leafSections(container)
    .slice(0, MAX_SLIDES)
    .map(({ open, inner }, index) => {
      const notesMatch = /<aside\b[^>]*>([\s\S]*?)<\/aside\s*>/i.exec(inner);
      const notes = notesMatch && hasClass(notesMatch[0], 'notes') ? textOf(notesMatch[1]!) : '';
      const withoutNotes = notesMatch && notes ? inner.replace(notesMatch[0], '') : inner;
      const heading = /<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1\s*>/i.exec(withoutNotes);
      const title = heading ? textOf(heading[2]!).replace(/\n/g, ' ') : '';
      const body = textOf(heading ? withoutNotes.replace(heading[0], '') : withoutNotes);
      let id = idOf(open);
      if (!isSlideId(id) || used.has(id)) id = `slide-${index + 1}`;
      used.add(id);
      return {
        id,
        title: title.slice(0, MAX_SLIDE_TITLE),
        body: body.slice(0, MAX_SLIDE_TEXT),
        notes: notes.slice(0, MAX_SLIDE_TEXT),
      };
    });
  const title = (slides.find((slide) => slide.title)?.title ?? '') || fallbackTitle;
  return { version: 1, title: title.slice(0, MAX_SLIDE_TITLE), slides };
}

/** Whether a file-change broadcast touches a deck source (an empty list means "something changed"). */
export function deckFilesChanged(files: readonly string[]) {
  return files.length === 0 || files.includes(SLIDE_DECK_FILE) || files.includes(SLIDE_HTML_FILE);
}

/** The server's reason for a 4xx deck response, or null for server faults and unreadable bodies. */
export async function deckLoadError(res: Response): Promise<string | null> {
  if (res.status < 400 || res.status >= 500) return null;
  try {
    const body: unknown = await res.json();
    if (body && typeof body === 'object' && 'error' in body && typeof body.error === 'string')
      return body.error;
  } catch {
    // Non-JSON error bodies carry nothing worth showing.
  }
  return null;
}
