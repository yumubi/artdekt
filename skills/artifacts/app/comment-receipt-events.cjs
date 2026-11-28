'use strict';

const { createHash } = require('node:crypto');

const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('base64url');

function threadEvents(thread) {
  const events = [];
  thread.messages.forEach((message, index) => {
    if (message.author !== 'human') return;
    const key = `message:${message.id}`;
    events.push({
      key,
      version: digest([key, message.at, message.editedAt, message.deleted === true, message.text]),
      kind: index === 0 ? 'new-thread' : 'new-message',
      id: message.id,
      deleted: message.deleted === true,
    });
  });
  if ((thread.statusBy ?? 'human') === 'human') {
    events.push({
      key: 'status',
      version: digest([thread.status, thread.statusAt]),
      kind: thread.status === 'resolved' ? 'resolved' : 'reopened',
    });
  }
  return events;
}

function changedEvents(events, read) {
  return events.filter(({ key, version }) => !Object.hasOwn(read, key) || read[key] !== version);
}

// A human message an agent replied to after its last edit is answered, so other sessions skip it.
// A reply that lists `answers` (what its session had read) answers only those; an older reply
// without the list answers every human message before it.
function answeredIds(thread) {
  const answered = new Set();
  const stampOf = (message) => message.editedAt || message.at;
  const humans = thread.messages.filter((message) => message.author === 'human');
  for (const reply of thread.messages) {
    if (reply.author !== 'agent' || reply.deleted) continue;
    const cited = Array.isArray(reply.answers) ? new Set(reply.answers) : null;
    for (const message of humans)
      if (stampOf(message) < reply.at && (!cited || cited.has(message.id)))
        answered.add(message.id);
  }
  return answered;
}

function receiptChanges(thread, read) {
  const changes = new Set();
  const messageIds = [];
  const answered = answeredIds(thread);
  for (const event of changedEvents(threadEvents(thread), read)) {
    if (!('id' in event)) {
      changes.add(event.kind);
      continue;
    }
    if (answered.has(event.id) && !event.deleted) continue;
    const previouslyRead = Object.hasOwn(read, event.key);
    if (event.deleted) {
      if (previouslyRead) changes.add('deleted');
      continue;
    }
    changes.add(previouslyRead ? 'edited' : event.kind);
    messageIds.push(event.id);
  }
  if (changes.has('new-thread')) changes.delete('reopened');
  return { changes: [...changes], messageIds };
}

const readerKey = (scope, session) => digest([scope, session]);

module.exports = { digest, readerKey, receiptChanges, threadEvents };
