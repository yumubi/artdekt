import { execFile } from 'node:child_process';

import { labelProcess } from '../../../skills/artifacts/app/process-label.cjs';
import {
  commandHelp,
  envelope,
  type Format,
  type Options,
  parse,
  readFormat,
  rootHelp,
  wantsHelp,
} from './command';
import { COMMANDS } from './commands';
import { readOutputOptions, renderResult } from './output';
import { CliError } from './paths';
import { type Emit, start } from './start';

declare const CLI_VERSION: string;

const BROWSE_OPTIONS: Options = {
  'no-open': { type: 'boolean', help: 'Print the URL without opening a browser' },
};

function text(value: Record<string, unknown>) {
  if (typeof value.error === 'string')
    return `Error: ${typeof value.code === 'string' ? `${value.code}: ` : ''}${value.error}${value.nextStep ? `\nNext: ${value.nextStep}` : ''}`;
  for (const command of COMMANDS) {
    const line = command.text?.(value);
    if (line != null) return line;
  }
  if (typeof value.status === 'string')
    return value.status === 'stopped' ? 'Stopped.' : value.status.replaceAll('_', ' ');
  return JSON.stringify(value);
}

function openBrowser(url: string) {
  const command =
    process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '""', url] : [url];
  execFile(command, args, () => {});
}

async function browse(argv: string[], format: Format | null, emit: Emit) {
  const { values, positionals } = parse(argv, BROWSE_OPTIONS, 1);
  if (positionals.length && values['project-dir'])
    throw new CliError('Specify one project directory.');
  return start(
    {
      projectDir: (values['project-dir'] as string | undefined) ?? positionals[0] ?? process.cwd(),
      host: '127.0.0.1',
      open: false,
      foreground: true,
      background: false,
    },
    (value) => {
      if (typeof value.error === 'string') {
        console.error(value.error);
        return;
      }
      if (value.type !== 'server-started') return;
      if (format === 'json') emit(value);
      else {
        console.info(value.url);
        if (!value.reused) console.info('Press Ctrl+C to stop the server.');
      }
      if (!values['no-open']) openBrowser(value.url as string);
    },
  );
}

async function main(argv: string[]) {
  const [name, ...rest] = argv;
  const command = COMMANDS.find((candidate) => candidate.name === name);
  let format: Format | null = null;
  let formatError: CliError | null = null;
  try {
    format = readFormat(argv);
  } catch (err) {
    formatError = err as CliError;
  }
  const output = readOutputOptions(argv);
  const name_ = command?.name ?? 'open';
  const json =
    format === 'json' ||
    format === 'jsonl' ||
    format === 'raw' ||
    (format === null &&
      (argv.includes('--json') || (!command?.explicitJson && !process.stdout.isTTY)));
  const emit: Emit = (value) => {
    if (typeof value.error !== 'string') {
      const lines = renderResult(command, name_, value, format, output, text);
      if (lines) {
        for (const line of lines) console.info(line);
        return;
      }
    } else if (format === 'raw') {
      console.info(JSON.stringify(value));
      return;
    }
    const line = !json
      ? text(value)
      : JSON.stringify(
          format === 'json' || format === 'jsonl'
            ? envelope(command?.name ?? 'open', value)
            : value,
        );
    if (!json && typeof value.error === 'string') console.error(line);
    else console.info(line);
  };
  try {
    if (formatError) throw formatError;
    if (output.quiet && command && !command.view)
      throw new CliError(
        `quiet is not supported for ${command.name}. Supported: brief, table, json, jsonl, raw`,
        {
          code: 'E_FORMAT_UNSUPPORTED',
        },
      );
    if (command) {
      if (wantsHelp(rest)) {
        console.info(commandHelp(command));
        return 0;
      }
      return await command.run(parse(rest, command.options, command.positionals), emit);
    }
    if (name === '--version' || name === '-v') {
      console.info(CLI_VERSION);
      return 0;
    }
    if (name === '--help' || name === '-h') {
      console.info(rootHelp(COMMANDS, BROWSE_OPTIONS));
      return 0;
    }
    return await browse(argv, format, emit);
  } catch (err) {
    // Under --format json every result, an unexpected failure included, is one envelope.
    if (!(err instanceof CliError) && output.verbose) console.error((err as Error).stack);
    if (!(err instanceof CliError) && format === 'json') {
      emit({ error: (err as Error).message });
      return 1;
    }
    if (!(err instanceof CliError)) throw err;
    emit(err.message ? { error: err.message, ...err.fields } : err.fields);
    return err.code;
  }
}

labelProcess('CLI');
main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    console.info(JSON.stringify({ error: (err as Error).message }));
    process.exitCode = 1;
  },
);
