import { expect, test } from 'vitest';

import {
  agentAuthorOf,
  agentRevisionMessage,
  isAgentRevision,
  readableRevision,
} from '../src/shared/agent-revision';

test('a named agent revision keeps the agent: prefix the live playback recognizes', () => {
  // @haklex/rich-collab-loro plays an import as agent typing only when its message starts with "agent:".
  expect(agentRevisionMessage('+1 ~0 -0 blocks', 'Codex').startsWith('agent:')).toBe(true);
  expect(agentRevisionMessage('+1 ~0 -0 blocks', undefined)).toBe('agent: +1 ~0 -0 blocks');
});

test('any agent name round-trips, brackets and parentheses included', () => {
  for (const name of ['Codex', 'Claude Code', 'Claude (review)', 'a]b[c', '代理 🌱']) {
    const message = agentRevisionMessage('+0 ~1 -0 blocks', name);
    expect(isAgentRevision(message)).toBe(true);
    expect(agentAuthorOf(message)).toBe(name);
  }
});

test('revisions written in the earlier agent(<name>): form still name their agent', () => {
  expect(isAgentRevision('agent(Claude%20Code): +2 ~0 -0 blocks')).toBe(true);
  expect(agentAuthorOf('agent(Claude%20Code): +2 ~0 -0 blocks')).toBe('Claude Code');
  expect(agentAuthorOf('agent: +2 ~0 -0 blocks')).toBeUndefined();
  expect(isAgentRevision('human')).toBe(false);
});

test('a revision message reads with its agent name decoded', () => {
  expect(readableRevision(agentRevisionMessage('+1 ~0 -0 blocks', '代理 Claude'))).toBe(
    'agent: [代理 Claude] +1 ~0 -0 blocks',
  );
  expect(readableRevision('agent(Claude%20Code): +2 ~0 -0 blocks')).toBe(
    'agent: [Claude Code] +2 ~0 -0 blocks',
  );
  expect(readableRevision('agent: +1 ~0 -0 blocks')).toBe('agent: +1 ~0 -0 blocks');
  expect(readableRevision('human')).toBe('human');
  expect(readableRevision(undefined)).toBeUndefined();
});
