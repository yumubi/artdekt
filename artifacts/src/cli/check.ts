import type { CommandSpec } from './command';
import { moduleHint } from './modules';
import { ARTIFACT_ERROR, ARTIFACT_PATTERN, CliError, invocation } from './paths';
import { serverClient } from './server';
import type { Emit } from './start';

export interface CheckOptions {
  artifact?: string;
  page?: string;
  projectDir: string;
}

export async function check(options: CheckOptions, emit: Emit): Promise<number> {
  if (!options.artifact || !ARTIFACT_PATTERN.test(options.artifact))
    throw new CliError(ARTIFACT_ERROR);
  if (options.page !== undefined && !options.artifact.startsWith('whiteboard/'))
    throw new CliError('--page applies to whiteboards only');
  const server = serverClient(options.projectDir);
  const { status, json } = await server.call(
    'POST',
    `/api/agent/${options.artifact}/check`,
    options.page === undefined ? undefined : { page: options.page },
  );
  if (status === 404 && typeof json.error !== 'string') {
    throw new CliError(
      `The running artifacts server is older than this CLI. Run \`${invocation()} start --project-dir ${server.project}\` to replace it, then run this again.`,
    );
  }
  if (status < 200 || status >= 300) throw new CliError(json.error || `HTTP ${status}`);
  // A module hint is for the human's judgment: it shows up, but never as a warning to fix.
  const hint = moduleHint(server.project, options.artifact);
  emit({
    type: 'checked',
    artifact: options.artifact,
    ...json,
    ...(hint ? { hints: [hint] } : {}),
  });
  // 3 is the CLI's "issues found" code: an agent's script can tell there is something to fix.
  return Array.isArray(json.warnings) && json.warnings.length > 0 ? 3 : 0;
}

export function checkText(value: Record<string, unknown>): string | null {
  if (value.type !== 'checked') return null;
  const warnings = (value.warnings as string[] | undefined) ?? [];
  const pending = (value.pending as string[] | undefined) ?? [];
  const dynamic = (value.dynamic as Record<string, { ran?: boolean }> | undefined) ?? {};
  const recordings = (value.recordings as Record<string, { warning?: string }> | undefined) ?? {};
  const unrun = Object.entries(dynamic)
    .filter(([, block]) => block.ran === false)
    .map(([file]) => file);
  const lines = [
    ...warnings.map((warning) => `warning: ${warning}`),
    ...Object.entries(recordings).flatMap(([board, state]) =>
      state.warning ? [`warning: recording ${board}: ${state.warning}`] : [],
    ),
    ...(pending.length ? [`pending: ${pending.join(', ')}`] : []),
    ...(value.merging ? ['still merging the last edit; check again'] : []),
    ...(value.ran === false ? ['not run in a browser yet'] : []),
    ...(unrun.length ? [`not run in a browser yet: ${unrun.join(', ')}`] : []),
  ];
  const hints = ((value.hints as string[] | undefined) ?? []).map((hint) => `hint: ${hint}`);
  const head = lines.length
    ? `${value.artifact}\n${lines.join('\n')}`
    : `${value.artifact}: no warnings`;
  return [head, ...hints].join('\n');
}

export const checkCommand: CommandSpec = {
  name: 'check',
  summary:
    'Wait until the server has checked the latest write, then print its warnings (needs a running server)',
  usage: ['--artifact <type>/<id> [options]'],
  options: {
    artifact: { type: 'string', value: '<type>/<id>', help: 'The artifact to check' },
    page: {
      type: 'string',
      value: '<page-id>',
      help: 'Whiteboards: check only this page and the board-wide warnings',
    },
  },
  run: ({ values, projectDir }, emit) =>
    check(
      {
        projectDir,
        artifact: values.artifact as string | undefined,
        page: values.page as string | undefined,
      },
      emit,
    ),
  text: checkText,
};
