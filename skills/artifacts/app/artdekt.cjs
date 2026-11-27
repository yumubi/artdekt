#!/usr/bin/env node
'use strict';

const { spawn, spawnSync } = require('node:child_process');
const nodeCrypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const win32 = process.platform === 'win32';

function nodeRuntime() {
  // Embedded hosts can expose Node APIs while execPath points to the host itself.
  const nativeNode =
    !process.versions.bun &&
    !process.versions.electron &&
    /^node(?:\.exe)?$/i.test(path.basename(process.execPath));
  return nativeNode ? process.execPath : 'node';
}

function localVersion() {
  const hash = nodeCrypto.createHash('sha256');
  for (const name of ['cli.cjs', 'server.cjs']) {
    try {
      hash.update(`${name}\0`);
      hash.update(fs.readFileSync(path.join(__dirname, name)));
    } catch {}
  }
  return `local-${hash.digest('hex').slice(0, 12)}`;
}

function ownerPid() {
  if (win32) return null;
  const result = spawnSync('ps', ['-o', 'ppid=', '-p', String(process.ppid)], { encoding: 'utf8' });
  const parent = Number((result.stdout || '').trim());
  return Number.isInteger(parent) && parent > 1 ? parent : process.ppid;
}

function main() {
  // Standalone copies can carry just the launcher and the compiled CLI.
  if (fs.existsSync(path.join(__dirname, 'process-label.cjs'))) {
    require('./process-label.cjs').labelProcess('Launcher');
  }
  const cli = path.join(__dirname, 'cli.cjs');
  if (!fs.existsSync(cli)) {
    throw new Error(
      'Artdekt has not been built. Run pnpm install --frozen-lockfile and pnpm build in the artifacts directory. No upstream package will be downloaded.',
    );
  }
  const args = process.argv.slice(2);
  const end = args.indexOf('--');
  const flags = end === -1 ? args : args.slice(0, end);
  const separateReceipt = /^(?!(?:codex|claude):)[a-z][a-z0-9-]*:/;
  const localSessionReceipt =
    args[0] === 'comment' &&
    (args[1] === 'list' || args[1] === 'read') &&
    flags.some((arg, index) =>
      separateReceipt.test(
        arg.startsWith('--session=')
          ? arg.slice(10)
          : arg === '--session'
            ? flags[index + 1] || ''
            : '',
      ),
    );
  const readOnly =
    args[0] === 'skills' ||
    args[0] === 'feedback-host' ||
    flags.includes('--help') ||
    flags.includes('-h') ||
    args[0] === '--version' ||
    args[0] === '-v' ||
    (args[0] === 'remote' && args[1] === 'status') ||
    localSessionReceipt;
  const watch =
    !readOnly &&
    !process.env.ARTDEKT_FEEDBACK_SESSION &&
    (process.env.CODEX_THREAD_ID || process.env.CLAUDE_CODE_SESSION_ID);
  const explicitStart =
    watch &&
    args[0] === 'start' &&
    flags.some((arg) => arg === '--artifact' || arg.startsWith('--artifact='));
  const subscribe = (register) => {
    try {
      register(require('./comment-subscriptions.cjs'));
    } catch (error) {
      console.error(JSON.stringify({ type: 'comment-watch-error', message: error.message }));
    }
  };
  if (watch && !explicitStart) subscribe(({ register }) => register(flags));
  const env = {
    ...process.env,
    ARTDEKT_ARTIFACTS_COMMAND: `node "${__filename}"`,
    ARTDEKT_ARTIFACTS_RESOLVE_ROOT: '1',
    ARTDEKT_ARTIFACTS_VERSION: localVersion(),
  };
  const given = Number(env.ARTDEKT_ARTIFACTS_OWNER);
  const owner = Number.isInteger(given) && given > 1 ? given : ownerPid();
  if (owner) env.ARTDEKT_ARTIFACTS_OWNER = String(owner);
  const child = spawn(nodeRuntime(), [cli, ...args], {
    env,
    stdio: explicitStart ? ['inherit', 'inherit', 'inherit', 'ipc'] : 'inherit',
  });
  if (explicitStart) {
    child.on('message', (message) => {
      if (message?.type === 'artifact-opened')
        subscribe(({ registerOpened }) => registerOpened(message.project, message.artifact));
    });
  }
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
  child.on('error', (error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
  child.on('close', (code, signal) => {
    process.exitCode = code ?? (signal ? 1 : 0);
  });
}

module.exports = { nodeRuntime };

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(JSON.stringify({ error: error.message }));
    process.exitCode = 1;
  }
}
