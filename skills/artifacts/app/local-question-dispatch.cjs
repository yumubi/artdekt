'use strict';

const { createHash, randomBytes, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const SESSION = /^[a-z0-9][\w.-]{0,124}$/i;
const DOCUMENT = /^document\/[a-z0-9][a-z0-9-]*$/;
const hash = (value, encoding = 'hex') => createHash('sha256').update(value).digest(encoding);

function eachDocument(sources, visit) {
  for (const [project, artifacts] of sources) {
    for (const artifact of artifacts) {
      if (DOCUMENT.test(artifact)) visit(project, artifact);
    }
  }
}

const MESSAGE_BYTES = 3 * 1024;

function readCommand(project, artifact, recipient, id) {
  const quote =
    process.platform === 'win32'
      ? (value) => "'" + value.replaceAll("'", "''") + "'"
      : (value) => "'" + value.replaceAll("'", "'\\''") + "'";
  return `node ${quote(path.join(__dirname, 'artdekt.cjs'))} question-answer --project-dir ${quote(project)} --artifact ${artifact} --recipient ${recipient} --submission ${id} --json`;
}

function formatMessage(delivery, project, recipient) {
  const { artifact, revision, definition, answer } = delivery;
  const heading = `The human submitted an answer to Artdekt question ${JSON.stringify(definition.id)} in ${artifact}.\n`;
  const location = `Document revision: ${revision}\n`;
  const option = definition.options?.find(({ id }) => id === answer);
  const content = option
    ? `Selected option: ${JSON.stringify(option.label)} (ID ${JSON.stringify(answer)})`
    : `Answer: ${JSON.stringify(answer)}`;
  const full = heading + location + `Question: ${JSON.stringify(definition.prompt)}\n` + content;
  const command = readCommand(project, artifact, recipient, delivery.id);
  const inline = full + `\nRead the submitted answer again: ${command}`;
  return Buffer.byteLength(inline, 'utf8') <= MESSAGE_BYTES
    ? inline
    : heading + location + `Read the full submitted answer: ${command}`;
}

function asksCommand(project, artifact) {
  const quote =
    process.platform === 'win32'
      ? (value) => "'" + value.replaceAll("'", "''") + "'"
      : (value) => "'" + value.replaceAll("'", "'\\''") + "'";
  return `node ${quote(path.join(__dirname, 'artdekt.cjs'))} comment list --json --project-dir ${quote(project)} --artifact ${artifact} --section asks --detail`;
}

// One message for a whole page of answers: each answer inline while it fits, the read command always.
function formatPage(delivery, project) {
  const { artifact, revision, answers } = delivery;
  const heading = `The human submitted ${answers.length} answer${answers.length === 1 ? '' : 's'} to the asks in ${artifact}.\n`;
  const location = `Document revision: ${revision}\n`;
  const settle =
    'Apply each answer within the current task and permissions, then settle it with comment note --ask <id> --text <what changed>. Never invent an answer.\n';
  const lines = answers.map(({ id, prompt, answer, label }) =>
    label
      ? `- ${JSON.stringify(id)} ${JSON.stringify(prompt)}: ${JSON.stringify(label)} (ID ${JSON.stringify(answer)})`
      : `- ${JSON.stringify(id)} ${JSON.stringify(prompt)}: ${JSON.stringify(answer)}`,
  );
  const read = `Read and settle them: ${asksCommand(project, artifact)}`;
  const full = heading + location + settle + lines.join('\n') + '\n' + read;
  return Buffer.byteLength(full, 'utf8') <= MESSAGE_BYTES
    ? full
    : heading + location + settle + read;
}

const validPage = (delivery) =>
  delivery.kind === 'asks' &&
  Array.isArray(delivery.answers) &&
  delivery.answers.length > 0 &&
  delivery.answers.every(
    (answer) =>
      answer &&
      typeof answer.id === 'string' &&
      typeof answer.prompt === 'string' &&
      typeof answer.answer === 'string' &&
      (answer.label === undefined || typeof answer.label === 'string'),
  );

/** Whether this project's running Hub delivers answers to local sessions (a loopback Hub only). */
function hasLocalQuestionDelivery(project) {
  try {
    const info = JSON.parse(
      fs.readFileSync(path.join(project, '.artdekt', 'artifacts', '.state', 'server-info'), 'utf8'),
    );
    return /^[a-f0-9]{32}$/.test(info.localQuestionProject) && typeof info.localUrl === 'string';
  } catch {
    return false;
  }
}

function createLocalQuestionDispatch(host, session) {
  if (!SESSION.test(session)) throw new Error('Artdekt feedback needs a valid session ID');
  const token = randomBytes(32).toString('hex');
  const recipient = hash(JSON.stringify([host, session]), 'base64url');
  const proof = hash(token);
  const receipts = new Map();
  const stateDir = (project) => path.join(project, '.artdekt', 'artifacts', '.state');
  const heartbeat = (project, artifact) =>
    path.join(
      stateDir(project),
      host + '-comment-watch',
      'questions',
      artifact,
      session + '.alive',
    );

  function update(sources) {
    eachDocument(sources, (project, artifact) => {
      const file = heartbeat(project, artifact);
      const temporary = file + '.' + randomUUID() + '.tmp';
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
        fs.writeFileSync(temporary, Date.now() + ' ' + proof, { mode: 0o600, flag: 'wx' });
        fs.renameSync(temporary, file);
      } catch {
        try {
          fs.rmSync(temporary, { force: true });
        } catch {
          // The temporary heartbeat is ignored by the Hub.
        }
      }
    });
  }

  function close(sources) {
    eachDocument(sources, (project, artifact) => {
      const file = heartbeat(project, artifact);
      try {
        if (fs.readFileSync(file, 'utf8').endsWith(' ' + proof)) fs.rmSync(file, { force: true });
      } catch {
        // A remaining heartbeat expires without another write.
      }
    });
  }

  function endpoint(project, artifact) {
    try {
      const info = JSON.parse(fs.readFileSync(path.join(stateDir(project), 'server-info'), 'utf8'));
      const local = new URL(info.localUrl);
      if (
        !/^[a-f0-9]{32}$/.test(info.localQuestionProject) ||
        info.root !== path.dirname(stateDir(project)) ||
        local.protocol !== 'http:' ||
        !['127.0.0.1', '[::1]', 'localhost'].includes(local.hostname) ||
        local.username ||
        local.password ||
        local.search ||
        local.hash
      )
        return null;
      return new URL(
        `/api/local/projects/${info.localQuestionProject}/${artifact}/questions/${recipient}`,
        local,
      ).href;
    } catch {
      return null;
    }
  }

  const post = (url) =>
    fetch(url, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token },
      redirect: 'error',
      signal: AbortSignal.timeout(1500),
    });

  async function acknowledge(url, id) {
    receipts.set(url, id);
    try {
      const response = await post(url + '/' + id);
      if (response.ok || response.status === 409) receipts.delete(url);
    } catch {
      // Retry the receipt before polling this document again.
    }
  }

  async function next(sources) {
    const targets = [];
    eachDocument(sources, (project, artifact) => {
      const url = endpoint(project, artifact);
      if (url) targets.push({ url, artifact, project });
    });
    for (const { url, artifact, project } of targets) {
      try {
        const previous = receipts.get(url);
        if (previous) {
          await acknowledge(url, previous);
          continue;
        }
        const response = await post(url);
        if (!response.ok) continue;
        const { delivery } = await response.json();
        if (
          !delivery ||
          delivery.artifact !== artifact ||
          !/^[a-f0-9-]{36}$/.test(delivery.id) ||
          !/^sha256:[a-f0-9]{64}$/.test(delivery.revision) ||
          !(
            validPage(delivery) ||
            (typeof delivery.definition?.id === 'string' &&
              typeof delivery.definition.prompt === 'string' &&
              typeof delivery.answer === 'string')
          )
        )
          continue;
        return {
          artifact,
          message:
            delivery.kind === 'asks'
              ? formatPage(delivery, project)
              : formatMessage(delivery, project, recipient),
          acknowledge: () => acknowledge(url, delivery.id),
        };
      } catch {
        // A local Hub may be restarting. Keep polling while the session is subscribed.
      }
    }
  }

  return { close, next, update };
}

module.exports = { createLocalQuestionDispatch, hasLocalQuestionDelivery };
