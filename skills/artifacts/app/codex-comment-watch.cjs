'use strict';

const { execFile, execFileSync } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { labelProcess } = require('./process-label.cjs');
const { createProjectPoll, formatRoundSummary, unreadCount } = require('./comment-watch.cjs');
const { createLocalCommentEvents } = require('./local-comment-events.cjs');
const {
  beatSources,
  projectRoot,
  register,
  subscriptionSources,
  UUID,
} = require('./comment-subscriptions.cjs');
const {
  createLocalQuestionDispatch,
  hasLocalQuestionDelivery,
} = require('./local-question-dispatch.cjs');
const { createSelectionDispatch } = require('./selection-dispatch.cjs');

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function endpoint(value) {
  if (
    typeof value !== 'string' ||
    [...value].some((char) => char.charCodeAt(0) < 33 || /\s/.test(char))
  )
    return null;
  if (value.startsWith('unix://')) return value;
  try {
    const url = new URL(value);
    return ['ws:', 'wss:'].includes(url.protocol) && !url.username && !url.password ? value : null;
  } catch {
    return null;
  }
}

function transportForProcess(executable, args, platform = process.platform) {
  const match = args.match(/--listen(?:=|\s+)(?:"([^"]+)"|'([^']+)'|(\S+))/);
  const listen = match && (match[1] || match[2] || match[3]);
  const remote = endpoint(listen);
  if (remote) return { remote, executable: 'codex' };
  const bundledDesktopCli =
    platform === 'darwin' &&
    /\/(?:ChatGPT|Codex)\.app\/Contents\/Resources\/codex-cli\/(?:CodexCLI\.app\/Contents\/MacOS|bin)\/codex$/.test(
      executable,
    );
  if (
    bundledDesktopCli &&
    /(?:^|\s)app-server(?:\s|$)/.test(args) &&
    (!listen || listen === 'stdio://')
  )
    return { executable };
  return listen ? null : undefined;
}

// Hooks do not receive the connection URL. Follow the launching host, never another thread's env ID.
function hostTransport() {
  if (process.platform === 'win32') return null;
  let pid = process.ppid;
  for (let i = 0; i < 8 && pid > 1; i++) {
    try {
      const info = execFileSync('ps', ['-p', String(pid), '-o', 'ppid=,comm='], {
        encoding: 'utf8',
        timeout: 1000,
      })
        .trim()
        .match(/^(\d+)\s+(\S.*)$/);
      if (!info) return null;
      if (path.basename(info[2]).startsWith('codex')) {
        const args = execFileSync('ps', ['-ww', '-p', String(pid), '-o', 'args='], {
          encoding: 'utf8',
          timeout: 1000,
        });
        const result = transportForProcess(info[2], args);
        if (result !== undefined) return result;
      }
      pid = Number(info[1]);
    } catch {
      return null;
    }
  }
  return null;
}

function context(input, env = process.env) {
  // CODEX_THREAD_ID can be inherited from the process that launched this Codex session.
  if (!UUID.test(input.session_id || '') || typeof input.cwd !== 'string') return null;
  const project = projectRoot(input.cwd);
  const data =
    env.PLUGIN_DATA || env.CLAUDE_PLUGIN_DATA || path.join(project, '.artdekt/artifacts/.state');
  return {
    session: input.session_id,
    project,
    file: path.join(data, 'codex-comment-watch', 'workers', `${input.session_id}.json`),
  };
}

function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

function claim(ctx) {
  fs.mkdirSync(path.dirname(ctx.file), { recursive: true });
  const state = {
    pid: process.pid,
    token: randomUUID(),
    project: ctx.project,
    session: ctx.session,
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = fs.openSync(ctx.file, 'wx', 0o600);
      try {
        fs.writeFileSync(fd, JSON.stringify(state));
      } finally {
        fs.closeSync(fd);
      }
      return state;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const previous = readJson(ctx.file);
      if (alive(previous?.pid)) return null;
      try {
        // A second startup can arrive while the first writes its ownership record.
        if (!previous && Date.now() - fs.statSync(ctx.file).mtimeMs < 5000) return null;
        if (readJson(ctx.file)?.token === previous?.token) fs.rmSync(ctx.file, { force: true });
      } catch {
        // A concurrent lifecycle hook may already have removed the stale record.
      }
    }
  }
  return null;
}

function commentMessage(event) {
  const skill = path.join(__dirname, '..', 'SKILL.md');
  const guide = path.join(__dirname, '..', `${event.artifact.split('/')[0]}.md`);
  const what =
    event.type === 'artdekt-choices'
      ? `Artdekt choices for round ${event.round} on ${event.artifact} were ${event.withdrawn ? 'withdrawn' : 'submitted'}.`
      : event.type === 'artdekt-asks'
        ? `The human submitted answers to the asks in ${event.artifact}.`
        : 'Artdekt review comments changed.';
  const summary = formatRoundSummary(event);
  const instruction = summary
    ? 'Review the submission and use the command for details when needed.'
    : event.instruction;
  return `${what} Local skill: ${JSON.stringify(skill)}; guide: ${JSON.stringify(guide)}. ${instruction}${summary}\nRun: ${event.command}`;
}

function queueArgs(transport, thread, message, tokenEnv) {
  const args = [
    'queue',
    ...(transport.remote ? ['--remote', transport.remote] : []),
    '--thread',
    thread,
    '--message',
    message,
    ...(transport.remote ? ['--resume'] : []),
  ];
  if (transport.remote && tokenEnv && /^[a-z_]\w*$/i.test(tokenEnv))
    args.push('--remote-auth-token-env', tokenEnv);
  return args;
}

