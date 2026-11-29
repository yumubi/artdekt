import type http from 'node:http';
import path from 'node:path';

import type { AskActor } from '../../shared/feedback';
import type { ServerContext } from '../context';
import { documentQuestions } from '../document-codec';
import {
  answerAsk,
  askStates,
  askSummary,
  noteAsk,
  submitAsks,
  withdrawAsks,
} from '../feedback/asks';
import { writeAsksMarker } from '../feedback/asks-marker';
import { feedbackError, feedbackStore } from '../feedback/store';
import { sendJson } from '../http';
import {
  readRemoteArtifact,
  readRemoteArtifactAddress,
  RemoteTransferError,
} from '../remote-transfer';
import { requestStorageAdmission } from '../storage/request-admission';

const SESSION = /^[A-Z0-9][\w.:-]{0,127}$/i;
export const ASK_OPS = [
  'ask-list',
  'ask-answer',
  'ask-submit',
  'ask-withdraw',
  'ask-note',
] as const;

const field = (fields: Record<string, unknown>, name: string, limit: number) => {
  const value = fields[name];
  if (typeof value !== 'string' || value.length > limit)
    return feedbackError('invalid_ask_request', `${name} is required`, 400);
  return value;
};

/**
 * Asks answered, submitted and settled from the terminal, in the same feedback store and with
 * the same rules as the page. The Hub hands every project where that store lives.
 */
export async function serveAgentAsks(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: ServerContext,
  id: string,
  fields: Record<string, unknown>,
  agent: string | undefined,
) {
  try {
    const home = ctx.mount?.feedbackHome;
    const projectId = ctx.mount?.feedbackProject;
    if (!home || !projectId)
      return feedbackError(
        'asks_unavailable',
        'Asks are kept by the Artdekt Hub; start the server through the launcher and run this again',
        409,
      );
    const project = path.resolve(ctx.root, '../..');
    const artifact = `document/${id}`;
    const session = await ctx.documents.open(id);
    if (!session) return feedbackError('artifact_not_found', `${artifact} not found`, 404);
    await session.settled();
    const definitions = documentQuestions(session.state());
    const plain = definitions.filter((definition) => !definition.approve);
    const address = readRemoteArtifactAddress(project, artifact);
    const store = feedbackStore(home, projectId);
    const data = store.load();
    const by: AskActor = {
      kind: 'agent',
      name: agent ?? 'Agent',
      ...(typeof fields.session === 'string' && SESSION.test(fields.session)
        ? { session: fields.session }
        : {}),
    };
    const save = () => store.save(data, requestStorageAdmission(req) ?? (() => undefined));
    const summary = () => askSummary(data, artifact, definitions, address);
    switch (fields.op) {
      case 'ask-list': {
        return sendJson(res, 200, {
          type: 'asks',
          artifact,
          items: askStates(data, artifact, plain, address),
          summary: summary(),
        });
      }
      case 'ask-answer': {
        const ask = field(fields, 'id', 64);
        const kind = fields.kind;
        const definition = definitions.find((item) => item.id === ask);
        if (definition && !definition.approve) {
          if (kind === 'choice' && !definition.options)
            feedbackError('ask_needs_text', `Ask ${ask} takes a written answer: use --text`, 400);
          if (kind === 'text' && definition.options)
            feedbackError(
              'ask_needs_choice',
              `Ask ${ask} takes one of its options: use --choice ${definition.options.map((option) => option.id).join('|')}`,
              400,
            );
        }
        const answer = kind === 'clear' ? '' : field(fields, 'answer', 4000);
        const item = answerAsk(data, artifact, definitions, { id: ask, answer, by }, address);
        save();
        return sendJson(res, 200, { type: 'ask-answered', artifact, item, summary: summary() });
      }
      case 'ask-submit': {
        await session.flush(requestStorageAdmission(req));
        const revision = readRemoteArtifact(project, artifact).revision;
        if (!revision) return feedbackError('artifact_not_found', `${artifact} not found`, 404);
        const submission = submitAsks(
          data,
          artifact,
          definitions,
          { revision, by, now: Date.now() },
          address,
        );
        save();
        writeAsksMarker(project, id, submission);
        return sendJson(res, 200, {
          type: 'asks-submitted',
          artifact,
          submission: submission.id,
          asks: submission.answers.map((entry) => entry.definition.id),
          summary: summary(),
        });
      }
      case 'ask-withdraw': {
        const submission = withdrawAsks(data, artifact, address);
        save();
        writeAsksMarker(project, id, submission);
        return sendJson(res, 200, {
          type: 'asks-withdrawn',
          artifact,
          submission: submission.id,
          asks: submission.answers.map((entry) => entry.definition.id),
          summary: summary(),
        });
      }
      case 'ask-note': {
        const item = noteAsk(
          data,
          artifact,
          definitions,
          { id: field(fields, 'id', 64), text: field(fields, 'text', 4000), by, now: Date.now() },
          address,
        );
        save();
        return sendJson(res, 200, { type: 'ask-settled', artifact, item, summary: summary() });
      }
      default: {
        return feedbackError('invalid_ask_request', 'Unknown ask op', 400);
      }
    }
  } catch (error) {
    if (error instanceof RemoteTransferError)
      return sendJson(res, error.status, { code: error.code, error: error.message });
    throw error;
  }
}
