import { CLI_SCHEMA, type CommandSpec, envelope, type Format, LISTED_FORMATS } from './command';
import { CliError } from './paths';

export interface OutputOptions {
  fields?: string[];
  quiet: boolean;
  verbose: boolean;
}

/** Reads --fields, --quiet and --verbose from raw argv, before any command parses it. */
export function readOutputOptions(argv: string[]): OutputOptions {
  let fields: string[] | undefined;
  let quiet = false;
  let verbose = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--') break;
    if (arg === '--quiet') quiet = true;
    else if (arg === '--verbose') verbose = true;
    else if (arg === '--fields' || arg.startsWith('--fields=')) {
      const value = arg === '--fields' ? (argv[i + 1] ?? '') : arg.slice('--fields='.length);
      fields = value
        .split(',')
        .map((field) => field.trim())
        .filter(Boolean);
    }
  }
  return { fields, quiet, verbose };
}

function pick(item: Record<string, unknown>, fields: string[]) {
  return Object.fromEntries(
    fields.filter((key) => Object.hasOwn(item, key)).map((key) => [key, item[key]]),
  );
}

function cell(value: unknown) {
  if (value === undefined || value === null) return '';
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function tableText(items: Record<string, unknown>[]) {
  const columns = [...new Set(items.flatMap((item) => Object.keys(item)))];
  const rows = [columns, ...items.map((item) => columns.map((column) => cell(item[column])))];
  const widths = columns.map((_, index) => Math.max(...rows.map((row) => row[index]!.length)));
  return rows
    .map((row) =>
      row
        .map((value, index) => value.padEnd(widths[index]!))
        .join('  ')
        .trimEnd(),
    )
    .join('\n');
}

/**
 * The lines a successful result prints under --format brief|table|jsonl|raw, --fields or --quiet;
 * null leaves the result to the existing json/text output. Throws CliError for an unsupported
 * --quiet or an unknown field, which the caller reports like any other error.
 */
export function renderResult(
  command: CommandSpec | undefined,
  name: string,
  value: Record<string, unknown>,
  format: Format | null,
  output: OutputOptions,
  text: (value: Record<string, unknown>) => string,
): string[] | null {
  const view = command?.view?.(value) ?? null;
  if (output.quiet) {
    if (view?.scalar === undefined)
      throw new CliError(`quiet is not supported for ${name}. Supported: ${LISTED_FORMATS}`, {
        code: 'E_FORMAT_UNSUPPORTED',
      });
    return [view.scalar];
  }
  let items = view?.items;
  let data = value;
  if (output.fields) {
    if (!items)
      throw new CliError(`--fields needs listed items; ${name} lists none`, {
        code: 'E_ARGUMENT_INVALID',
      });
    const known = new Set(items.flatMap((item) => Object.keys(item)));
    const unknown = output.fields.filter((field) => !known.has(field));
    if (unknown.length)
      throw new CliError(
        `Unknown field for these items: ${unknown.join(', ')}. Fields: ${[...known].join(', ')}`,
        { code: 'E_ARGUMENT_INVALID' },
      );
    items = items.map((item) => pick(item, output.fields!));
    data = { items };
  }
  if (format === 'raw') return [JSON.stringify(data, null, 2)];
  if (format === 'jsonl') {
    const meta = JSON.stringify({ schema: CLI_SCHEMA, command: name, seq: 0, kind: 'meta' });
    if (!items) return [meta, JSON.stringify({ schema: CLI_SCHEMA, seq: 1, kind: 'result', data })];
    return [
      meta,
      ...items.map((item, index) =>
        JSON.stringify({
          schema: CLI_SCHEMA,
          collection: 'items',
          data: item,
          seq: index + 1,
          kind: 'item',
        }),
      ),
    ];
  }
  if (format === 'table') return items?.length ? [tableText(items)] : [text(value)];
  if (format === 'json') return output.fields ? [JSON.stringify(envelope(name, data))] : null;
  if (format === 'brief') return [text(value)];
  return output.fields ? [JSON.stringify(data)] : null;
}