function queueMessage(ctx, transport, message, signal) {
  return new Promise((resolve, reject) => {
    execFile(
      transport.executable,
      queueArgs(transport, ctx.session, message, process.env.ARTDEKT_CODEX_REMOTE_AUTH_TOKEN_ENV),
      {
        cwd: ctx.project,
        env: { ...process.env, CODEX_THREAD_ID: ctx.session, CODEX_SESSION_ID: ctx.session },
        signal,
        timeout: 15000,
        maxBuffer: 16384,
      },
      (error, stdout, stderr) => {
        if (error) reject(new Error(stderr.trim() || error.message));
        // Exit 0 acknowledges durable enqueue, even when --resume prints a warning: do not enqueue twice.
        else resolve({ receipt: stdout.trim(), warning: stderr.trim() });
      },
    );
  });
}

function notice(input, message) {
  process.stdout.write(
    `${JSON.stringify({
      hookSpecificOutput: {
        hookEventName: input.hook_event_name || 'SessionStart',
        additionalContext: message,
      },
    })}\n`,
  );
}

function watch(ctx, input) {
  const configured = endpoint(process.env.ARTDEKT_CODEX_REMOTE);
  const transport = configured ? { remote: configured, executable: 'codex' } : hostTransport();
  if (!transport) {
    notice(
      input,
      'Artdekt comment watch needs the current Codex App Server endpoint. Set ARTDEKT_CODEX_REMOTE for a host that does not expose --listen.',
    );
    return;
  }
  const state = claim(ctx);
  if (!state) return;
  if (transport.remote) state.remote = transport.remote;
  else state.transport = 'desktop-local-queue';
  fs.writeFileSync(ctx.file, JSON.stringify(state), { mode: 0o600 });
  const session = `codex:${ctx.session}`;
  const poll = createProjectPoll('Codex', session);
  const selections = createSelectionDispatch('codex', ctx.session);
  const questions = createLocalQuestionDispatch('codex', ctx.session);
  let questionSources = new Map();
  const pending = new Map();
  const controller = new AbortController();
  let running = false;
  let nextAttempt = 0;
  let failures = 0;
  let timer;
  const update = (fields) => {
    if (readJson(ctx.file)?.token === state.token)
      fs.writeFileSync(ctx.file, JSON.stringify({ ...state, ...fields }), { mode: 0o600 });
  };
  const stop = () => {
    clearInterval(timer);
    comments.close();
    controller.abort();
    questions.close(questionSources);
    if (readJson(ctx.file)?.token === state.token) fs.rmSync(ctx.file, { force: true });
    process.exit(0);
  };
  const tick = async () => {
    if (readJson(ctx.file)?.token !== state.token) return stop();
    const sources = subscriptionSources(ctx.project, 'codex', ctx.session);
    if (!running) {
      for (const { project, event } of poll(sources, comments.scope(sources))) {
        // A loopback Hub delivers submitted asks to Codex with the answers inline; otherwise the
        // watcher's event is the only way they arrive.
        if (event.type === 'artdekt-asks' && hasLocalQuestionDelivery(project)) continue;
        const slot = event.type === 'artdekt-asks' ? 'asks' : event.round;
        const key = JSON.stringify([project, event.artifact, slot]);
        pending.set(key, { project, event });
      }
    }
    beatSources(ctx.project, 'codex', ctx.session, sources);
    questionSources = sources;
    questions.update(sources);
    if (running || Date.now() < nextAttempt) return;
    let delivery;
    for (const item of pending) {
      const [key, { project, event }] = item;
      const artifacts = sources.get(project);
      if (!artifacts?.has('*') && !artifacts?.has(event.artifact)) {
        pending.delete(key);
        continue;
      }
      if (event.type === 'artdekt-comments') {
        const unread = unreadCount(project, event.artifact, 'Codex', session);
        if (unread === null) continue;
        if (!unread) {
          pending.delete(key);
          continue;
        }
      }
      delivery = item;
      break;
    }
    const selection = !delivery && selections(sources);
    running = true;
    try {
      const question = !selection && !delivery && (await questions.next(sources));
      if (!selection && !delivery && !question) return;
      const event = selection?.event ?? delivery?.[1].event;
      const message = question
        ? question.message
        : selection
          ? event.instruction
          : commentMessage(event);
      const { receipt, warning } = await queueMessage(ctx, transport, message, controller.signal);
      if (question) await question.acknowledge();
      else if (selection) selection.acknowledge();
      else pending.delete(delivery[0]);
      failures = 0;
      update({
        artifact: question ? question.artifact : event.artifact,
        receipt,
        warning,
        queuedAt: new Date().toISOString(),
      });
    } catch (error) {
      nextAttempt = Date.now() + Math.min(30000, 1000 * 2 ** failures++);
      update({ lastError: String(error.message).slice(0, 800) });
    } finally {
      running = false;
    }
  };
  const comments = createLocalCommentEvents(() => void tick());
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  timer = setInterval(tick, 1000);
  void tick();
}

function main() {
  labelProcess('Codex watcher');
  let input;
  try {
    input = JSON.parse(fs.readFileSync(0, 'utf8'));
  } catch {
    return;
  }
  const ctx = context(input);
  if (!ctx) return;
  if (process.argv[2] === 'stop') fs.rmSync(ctx.file, { force: true });
  else if (process.argv[2] === 'watch') watch(ctx, input);
}

module.exports = { context, endpoint, projectRoot, queueArgs, register, transportForProcess };
if (require.main === module) main();
