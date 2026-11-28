import fs from 'node:fs';
import path from 'node:path';

import { listArtifacts, resolveArtifactDir } from '../server/artifacts';
import { readSlideDeck } from '../server/slides';
import { SLIDE_DECK_FILE } from '../shared/slides';
import { SLIDE_HTML_FILE } from '../shared/slides-html';
import { STORYBOARD_FILE } from '../shared/storyboard';
import type { ArtifactType } from '../shared/types';
import { WHITEBOARD_SCENE_FILE } from '../shared/whiteboard';
import type { CommandSpec } from './command';
import { ARTIFACT_ERROR, ARTIFACT_PATTERN, CliError, projectPaths } from './paths';

const PRIMARY: Record<ArtifactType, string> = {
  document: 'doc.xml',
  html: 'index.html',
  artboard: 'canvas.json',
  slides: SLIDE_DECK_FILE,
  storyboard: STORYBOARD_FILE,
  whiteboard: WHITEBOARD_SCENE_FILE,
};

const XML_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** Headings of a LiteXML document in order, with their block ids. */
export function documentOutline(xml: string) {
  const outline: { id: string | null; level: number; text: string }[] = [];
  const heading = /<h([1-6])\b([^>]*)>([\s\S]*?)<\/h\1\s*>/g;
  for (let match = heading.exec(xml); match; match = heading.exec(xml)) {
    const id = /\bid\s*=\s*"([^"]*)"/.exec(match[2]!)?.[1] ?? null;
    const text = match[3]!
      .replaceAll(/<[^>]*>/g, '')
      .replaceAll(/&(amp|lt|gt|quot|apos);/g, (_, name: string) => XML_ENTITIES[name]!)
      .replaceAll(/\s+/g, ' ')
      .trim();
    outline.push({ id, level: Number(match[1]), text });
  }
  return outline;
}

function primaryFile(dir: string, type: ArtifactType) {
  const primary = path.join(dir, PRIMARY[type]);
  if (type === 'slides' && !fs.existsSync(primary)) {
    const html = path.join(dir, SLIDE_HTML_FILE);
    if (fs.existsSync(html)) return html;
  }
  return primary;
}

function readText(file: string) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/** A light title reader: the CLI must not load the document engine just to list artifacts. */
function titleFor(dir: string, type: ArtifactType, id: string) {
  try {
    if (type === 'slides') return readSlideDeck(dir).deck.title || id;
    const text = readText(primaryFile(dir, type));
    if (text == null) return id;
    if (type === 'document') return documentOutline(text)[0]?.text || id;
    if (type === 'html') {
      const title = /<title\b[^>]*>([\s\S]*?)<\/title\s*>/i
        .exec(text)?.[1]
        ?.replaceAll(/\s+/g, ' ')
        .trim();
      return title || id;
    }
    const value: unknown = JSON.parse(text);
    if (value && typeof value === 'object' && 'title' in value && typeof value.title === 'string')
      return value.title.trim() || id;
  } catch {
    // Unreadable sources fall back to the id.
  }
  return id;
}

export const getCommand: CommandSpec = {
  name: 'get',
  summary: 'List local artifacts or read one, without starting a server',
  usage: ['[options]', '--artifact <type>/<id> [--source]'],
  details:
    'Without --artifact, lists the artifacts in this project. With --artifact, prints its title and file; a document also gets its heading outline. --source adds the complete native file. Reading never consumes feedback.',
  positionals: 1,
  options: {
    artifact: { type: 'string', value: '<type>/<id>', help: 'Read this local artifact' },
    source: { type: 'boolean', help: 'Include the complete native source file' },
  },
  run: async ({ values, positionals, projectDir }, emit) => {
    if (positionals.length)
      throw new CliError(
        'Cloud links are not supported. Read local artifacts with --artifact, or use pull for a self-hosted server.',
      );
    const { root } = projectPaths(projectDir);
    const artifact = values.artifact as string | undefined;
    if (!artifact) {
      const { artifacts, warnings } = listArtifacts(root);
      emit({
        type: 'artifacts',
        artifacts: artifacts.map(({ type, id, dir }) => ({
          artifact: `${type}/${id}`,
          title: titleFor(dir, type, id),
          file: primaryFile(dir, type),
        })),
        warnings,
      });
      return 0;
    }
    if (!ARTIFACT_PATTERN.test(artifact)) throw new CliError(ARTIFACT_ERROR);
    const [type, id] = artifact.split('/') as [ArtifactType, string];
    const dir = resolveArtifactDir(root, type, id);
    if (!dir) throw new CliError(`${artifact} not found`);
    const file = primaryFile(dir, type);
    let source: string | null = null;
    try {
      source = fs.readFileSync(file, 'utf8');
    } catch {
      // A folder without its main file still reports its title and location.
    }
    emit({
      type: 'artifact',
      artifact,
      title: titleFor(dir, type, id),
      file,
      ...(type === 'document' && source != null ? { outline: documentOutline(source) } : {}),
      ...(values.source ? { source } : {}),
    });
    return 0;
  },
  view: (value) =>
    value.type === 'artifacts'
      ? { items: value.artifacts as Record<string, unknown>[] }
      : value.type === 'artifact'
        ? { scalar: String(value.file) }
        : null,
  text: (value) => {
    if (value.type === 'artifacts')
      return (
        (value.artifacts as { artifact: string; title: string }[])
          .map((item) => `${item.artifact}\t${item.title}`)
          .join('\n') || 'No artifacts.'
      );
    if (value.type !== 'artifact') return null;
    const lines = [`${value.artifact}: ${value.title}`, String(value.file)];
    for (const item of (value.outline as { level: number; text: string }[] | undefined) ?? [])
      lines.push(`${'  '.repeat(item.level - 1)}- ${item.text}`);
    if (typeof value.source === 'string') lines.push('', value.source);
    return lines.join('\n');
  },
};
