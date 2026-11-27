/**
 * Agent revisions are committed as `agent: <stats>` or, when the writer is known,
 * `agent(<encodeURIComponent(name)>): <stats>`.
 */
const AGENT_MESSAGE = /^agent(?:\(([^)]*)\))?:/;

export function agentRevisionMessage(stats: string, name: string | undefined) {
  return name ? `agent(${encodeURIComponent(name)}): ${stats}` : `agent: ${stats}`;
}

export function isAgentRevision(message: string | null | undefined) {
  return !!message && AGENT_MESSAGE.test(message);
}

/** The agent name recorded in a revision message, when there is one. */
export function agentAuthorOf(message: string | null | undefined) {
  const encoded = message ? AGENT_MESSAGE.exec(message)?.[1] : undefined;
  if (!encoded) return undefined;
  try {
    return decodeURIComponent(encoded) || undefined;
  } catch {
    return undefined;
  }
}
