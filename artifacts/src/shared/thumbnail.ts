import { TYPE_GLYPHS } from './type-icons';
import type { ArtifactType } from './types';

export interface ThumbnailArtifact {
  id: string;
  project?: string | null;
  title?: string | null;
  type: ArtifactType;
}

// Bump the path when the drawing changes so immutable browser copies are replaced.
export const THUMBNAIL_PATH = '_artdekt/thumbnail-v3.svg';

const STYLE =
  '<style>:root{--ink:#333;--muted:#85817c;--paper:#fff;--bg:#f3f2f0;--border:#dedcd7;--block:#f2f1ee;--alert:#f7eee4}@media (prefers-color-scheme: dark){:root{--ink:#e5e5e5;--muted:#a0a0a0;--paper:#292929;--bg:#1c1c1c;--border:#424242;--block:#353535;--alert:#3b342e}}text{font-family:-apple-system,BlinkMacSystemFont,Segoe UI,PingFang SC,sans-serif}rect{stroke-width:.8;vector-effect:non-scaling-stroke}</style>';

type ObjectValue = Record<string, unknown>;
const object = (value: unknown): ObjectValue =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as ObjectValue)
    : {};
const string = (value: unknown) => (typeof value === 'string' ? value : '');
const children = (value: unknown): ObjectValue[] =>
  Array.isArray(value) ? value.slice(0, 200).map(object) : [];
const escape = (value: string) =>
  value.replaceAll(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]!,
  );
const number = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= 1e9;
const rect = (x: number, y: number, w: number, h: number, fill = 'var(--paper)', stroke = 'none') =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}" stroke="${stroke}"/>`;
const text = (x: number, y: number, value: string, size = 9, color = 'var(--ink)', weight = 400) =>
  `<text x="${x}" y="${y}" font-size="${size}" fill="${color}" font-weight="${weight}">${escape(value)}</text>`;

