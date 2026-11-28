/**
 * Agent revisions are committed as `agent: <stats>` or, when the writer is known,
 * `agent: [<encodeURIComponent(name)>] <stats>`. The `agent:` prefix must stay first:
 * @haklex/rich-collab-loro only plays an import as live agent typing when it sees it.
 * Builds between dc1c9a4 and this fix wrote `agent(<name>): <stats>`; those still parse.
 */
const AGENT_MESSAGE = /^agent:(?: \[([^\]]*)\])?/;
const LEGACY_NAMED = /^agent\(([^)]*)\):/;

export function agentRevisionMessage(stats: string, name: string | undefined) {
  return name ? `agent: [${encodeURIComponent(name)}] ${stats}` : `agent: ${stats}`;
}

export function isAgentRevision(message: string | null | undefined) {
  return !!message && (AGENT_MESSAGE.test(message) || LEGACY_NAMED.test(message));
}

/** The agent name recorded in a revision message, when there is one. */
export function agentAuthorOf(message: string | null | undefined) {
  const encoded = message
    ? (AGENT_MESSAGE.exec(message)?.[1] ?? LEGACY_NAMED.exec(message)?.[1])
    : undefined;
  if (!encoded) return undefined;
  try {
    return decodeURIComponent(encoded) || undefined;
  } catch {
    return undefined;
  }
}

/** The message as a person reads it: a named agent revision shows its decoded name. */
export function readableRevision(message: string | null | undefined) {
  if (!message) return message ?? undefined;
  const name = agentAuthorOf(message);
  if (!name) return message;
  const stats = message.replace(AGENT_MESSAGE, '').replace(LEGACY_NAMED, '').trimStart();
  return `agent: [${name}] ${stats}`;
}

/** Server bookkeeping (the empty root, stamped block ids) that no reader should see as an edit. */
const INTERNAL_PREFIX = 'internal: ';

export function internalRevisionMessage(what: string) {
  return `${INTERNAL_PREFIX}${what}`;
}

export function isInternalRevision(message: string | null | undefined) {
  return !!message && message.startsWith(INTERNAL_PREFIX);
}
