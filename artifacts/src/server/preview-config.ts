import fs from 'node:fs';
import path from 'node:path';

import {
  isLoopbackUrl,
  isPreviewId,
  LOOPBACK_URL_ERROR,
  PREVIEW_VIEWPORTS,
  type PreviewConfig,
  type PreviewViewport,
} from '../shared/preview';

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

/** Previews live beside the artifacts, not among them: `<project>/.artdekt/preview/<id>/`. */
export const previewDir = (project: string, id: string) =>
  path.join(project, '.artdekt', 'preview', id);

export function readPreviewConfig(project: string, id: string): PreviewConfig | null {
  if (!isPreviewId(id)) return null;
  try {
    const value = JSON.parse(
      fs.readFileSync(path.join(previewDir(project, id), 'preview.json'), 'utf8'),
    );
    if (
      !record(value) ||
      typeof value.url !== 'string' ||
      !isLoopbackUrl(value.url) ||
      !PREVIEW_VIEWPORTS.includes(value.viewport as PreviewViewport)
    )
      return null;
    return { version: 1, url: value.url, viewport: value.viewport as PreviewViewport };
  } catch {
    return null;
  }
}

export function writePreviewConfig(
  project: string,
  id: string,
  input: { url: string; viewport: PreviewViewport },
): PreviewConfig {
  if (!isPreviewId(id)) throw new Error('--id must be lowercase letters, digits and hyphens');
  if (!isLoopbackUrl(input.url)) throw new Error(LOOPBACK_URL_ERROR);
  const config: PreviewConfig = { version: 1, url: input.url, viewport: input.viewport };
  const dir = previewDir(project, id);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'preview.json');
  const staged = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(staged, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(staged, file);
  return config;
}

export function listPreviews(project: string): (PreviewConfig & { id: string })[] {
  let names: string[];
  try {
    names = fs.readdirSync(path.join(project, '.artdekt', 'preview'));
  } catch {
    return [];
  }
  return names
    .filter(isPreviewId)
    .sort()
    .flatMap((id) => {
      const config = readPreviewConfig(project, id);
      return config ? [{ id, ...config }] : [];
    });
}
