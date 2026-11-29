import { isArtifactLocator, isArtifactType } from '../../shared/ids';
import type { ArtifactType } from '../../shared/types';

export type Route =
  | { kind: 'list' }
  | { kind: 'members' }
  | { kind: 'storage' }
  | { kind: 'devices'; connect: boolean }
  | { kind: 'artifact'; type: ArtifactType; id: string }
  | { kind: 'preview'; type: ArtifactType; id: string }
  | { kind: 'embed'; type: 'artboard' | 'document'; id: string }
  | { kind: 'devPreview'; id: string }
  | { kind: 'unknown' };

export function parseRoute(pathname: string): Route {
  if (
    pathname === '/' ||
    pathname === '/index.html' ||
    pathname === '/library' ||
    pathname === '/library/'
  )
    return { kind: 'list' };
  if (pathname === '/devices' || pathname === '/connect')
    return { kind: 'devices', connect: pathname === '/connect' };
  if (pathname === '/storage') return { kind: 'storage' };
  if (pathname === '/members') return { kind: 'members' };
  const embed = /^\/embed\/(artboard|document)\/([\w-]{1,64})\/?$/.exec(pathname);
  if (embed) return { kind: 'embed', type: embed[1] as 'artboard' | 'document', id: embed[2]! };
  if (pathname.startsWith('/embed/')) return { kind: 'unknown' };
  // One segment after /preview is a dev server preview; two are a read-only artifact preview.
  const dev = /^\/preview\/([a-z0-9][a-z0-9-]{0,63})\/?$/.exec(pathname);
  if (dev) return { kind: 'devPreview', id: dev[1]! };
  const preview = pathname.startsWith('/preview/');
  const match = /^\/([^/]+)\/([^/]+)\/?$/.exec(
    preview ? pathname.slice('/preview'.length) : pathname,
  );
  if (!match) return { kind: 'unknown' };
  const [, type = '', id = ''] = match;
  if (!isArtifactType(type) || !isArtifactLocator(id)) return { kind: 'unknown' };
  return { kind: preview ? 'preview' : 'artifact', type, id };
}

export const canonicalPath = (pathname: string, canonical: string) =>
  pathname.startsWith('/embed/') ? `/embed${canonical}` : canonical;
