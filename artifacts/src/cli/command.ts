import { parseArgs } from 'node:util';

import { CliError } from './paths';
import type { Emit } from './start';

export interface OptionSpec {
  dashValue?: RegExp;
  help?: string;
  short?: string;
  type: 'string' | 'boolean';
  value?: string;
}

export type Options = Record<string, OptionSpec>;

export interface CommandInput {
  positionals: string[];
  projectDir: string;
  values: Record<string, string | boolean | undefined>;
}

export interface CommandSpec {
  details?: string;
  explicitJson?: boolean;
  name: string;
  options: Options;
  positionals?: number;
  run: (input: CommandInput, emit: Emit) => Promise<number> | number;
  summary: string;
  text?: (value: Record<string, unknown>) => string | null;
  usage?: string[];
  /** The listed items (for table, jsonl and --fields) and the single value --quiet prints. */
  view?: (value: Record<string, unknown>) => CommandView | null;
}

export interface CommandView {
  items?: Record<string, unknown>[];
  scalar?: string;
}

const BIN = 'artdekt';

export const COMMON: Options = {
  'project-dir': {
    type: 'string',
    value: '<path>',
    help: 'Project directory (default: current directory)',
  },
  'json': { type: 'boolean', help: 'Print one JSON line (default when not in a terminal)' },
  'format': {
    type: 'string',
    value: '<brief|table|json|jsonl|raw|text>',
    help: 'json: one artdekt.cli/v1 envelope per line; jsonl: a meta line, then one line per item; raw: the data without the envelope; table: items as aligned columns; brief or text: human-readable output',
  },
  'fields': {
    type: 'string',
    value: '<fields>',
    help: 'Keep only these item fields, separated by commas',
  },
  'quiet': { type: 'boolean', help: "Print only the command's single declared value" },
  'verbose': { type: 'boolean', help: 'Print diagnostic details on stderr' },
};

export const CLI_SCHEMA = 'artdekt.cli/v1';
export const FORMATS = ['json', 'text', 'brief', 'table', 'jsonl', 'raw'] as const;
/** What --quiet's refusal lists: the formats every command supports. */
export const LISTED_FORMATS = 'brief, table, json, jsonl, raw';
export type Format = (typeof FORMATS)[number];

/** Reads --format from raw argv; null when absent. Throws for values outside FORMATS. */
export function readFormat(argv: string[]): Format | null {
  let value: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--') break;
    if (arg === '--format') value = argv[i + 1] ?? '';
    else if (arg.startsWith('--format=')) value = arg.slice('--format='.length);
  }
  if (value === undefined) return null;
  if ((FORMATS as readonly string[]).includes(value)) return value as Format;
  throw new CliError(
    `Unknown --format value: ${value || '(empty)'}. Use one of: ${LISTED_FORMATS}, text.`,
  );
}

export function envelope(command: string, value: Record<string, unknown>) {
  return {
    schema: CLI_SCHEMA,
    command,
    outcome: typeof value.error === 'string' ? 'error' : 'success',
    data: value,
    next: [] as unknown[],
  };
}

const HELP_OPTION: Options = { help: { type: 'boolean', short: 'h', help: 'Show this help' } };

export function parse(args: string[], options: Options, positionals = 0) {
  const config = Object.fromEntries(
    Object.entries({ ...COMMON, ...options }).map(([name, { type, short }]) => [
      name,
      short ? { type, short } : { type },
    ]),
  );
  const normalized = [...args];
  for (let i = 0; i < normalized.length - 1; i++) {
    const flag = normalized[i]!;
    if (flag === '--') break;
    if (!flag.startsWith('--')) continue;
    const value = normalized[i + 1]!;
    if (
      options[flag.slice(2)]?.dashValue?.test(value) &&
      !(value.startsWith('--') && Object.hasOwn(config, value.slice(2)))
    )
      normalized.splice(i, 2, `${flag}=${value}`);
  }
  try {
    const parsed = parseArgs({
      args: normalized,
      options: config,
      allowPositionals: positionals > 0,
      strict: true,
    });
    if (parsed.positionals.length > positionals)
      throw new CliError(
        `Unexpected positional argument: ${parsed.positionals[positionals]}. Expected at most ${positionals} positional argument(s).`,
      );
    return {
      values: parsed.values as CommandInput['values'],
      positionals: parsed.positionals,
      projectDir: (parsed.values['project-dir'] as string | undefined) ?? process.cwd(),
    };
  } catch (err) {
    if (err instanceof CliError) throw err;
    const error = err as NodeJS.ErrnoException;
    if (error.code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION') {
      const flag = /'([^']+)'/.exec(error.message)?.[1];
      throw new CliError(flag ? `Unknown argument: ${flag}` : error.message);
    }
    throw new CliError(error.message);
  }
}

export function wantsHelp(args: string[]) {
  const end = args.indexOf('--');
  return (end === -1 ? args : args.slice(0, end)).some((arg) => arg === '--help' || arg === '-h');
}

function table(rows: [string, string][]) {
  const width = Math.max(...rows.map(([left]) => left.length)) + 2;
  return rows
    .map(([left, right]) =>
      `  ${left.padEnd(width)}${right.replaceAll('\n', `\n  ${' '.repeat(width)}`)}`.trimEnd(),
    )
    .join('\n');
}

export function optionRows(options: Options): [string, string][] {
  return Object.entries(options)
    .filter(([, option]) => option.help !== undefined)
    .map(([name, option]) => [
      `${option.short ? `-${option.short}, ` : ''}--${name}${option.value ? ` ${option.value}` : ''}`,
      option.help!,
    ]);
}

export function commandHelp(command: CommandSpec) {
  const usage = (command.usage ?? ['[options]']).map(
    (line, index) => `${index ? '       ' : 'Usage: '}${BIN} ${command.name} ${line}`,
  );
  return [
    usage.join('\n'),
    '',
    command.summary,
    ...(command.details ? ['', command.details] : []),
    '',
    'Options:',
    table(optionRows({ ...COMMON, ...command.options, ...HELP_OPTION })),
  ].join('\n');
}

export function rootHelp(commands: CommandSpec[], browseOptions: Options = {}) {
  return [
    `Usage: ${BIN} [project-directory] [--no-open]`,
    `       ${BIN} <command> [options]`,
    '',
    "Without a command, opens the project's artifacts in your browser and keeps the server",
    'running until Ctrl+C.',
    '',
    'Commands:',
    table(commands.map((command) => [command.name, command.summary])),
    '',
    `Run \`${BIN} <command> --help\` for a command's options.`,
    `Agents: run \`${BIN} skills get artifacts\`, then \`${BIN} skills get artifacts --reference remote.md\`.`,
    '',
    'Options:',
    table(
      optionRows({
        ...COMMON,
        ...browseOptions,
        version: { type: 'boolean', short: 'v', help: 'Print the version' },
        ...HELP_OPTION,
      }),
    ),
  ].join('\n');
}
