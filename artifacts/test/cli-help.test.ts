import { expect, test } from 'vitest';

import { commandHelp, rootHelp } from '../src/cli/command';
import { COMMANDS } from '../src/cli/commands';

test('root help lists every command with its summary and points at per-command help', () => {
  const help = rootHelp(COMMANDS);
  for (const command of COMMANDS)
    expect(help).toMatch(
      new RegExp(
        `^  ${command.name} +${command.summary.slice(0, 20).replaceAll(/[()]/g, '\\$&')}`,
        'm',
      ),
    );
  expect(help).toContain('artdekt <command> --help');
});

test('monitor is gone: the machine runs one server, managed from its home page', () => {
  expect(COMMANDS.map((command) => command.name)).not.toContain('monitor');
  expect(rootHelp(COMMANDS)).not.toMatch(/monitor/);
});

test.each(COMMANDS.map((command) => [command.name, command] as const))(
  '%s help documents every visible option it parses',
  (_name, command) => {
    const help = commandHelp(command);
    expect(help).toMatch(new RegExp(`^Usage: artdekt ${command.name}\\b`, 'm'));
    expect(help).not.toMatch(new RegExp(`^Usage: artdekt ${command.name} ${command.name}\\b`, 'm'));
    for (const [name, option] of Object.entries(command.options)) {
      if (option.help === undefined) continue;
      expect(help).toMatch(new RegExp(`^  --${name}\\b`, 'm'));
    }
    expect(help).toContain('--project-dir <path>');
    expect(help).toContain('-h, --help');
  },
);

test('comment help shows one usage line per action', () => {
  const comment = COMMANDS.find((command) => command.name === 'comment')!;
  const help = commandHelp(comment);
  for (const action of ['list', 'add', 'reply', 'resolve'])
    expect(help).toMatch(new RegExp(`artdekt comment ${action} +--artifact`));
});

test('self-hosted CLI retains local commands without official cloud or updater commands', () => {
  const names = COMMANDS.map((command) => command.name);
  expect(names).toEqual(
    expect.arrayContaining([
      'start',
      'stop',
      'check',
      'comment',
      'login',
      'logout',
      'link',
      'push',
      'pull',
      'watch',
    ]),
  );
  expect(names).not.toContain('publish');
  expect(names).not.toContain('update');
  expect(rootHelp(COMMANDS)).not.toMatch(/ryugi|official cloud/i);
});

test('start help names the ports the server actually tries', async () => {
  const { MAIN_PORTS } = await import('../src/server/ports');
  const start = COMMANDS.find((command) => command.name === 'start')!;
  expect(commandHelp(start)).toContain(`${MAIN_PORTS[0]}-${MAIN_PORTS.at(-1)}`);
});
