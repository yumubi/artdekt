import type { AnchorSpec, CommentsFile } from './comments';

/** Where a comment on a dev server preview points: one element on one route, as the reader saw it. */
export interface PreviewAnchor {
  kind: 'element';
  rect: { h: number; w: number; x: number; y: number };
  route: string;
  selector: string;
  tag: string;
  text: string;
  viewport: { h: number; w: number };
}

export type PreviewComments = CommentsFile<PreviewAnchor>;
export type PreviewViewport = 'full' | 'mobile' | 'tablet';
export const PREVIEW_VIEWPORTS: readonly PreviewViewport[] = ['full', 'mobile', 'tablet'];

export interface PreviewConfig {
  url: string;
  version: 1;
  viewport: PreviewViewport;
}

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);
const size = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 100_000;
const text = (value: unknown, max: number, min = 0): value is string =>
  typeof value === 'string' && value.length >= min && value.length <= max;

export const previewAnchors: AnchorSpec<PreviewAnchor> = {
  read(value) {
    if (!record(value) || value.kind !== 'element') return null;
    const { route, viewport, rect, selector, tag } = value;
    if (!text(route, 2000, 1) || !route.startsWith('/')) return null;
    if (!record(viewport) || !size(viewport.w) || !size(viewport.h)) return null;
    if (!record(rect) || !finite(rect.x) || !finite(rect.y) || !finite(rect.w) || !finite(rect.h))
      return null;
    if (!text(selector, 4000, 1) || !text(tag, 64, 1)) return null;
    const label = value.text === undefined ? '' : value.text;
    if (!text(label, 2000)) return null;
    return {
      route,
      viewport: { w: viewport.w, h: viewport.h },
      kind: 'element',
      rect: { x: rect.x, y: rect.y, w: rect.w, h: rect.h },
      selector,
      tag,
      text: label,
    };
  },
  same: (a, b) =>
    a.route === b.route &&
    a.selector === b.selector &&
    a.rect.x === b.rect.x &&
    a.rect.y === b.rect.y &&
    a.rect.w === b.rect.w &&
    a.rect.h === b.rect.h,
  missing: 'a new preview thread needs an element anchor; dropped it',
};

export const isPreviewId = (id: unknown): id is string =>
  typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(id);

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** A preview only proxies a dev server on this machine, over plain http. */
export function isLoopbackUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return url.protocol === 'http:' && LOOPBACK.has(url.hostname) && !url.username && !url.password;
}

export const LOOPBACK_URL_ERROR =
  '--url must be a local loopback http URL (e.g. http://localhost:5182)';
