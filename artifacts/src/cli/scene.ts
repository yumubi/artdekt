import type { CommandSpec } from './command';
import { quoted } from './comment';
import { CliError, invocation } from './paths';
import { serverClient } from './server';

const WHITEBOARD = /^whiteboard\/[a-z0-9][a-z0-9-]*$/;

interface PageEntry {
  elements: number;
  frames: string[];
  id: string;
  title: string;
  unreadable?: true;
}

export const sceneCommand: CommandSpec = {
  name: 'scene',
  summary: 'Read a whiteboard: its render and a structure summary (needs a running server)',
  usage: ['--artifact whiteboard/<id> [--page <pageId>] [--frame <frameId>]'],
  details:
    'Prints the scene version and whether a render exists, then one line per frame, element and arrow, with who drew each. On a whiteboard with several pages it lists the pages; --page or --frame reads one.',
  options: {
    artifact: { type: 'string', value: 'whiteboard/<id>', help: 'The whiteboard' },
    page: {
      type: 'string',
      value: '<pageId>',
      help: 'Read this page of a whiteboard with several pages',
    },
    frame: {
      type: 'string',
      value: '<frameId>',
      help: 'Only this frame and the arrows touching it, on whichever page holds it',
    },
  },
  async run({ values, projectDir }, emit) {
    const artifact = values.artifact as string | undefined;
    if (!artifact || !WHITEBOARD.test(artifact))
      throw new CliError('--artifact must be whiteboard/<id>');
    const server = serverClient(projectDir);
    const { status, json } = await server.call('POST', `/api/agent/${artifact}/scene`, {
      ...(typeof values.page === 'string' ? { page: values.page } : {}),
      ...(typeof values.frame === 'string' ? { frame: values.frame } : {}),
    });
    if (status === 404 && typeof json.error !== 'string')
      throw new CliError(
        `The running artifacts server is older than this CLI. Run \`${invocation()} start --project-dir ${server.project}\` to replace it, then run this again.`,
      );
    if (status < 200 || status >= 300) throw new CliError(json.error || `HTTP ${status}`);
    const read = (page: string) =>
      [
        invocation(),
        ...['scene', '--artifact', artifact, '--page', page, '--project-dir', server.project].map(
          quoted,
        ),
      ].join(' ');
    emit({
      type: 'scene',
      ...json,
      ...(Array.isArray(json.pages)
        ? {
            next: (json.pages as PageEntry[]).map(({ id }) => ({
              label: `Read ${id}`,
              command: read(id),
            })),
          }
        : {}),
    });
    return 0;
  },
  view: (value) =>
    value.type === 'scene' && Array.isArray(value.pages)
      ? { items: value.pages as Record<string, unknown>[] }
      : null,
  text(value) {
    if (value.type !== 'scene') return null;
    const head = [
      `Scene: ${value.artifact}`,
      ...(value.page ? [`Page: ${value.page}`] : []),
      `Version: ${value.sceneVersion}`,
      `Render: ${value.render}`,
    ];
    if (Array.isArray(value.pages))
      return [
        ...head,
        ...(value.pages as PageEntry[]).map(
          ({ id, title, elements, frames, unreadable }) =>
            `  page ${id} ${JSON.stringify(title)} · ${unreadable ? 'unreadable' : `${elements} elements · frames ${frames.join(', ') || 'none'}`}`,
        ),
        ...((value.next as { label: string; command: string }[]) ?? []).map(
          ({ label, command }) => `${label}: ${command}`,
        ),
      ].join('\n');
    const lines = (value.lines as string[]) ?? [];
    return [...head, ...(lines.length ? lines.map((line) => `  ${line}`) : ['  (empty)'])].join(
      '\n',
    );
  },
};
