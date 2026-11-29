import { createHash } from 'node:crypto';

import type { Thread } from '../shared/comments';
import { resolveArtifactAddress } from './artifact-address';
import type { ServerContext } from './context';
import { readFeedbackComments } from './feedback/comments';

/** A human review in a verify report: the artboard verify group it points at, and that group's verdict. */
export interface VerifyClaim {
  /** The artboard directory ID, when the reference still resolves. */
  artboard?: string;
  group: string;
  id: string;
  status: 'pending' | 'pass' | 'reject' | 'missing';
  target: string;
  title: string;
}

/** An unverified item: open until a waive comment stands on its block. */
export interface VerifyGap {
  id: string;
  status: 'open' | 'waived';
  threadId?: string;
  title: string;
}

/** Stable across regenerations: the same artboard and group always name the same claim. */
export const claimId = (target: string, group: string) =>
  `review-${createHash('sha256').update(`${target}\0${group}`).digest('hex').slice(0, 8)}`;

const UNVERIFIED = new Set(['未验证', 'Unverified']);

type Node = {
  $?: { blockId?: string };
  children?: Node[];
  reference?: {
    type: string;
    target: string;
    focus?: { kind: string; id: string };
    reviewGroups?: string[];
  };
  tag?: string;
  text?: string;
  type?: string;
};

const textOf = (node: Node): string => node.text ?? (node.children ?? []).map(textOf).join('');

/** A thread still waiving its block: any message not deleted keeps it. */
const waiver = (threads: Thread<unknown>[], blockId: string) =>
  threads.find(
    (thread) =>
      (thread.anchor as { blockId?: string; verdict?: string }).blockId === blockId &&
      (thread.anchor as { verdict?: string }).verdict === 'waived' &&
      thread.messages.some((message) => !message.deleted),
  );

export async function verifyItems(ctx: ServerContext, id: string) {
  const session = await ctx.documents.open(id);
  if (!session) throw new Error(`document/${id} not found`);
  await session.settled();
  const blocks = session.state().root.children as Node[];
  const claims = new Map<string, VerifyClaim>();
  const gaps: VerifyGap[] = [];
  const threads = readFeedbackComments(ctx.root, 'document', id);
  let unverifiedSection = false;
  let legacyGaps = false;
  for (const block of blocks) {
    if (block.type === 'heading') {
      unverifiedSection = UNVERIFIED.has(textOf(block).trim());
      continue;
    }
    const reference = block.reference;
    if (block.type === 'artifact-reference' && reference?.type === 'artboard') {
      const groups =
        reference.reviewGroups ?? (reference.focus?.kind === 'group' ? [reference.focus.id] : []);
      for (const group of groups) {
        const claim = claimId(reference.target, group);
        if (claims.has(claim)) continue;
        claims.set(claim, {
          id: claim,
          target: reference.target,
          group,
          title: group,
          status: 'missing',
        });
      }
      continue;
    }
    if (block.type === 'paragraph' && unverifiedSection) {
      const blockId = block.$?.blockId;
      // Any id counts: verify-report writes the input's own gaps[].id or a gap- one from the title.
      if (!blockId) {
        legacyGaps = true;
        continue;
      }
      const thread = waiver(threads, blockId);
      gaps.push({
        id: blockId,
        title: textOf(block).split(' · ')[0]!.trim(),
        status: thread ? 'waived' : 'open',
        ...(thread ? { threadId: thread.id } : {}),
      });
    }
  }
  // Each claim's state is the artboard group's verdict; an artboard or group that is gone is missing.
  for (const claim of claims.values()) {
    let artboard: string | undefined;
    try {
      artboard = resolveArtifactAddress(ctx.root, 'artboard', claim.target, {
        mintMissing: false,
      })?.id;
    } catch {
      artboard = undefined;
    }
    if (!artboard) continue;
    claim.artboard = artboard;
    const group = (
      ctx.boardComments.groups(artboard) as {
        id: string;
        kind?: string;
        title?: string;
        verdict?: string;
      }[]
    ).find((entry) => entry.id === claim.group && (entry.kind ?? 'verify') === 'verify');
    if (!group) continue;
    claim.title = group.title ?? group.id;
    claim.status = (group.verdict as VerifyClaim['status']) ?? 'pending';
  }
  return { claims: [...claims.values()], gaps, legacyGaps };
}
