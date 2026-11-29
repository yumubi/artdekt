import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';

import { ARTIFACT_LOCATOR_SOURCE } from '../../shared/ids';
import { parseAcceptLanguage, resolveLocale } from '../../shared/locale';
import { typeFaviconHref } from '../../shared/type-icons';
import { ARTIFACT_TYPES } from '../../shared/types';
import { artifactPath, resolveArtifactAddress } from '../artifact-address';
import { artifactKeyOf, isArtifactLocator } from '../artifacts';
import { browserCookie } from '../browser-auth';
import { projectName, type ServerContext, titleOf } from '../context';
import { parseCookies, safeEqual, send, sendFile, urlHostForHttp } from '../http';
import { serverText } from '../locales';
import { resolveInside } from '../paths';
import { allowInlineScripts, viewerPage } from '../viewer-page';
import type { HttpRoute, RouteParams } from './table';

const SHELL_ROUTE = new RegExp(`^/(?:library/?|(${ARTIFACT_TYPES.join('|')})/([^/]+)/?)?$`);
const PREVIEW_ROUTE = new RegExp(
  `^/preview/(${ARTIFACT_TYPES.join('|')})/${ARTIFACT_LOCATOR_SOURCE}/?$`,
);

export const viewerCsp = (boardOrigins: string[]) =>
  [
    "default-src 'self'",
    "media-src 'self' blob:",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    `connect-src 'self' ${boardOrigins.join(' ')}`,
    `frame-src 'self' ${boardOrigins.join(' ')}`,
    "base-uri 'self'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');

function serveShell(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: ServerContext,
  { pathname, key }: RouteParams,
) {
  const { root, options, loopback, viewerDir } = ctx;
  const requested = artifactKeyOf(
    pathname.replace(/^\/(?:preview\/)?/, '').replace(/\/$/, ''),
    isArtifactLocator,
  );
  const resolved = requested && resolveArtifactAddress(root, requested.type, requested.id);
  const ref = resolved ?? requested;
  const dir = resolved?.dir;
  const project = projectName(ctx);
  const title = ref
    ? dir
      ? titleOf(ctx.readArtifact(dir, ref))
      : ref.id
    : `${project} · Artifacts`;
  const locale = resolveLocale(parseAcceptLanguage(req.headers['accept-language']));
  const t = serverText(locale);
  const description = ref
    ? t('meta.artifact', {
        project,
        title,
        type: {
          artboard: 'Artboard',
          document: 'Document',
          html: 'HTML',
          slides: 'Slides',
          storyboard: 'Storyboard',
          whiteboard: 'Whiteboard',
        }[ref.type],
      })
    : t('meta.library', { project });
  const preview = PREVIEW_ROUTE.test(pathname);
  const canonicalPath = ref
    ? dir
      ? artifactPath(root, ref.type, ref.id)
      : `/${ref.type}/${ref.id}`
    : '/';
  const origin = options.publicOrigin ?? `http://${urlHostForHttp(options.urlHost)}:${ctx.port}`;
  const canonical = `${origin}${preview ? '/preview' : ''}${canonicalPath}`;
  const csp = preview
    ? viewerCsp(ctx.boardOrigins()).replace("frame-ancestors 'none'", "frame-ancestors 'self'")
    : viewerCsp(ctx.boardOrigins());
  const headers: Record<string, string> = { 'Content-Type': 'text/html; charset=utf-8' };
  // One server serves every project: the page's own API calls find their project by the Referer.
  if (ref) headers['Referrer-Policy'] = 'same-origin';
  if (
    key !== null &&
    safeEqual(key, ctx.token) &&
    !loopback &&
    !safeEqual(parseCookies(req.headers.cookie)[ctx.cookieName] ?? '', ctx.token)
  ) {
    const secure =
      options.publicOrigin?.startsWith('https:') &&
      req.headers.host?.toLowerCase() === new URL(options.publicOrigin).host.toLowerCase();
    headers['Set-Cookie'] = browserCookie(ctx.cookieName, ctx.token, Boolean(secure));
  }
  const entry =
    preview && ref?.type !== 'storyboard' && fs.existsSync(path.join(viewerDir, 'preview.html'))
      ? 'preview.html'
      : 'index.html';
  void fs.promises
    .readFile(path.join(viewerDir, entry), 'utf8')
    .then((template) => {
      const html = viewerPage(template, {
        title,
        description,
        locale,
        url: canonical,
        icon: ref ? typeFaviconHref(ref.type) : undefined,
        artifactId: resolved?.id,
        referrerPolicy: ref ? 'same-origin' : undefined,
      });
      send(res, 200, html, {
        ...headers,
        'Content-Security-Policy': allowInlineScripts(csp, html),
      });
    })
    .catch((err: NodeJS.ErrnoException) =>
      send(res, err.code === 'ENOENT' ? 404 : 500, 'Viewer unavailable'),
    );
}

export const libraryRoute: HttpRoute<ServerContext> = {
  path: (pathname) => (pathname === '/' || pathname === '/index.html' ? [pathname] : null),
  auth: 'navigation',
  handle: (req, res, ctx, params) => serveShell(req, res, ctx, params),
};

const DEV_PREVIEW_ROUTE = /^\/preview\/([a-z0-9][a-z0-9-]{0,63})\/?$/;

/**
 * A dev server preview's page: the shell with its preview proxy allowed as a frame. It exists
 * only on a server bound to this machine, like the proxies themselves.
 */
export const devPreviewShellRoute: HttpRoute<ServerContext> = {
  path: DEV_PREVIEW_ROUTE,
  auth: 'viewer',
  handle(req, res, ctx, { match }) {
    if (!ctx.loopback) {
      send(res, 404, 'Not found');
      return;
    }
    const locale = resolveLocale(parseAcceptLanguage(req.headers['accept-language']));
    const csp = viewerCsp(ctx.boardOrigins()).replace(
      /frame-src ([^;]*)/,
      (_, sources: string) => `frame-src ${sources.trim()} http://127.0.0.1:* http://localhost:*`,
    );
    const origin = `http://${urlHostForHttp(ctx.options.urlHost)}:${ctx.port}`;
    void fs.promises
      .readFile(path.join(ctx.viewerDir, 'index.html'), 'utf8')
      .then((template) => {
        const html = viewerPage(template, {
          title: `preview/${match[1]}`,
          description: `${projectName(ctx)} · preview/${match[1]}`,
          locale,
          url: `${origin}/preview/${match[1]}`,
          referrerPolicy: 'same-origin',
        });
        send(res, 200, html, {
          'Content-Type': 'text/html; charset=utf-8',
          'Referrer-Policy': 'same-origin',
          'Content-Security-Policy': allowInlineScripts(csp, html),
        });
      })
      .catch((err: NodeJS.ErrnoException) =>
        send(res, err.code === 'ENOENT' ? 404 : 500, 'Viewer unavailable'),
      );
  },
};

export const shellRoute: HttpRoute<ServerContext> = {
  path: (pathname) => SHELL_ROUTE.exec(pathname) ?? PREVIEW_ROUTE.exec(pathname),
  auth: 'viewer',
  handle: (req, res, ctx, params) => serveShell(req, res, ctx, params),
};

export const viewerFileRoute: HttpRoute<ServerContext> = {
  path: (pathname) => [pathname],
  auth: 'viewer',
  handle: (_req, res, ctx, { pathname }) => {
    const target = resolveInside(ctx.viewerDir, pathname.slice(1));
    if (!target) send(res, 404, 'Not found');
    else
      sendFile(res, target, {
        'Content-Security-Policy': viewerCsp(ctx.boardOrigins()),
      });
  },
};