function wrap(value: string, size: number, width: number, limit: number) {
  const lines: string[] = [];
  let line = '',
    used = 0;
  for (const char of value.slice(0, 4000)) {
    const advance = size * (char.codePointAt(0)! >= 0x2e80 ? 1 : 0.55);
    if (char === '\n' || used + advance > width) {
      lines.push(line);
      if (lines.length === limit) {
        lines[limit - 1] += '…';
        return lines;
      }
      line = '';
      used = 0;
    }
    if (char !== '\n') {
      line += char;
      used += advance;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function documentDrawing(title: string) {
  const page =
    '<rect x="78" y="18" width="444" height="540" fill="var(--paper)" stroke="var(--edge)" filter="url(#lift)"/>';
  const titleLines = wrap(title, 28, 392, 2);
  const heading = titleLines
    .map((line, index) => text(104, 64 + index * 36, line, 28, 'var(--ink)', 650))
    .join('');
  const bodyTop = 66 + titleLines.length * 36;
  const lines = `<path d="M108 ${bodyTop}h354m-354 19h300m-300 19h332m-332 32h354m-354 19h230" fill="none" stroke="var(--block)" stroke-width="8" stroke-linecap="round"/>`;
  return `<style>:root{--desk:#eaeef0;--edge:none}@media (prefers-color-scheme: dark){:root{--desk:#202427;--edge:#3a3a3a}}</style>${rect(0, 0, 600, 360, 'var(--desk)')}<defs><filter id="lift" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="8" stdDeviation="14" flood-color="#1d3540" flood-opacity=".12"/></filter></defs><g transform="rotate(-3 300 288)"><g transform="translate(0 22)">${page}${heading}${lines}</g></g>`;
}

interface Box {
  h: number;
  w: number;
  x: number;
  y: number;
}
function box(value: unknown): Box | null {
  const b = object(value);
  return [b.x, b.y, b.w, b.h].every(number) && (b.w as number) > 0 && (b.h as number) > 0
    ? (b as unknown as Box)
    : null;
}

function artboardDrawing(payload: ObjectValue) {
  const canvas = object(payload.canvas);
  const page = string(canvas.activePage) || string(children(canvas.pages)[0]?.id);
  const layout = object(object(object(payload.layout).pages)[page]);
  const boards = Object.values(object(canvas.boards))
    .slice(0, 2000)
    .map(object)
    .filter((b) => b.page === page && box(b));
  const noteRects = object(layout.notes),
    groupRects = object(layout.groups);
  const bounds = object(layout.bounds);
  let minX = bounds.minX,
    minY = bounds.minY,
    maxX = bounds.maxX,
    maxY = bounds.maxY;
  if (
    ![minX, minY, maxX, maxY].every(number) ||
    (maxX as number) <= (minX as number) ||
    (maxY as number) <= (minY as number)
  ) {
    if (!boards.length) return rect(0, 0, 600, 360, 'var(--bg)');
    minX = Math.min(...boards.map((b) => b.x as number));
    minY = Math.min(...boards.map((b) => b.y as number));
    maxX = Math.max(...boards.map((b) => (b.x as number) + (b.w as number)));
    maxY = Math.max(...boards.map((b) => (b.y as number) + (b.h as number)));
  }
  const width = Math.max(1, (maxX as number) - (minX as number)),
    height = Math.max(1, (maxY as number) - (minY as number));
  const scale = Math.min(556 / width, 316 / height);
  const tx = (600 - width * scale) / 2 - (minX as number) * scale;
  const ty = (360 - height * scale) / 2 - (minY as number) * scale;
  const shapes: string[] = [];
  for (const [id, value] of Object.entries(groupRects).slice(0, 200)) {
    const b = box(value);
    if (!b) continue;
    shapes.push(rect(b.x, b.y, b.w, b.h, 'none', 'var(--border)'));
    if (b.w * scale > 85)
      shapes.push(
        text(
          b.x + 12 / scale,
          b.y + 18 / scale,
          wrap(
            string(object(object(canvas.groups)[id]).title),
            7 / scale,
            b.w - 24 / scale,
            1,
          )[0] ?? '',
          7 / scale,
          'var(--muted)',
          550,
        ),
      );
  }
  for (const board of boards) {
    const b = box(board)!;
    shapes.push(rect(b.x, b.y, b.w, b.h, 'var(--paper)', 'var(--border)'));
    if (b.w * scale > 70)
      shapes.push(
        text(
          b.x,
          b.y - 5 / scale,
          wrap(string(board.title), 6 / scale, b.w, 1)[0] ?? '',
          6 / scale,
          'var(--muted)',
        ),
      );
  }
  for (const [id, value] of Object.entries(object(canvas.notes)).slice(0, 200)) {
    const note = object(value),
      b = box(noteRects[id]);
    if (note.page !== page || !b) continue;
    if (note.kind === 'sticky') {
      const color = /^#[\da-f]{3}(?:[\da-f]{3})?$/i.test(string(note.color))
        ? string(note.color)
        : '#f0e2ad';
      shapes.push(rect(b.x, b.y, b.w, b.h, color));
      if (b.w * scale > 35)
        wrap(string(note.text), 4.7 / scale, b.w - 12 / scale, 3).forEach((line, i) => {
          shapes.push(
            text(b.x + 6 / scale, b.y + (10 + i * 7) / scale, line, 4.7 / scale, '#514a37'),
          );
        });
    } else {
      const size = number(note.size) && note.size > 0 ? note.size : 96;
      if (size * scale > 3)
        shapes.push(
          text(
            b.x,
            b.y + size,
            wrap(string(note.text), size, b.w, 1)[0] ?? '',
            size,
            'var(--muted)',
            600,
          ),
        );
    }
  }
  return `${rect(0, 0, 600, 360, 'var(--bg)')}<defs><pattern id="dots" width="12" height="12" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r=".65" fill="var(--border)"/></pattern></defs>${rect(0, 0, 600, 360, 'url(#dots)')}<g transform="translate(${tx} ${ty}) scale(${scale})">${shapes.join('')}</g>`;
}

export function renderThumbnail(artifact: ThumbnailArtifact, value: unknown) {
  const title = artifact.title ?? artifact.id;
  let body: string;
  if (artifact.type === 'document') body = documentDrawing(title);
  else if (artifact.type === 'artboard') body = artboardDrawing(object(value));
  else if (artifact.type === 'slides' || artifact.type === 'storyboard') {
    body = `${rect(0, 0, 600, 360, 'var(--bg)')}${rect(36, 32, 528, 296, 'var(--paper)', 'var(--border)')}<path transform="translate(59 55) scale(1.8)" d="${TYPE_GLYPHS[artifact.type].stroke}" stroke="var(--muted)" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" fill="none"/>${wrap(
      title,
      32,
      450,
      3,
    )
      .map((line, index) => text(64, 165 + index * 40, line, 32, 'var(--ink)', 600))
      .join('')}`;
  } else {
    const key = `${artifact.project ?? ''}/${artifact.id}`;
    const index =
      [...key].reduce((hash, c) => (Math.imul(hash, 31) + c.charCodeAt(0)) >>> 0, 0) % 5;
    const light = ['#eee8e0', '#e6ece8', '#e9e8f0', '#e5ebed', '#f0e7e4'][index];
    const dark = ['#312b25', '#25312a', '#2c2937', '#263036', '#342824'][index];
    const whiteboard = artifact.type === 'whiteboard';
    const glyph = whiteboard
      ? `<path d="${TYPE_GLYPHS.whiteboard.stroke}" transform="translate(40 45) scale(2)" stroke="var(--muted)" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`
      : text(42, 91, '</>', 44, 'var(--muted)', 500);
    body = `<style>:root{--cover:${light}}@media (prefers-color-scheme: dark){:root{--cover:${dark}}}</style>${rect(0, 0, 600, 360, 'var(--cover)')}${glyph}${wrap(
      title,
      25,
      505,
      3,
    )
      .map((line, i) => text(42, 160 + i * 36, line, 25, 'var(--ink)', 600))
      .join(
        '',
      )}${text(42, 318, `${artifact.project ?? 'ARTDEKT'}${whiteboard ? '' : ' / HTML'}`, 11, 'var(--muted)')}`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 360"><title>${escape(title)}</title>${STYLE}${body}</svg>`;
}

export function renderBoardPlaceholder(board: {
  id: string;
  title?: string;
  w: number;
  h: number;
}) {
  const size = (value: number) =>
    Math.round(Number.isFinite(value) ? Math.min(1e5, Math.max(1, value)) : 1);
  const w = size(board.w),
    h = size(board.h);
  const font = Math.max(1, Math.round(Math.min(w / 14, h / 6)));
  const title = wrap(board.title || board.id, font, w * 0.8, 2);
  const top = h / 2 - (title.length * font * 1.25) / 2 + font * 0.8;
  const lines = title
    .map((line, i) => text(w / 2, top + i * font * 1.25, line, font, 'var(--ink)', 600))
    .join('');
  const id = board.title
    ? text(
        w / 2,
        top + title.length * font * 1.25 + font * 0.3,
        board.id,
        Math.max(1, Math.round(font * 0.55)),
        'var(--muted)',
      )
    : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}"><title>${escape(board.title || board.id)}</title>${STYLE}<style>text{text-anchor:middle}</style>${rect(0, 0, w, h, 'var(--paper)', 'var(--border)')}${lines}${id}</svg>`;
}
