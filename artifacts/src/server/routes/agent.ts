import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';

import { diagramAnchor } from '../../shared/mermaid-anchors';
import { artifactKeyOf, artifactSignature, resolveArtifactDir } from '../artifacts';
import { agentAddOnBoard, asBoardAgentOp, boardFiles, boardSpecs } from '../board-comments';
import type { ServerContext } from '../context';
import { parseDocument } from '../document-codec';
import { asAgentOp, isId } from '../document-comments';
import { sendJson } from '../http';
import { remoteCommentCursor } from '../remote-identity';
import { RemoteTransferError } from '../remote-transfer';
import { artifactStateWarnings } from '../state';
import { requestStorageAdmission } from '../storage/request-admission';
import { verifyItems } from '../verify-items';
import { readWhiteboardPages } from '../whiteboard';
import { ASK_OPS, serveAgentAsks } from './agent-asks';
import { readCommentBody } from './comments';
import type { HttpRoute } from './table';

const API_AGENT_COMMENTS_ROUTE = /^\/api\/agent\/document\/([^/]+)\/comments$/;
const API_AGENT_BOARD_COMMENTS_ROUTE = /^\/api\/agent\/artboard\/([^/]+)\/comments$/;
const API_AGENT_CHECK_ROUTE = /^\/api\/agent\/([^/]+)\/([^/]+)\/check$/;
const CHECK_WATCH_WAIT_MS = 2_000;
const CHECK_MERGE_WAIT_MS = 60_000;
const COMMENT_SESSION = /^[A-Z0-9][\w.:-]{0,127}$/i;
const RECEIPT_TOKEN = /^[\w-]{43}$/;

function receiptInput(req: http.IncomingMessage, fields: Record<string, unknown>) {
  if (fields.op !== 'receipt-list' && fields.op !== 'confirm-read') return null;
  if (typeof fields.session !== 'string' || !COMMENT_SESSION.test(fields.session))
    throw new RemoteTransferError(
      400,
      'invalid_comment_session',
      'A valid comment session is required',
    );
  const reader = { scope: remoteCommentCursor(req, 'local'), session: fields.session };
  if (fields.op === 'receipt-list') return { reader, tokens: null };
  const tokens = fields.receipts;
  if (
    !Array.isArray(tokens) ||
    !tokens.every((token) => typeof token === 'string' && RECEIPT_TOKEN.test(token))
  )
    throw new RemoteTransferError(
      400,
      'invalid_comment_receipts',
      'Expected comment receipt tokens',
    );
  return { reader, tokens: tokens as string[], initialize: fields.initialize === true };
}

// A reply names the session that wrote it; the server cites what that session had read.
function replyReader(req: http.IncomingMessage, fields: Record<string, unknown>) {
  return typeof fields.session === 'string' && COMMENT_SESSION.test(fields.session)
    ? { scope: remoteCommentCursor(req, 'local'), session: fields.session }
    : undefined;
}

const agentName = (fields: Record<string, unknown>) =>
  typeof fields.agent === 'string' && fields.agent.length > 0 && fields.agent.length <= 100
    ? fields.agent
    : undefined;

// Top-level block ids, each with its Mermaid source when the block is a diagram.
const blockIdsOf = async (ctx: ServerContext, id: string, dir: string) => {
  await (await ctx.documents.open(id))?.flush();
  const state = parseDocument(fs.readFileSync(path.join(dir, 'doc.xml'), 'utf8'));
  return new Map(
    (
      state.root.children as { type?: string; diagram?: string; $?: { blockId?: string } }[]
    ).flatMap((block) =>
      block.$?.blockId
        ? [[block.$.blockId, block.type === 'mermaid' ? (block.diagram ?? '') : null] as const]
        : [],
    ),
  );
};

async function serveAgentComments(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: ServerContext,
  id: string,
) {
  const { root, documents } = ctx;
  const dir = resolveArtifactDir(root, 'document', id);
  if (!dir) {
    sendJson(res, 404, { error: `document/${id} not found` });
    return;
  }
  const body = await readCommentBody(req);
  const fields = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
  const agent = agentName(fields);
  const receipt = receiptInput(req, fields);
  if (receipt) {
    const admit = requestStorageAdmission(req);
    sendJson(
      res,
      200,
      receipt.tokens
        ? {
            confirmed: documents.confirmCommentReads(
              id,
              receipt.reader,
              receipt.tokens,
              admit,
              receipt.initialize,
            ),
          }
        : documents.receiptSnapshot(id, receipt.reader, fields.all === true, admit),
    );
    return;
  }
  if (fields.op === 'verify-items' || fields.op === 'waive') {
    const items = await verifyItems(ctx, id);
    if (fields.op === 'verify-items') {
      sendJson(res, 200, { type: 'verify-items', artifact: `document/${id}`, ...items });
      return;
    }
    const gap = items.gaps.find((entry) => entry.id === fields.gap);
    if (!gap) {
      sendJson(res, 400, {
        error: items.legacyGaps
          ? `document/${id} was generated before unverified items had IDs; generate the verification report again with verify-report`
          : `no unverified item ${String(fields.gap)} in document/${id}. Items: ${items.gaps.map((entry) => entry.id).join(', ') || 'none'}`,
      });
      return;
    }
    if (gap.threadId) {
      sendJson(res, 200, {
        type: 'gap-waived',
        artifact: `document/${id}`,
        gap: gap.id,
        threadId: gap.threadId,
        unchanged: true,
      });
      return;
    }
    const text = typeof fields.text === 'string' && fields.text.trim() ? fields.text : 'Waived';
    const written = documents.applyAgentCommentOp(
      id,
      { op: 'add', blockId: gap.id, quote: '', verdict: 'waived', text },
      agent,
      requestStorageAdmission(req),
    );
    sendJson(res, 200, {
      type: 'gap-waived',
      artifact: `document/${id}`,
      gap: gap.id,
      threadId: written.threadId,
    });
    return;
  }
  if ((ASK_OPS as readonly unknown[]).includes(fields.op)) {
    await serveAgentAsks(req, res, ctx, id, fields, agent);
    return;
  }
  if (fields.op === 'list') {
    sendJson(res, 200, {
      type: 'comments',
      artifact: `document/${id}`,
      threads: documents.listComments(
        id,
        remoteCommentCursor(req, agent ?? 'Agent'),
        fields.all === true,
        requestStorageAdmission(req),
      ),
    });
    return;
  }
  const parsed = asAgentOp(body);
  const reader = replyReader(req, fields);
  const op =
    parsed?.op === 'reply' && reader
      ? { ...parsed, answers: documents.readMessageIds(id, reader, parsed.threadId) }
      : parsed;
  if (!op) {
    sendJson(res, 400, {
      error:
        'not an agent comment op: use list, add {blockId, text}, reply {threadId, text} or resolve {threadId}; text must not be empty',
    });
    return;
  }
  if (op.op === 'add') {
    let blocks: Map<string, string | null>;
    try {
      blocks = await blockIdsOf(ctx, id, dir);
    } catch (err) {
      sendJson(res, 400, { error: `doc.xml could not be read: ${(err as Error).message}` });
      return;
    }
    const missing = (op.blockIds ?? [op.blockId]).find((blockId) => !blocks.has(blockId));
    if (missing) {
      sendJson(res, 400, { error: `no block ${missing} in document/${id}` });
      return;
    }
    if (op.diagram) {
      const source = blocks.get(op.blockId);
      if (typeof source !== 'string') {
        sendJson(res, 400, {
          error: `${op.blockId} is not a Mermaid block; --node and --edge point inside one`,
        });
        return;
      }
      try {
        diagramAnchor(
          source,
          op.diagram.kind === 'node' ? { node: op.diagram.id } : { edge: op.diagram },
        );
      } catch (err) {
        sendJson(res, 400, { error: (err as Error).message });
        return;
      }
    }
  }
  try {
    sendJson(res, 200, documents.applyAgentCommentOp(id, op, agent, requestStorageAdmission(req)));
  } catch (err) {
    sendJson(res, err instanceof RemoteTransferError ? err.status : 400, {
      ...(err instanceof RemoteTransferError ? { code: err.code } : {}),
      error: (err as Error).message,
    });
  }
}

async function serveAgentBoardComments(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: ServerContext,
  id: string,
) {
  const { root, boardComments } = ctx;
  const dir = resolveArtifactDir(root, 'artboard', id);
  if (!dir) {
    sendJson(res, 404, { error: `artboard/${id} not found` });
    return;
  }
  const body = await readCommentBody(req);
  const fields = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
  const agent = agentName(fields);
  const receipt = receiptInput(req, fields);
  if (receipt) {
    const admit = requestStorageAdmission(req);
    sendJson(
      res,
      200,
      receipt.tokens
        ? {
            confirmed: boardComments.confirmCommentReads(
              id,
              receipt.reader,
              receipt.tokens,
              admit,
              receipt.initialize,
            ),
          }
        : {
            ...boardComments.receiptSnapshot(id, receipt.reader, fields.all === true, admit),
            groups: boardComments.groups(id),
            rounds: boardComments.rounds(id),
          },
    );
    return;
  }
  if (fields.op === 'list') {
    const threads = boardComments.list(
      id,
      remoteCommentCursor(req, agent ?? 'Agent'),
      fields.all === true,
      requestStorageAdmission(req),
    );
    sendJson(res, 200, {
      type: 'comments',
      artifact: `artboard/${id}`,
      threads,
      groups: boardComments.groups(id),
      rounds: boardComments.rounds(id),
    });
    return;
  }
  if (fields.op === 'verdict') {
    try {
      if (!isId(fields.group) || (fields.verdict !== 'pass' && fields.verdict !== 'reject'))
        throw new Error('verdict needs {group, verdict: "pass" | "reject", text}');
      const text = typeof fields.text === 'string' ? fields.text.trim() : '';
      if (fields.verdict === 'reject' && !text)
        throw new Error('a reject needs the reason in text');
      sendJson(
        res,
        200,
        boardComments.agentVerdict(
          id,
          fields.group,
          fields.verdict,
          text || 'Passed',
          agent,
          requestStorageAdmission(req),
        ),
      );
    } catch (err) {
      sendJson(res, 400, { error: (err as Error).message });
    }
    return;
  }
  if (fields.op === 'choose' || fields.op === 'submit') {
    try {
      if (fields.op === 'choose') {
        if (!isId(fields.group) || (fields.board !== null && !isId(fields.board)))
          throw new Error('choose needs {group, board} with board a board id or null');
        sendJson(
          res,
          200,
          boardComments.agentChoose(
            id,
            fields.group,
            fields.board,
            agent,
            requestStorageAdmission(req),
          ),
        );
      } else {
        if (!isId(fields.round) || typeof fields.submit !== 'boolean')
          throw new Error('submit needs {round, submit: true | false}');
        sendJson(
          res,
          200,
          boardComments.agentSubmit(
            id,
            fields.round,
            fields.submit,
            agent,
            requestStorageAdmission(req),
          ),
        );
      }
    } catch (err) {
      sendJson(res, err instanceof RemoteTransferError ? err.status : 400, {
        ...(err instanceof RemoteTransferError ? { code: err.code } : {}),
        error: (err as Error).message,
      });
    }
    return;
  }
  const shorthand = agentAddOnBoard(body, boardSpecs(dir));
  if (shorthand && 'error' in shorthand) {
    sendJson(res, 400, { error: `${shorthand.error} in artboard/${id}` });
    return;
  }
  const parsed = shorthand ?? asBoardAgentOp(body);
  const reader = replyReader(req, fields);
  const op =
    parsed?.op === 'reply' && reader
      ? { ...parsed, answers: boardComments.readMessageIds(id, reader, parsed.threadId) }
      : parsed;
  if (!op) {
    sendJson(res, 400, {
      error:
        'not an agent comment op: use list, add {anchor: {page, board, x, y}, text}, reply {threadId, text} or resolve {threadId}; text must not be empty',
    });
    return;
  }
  if (op.op === 'add' && op.anchor.board && !(op.anchor.board in boardFiles(dir))) {
    sendJson(res, 400, { error: `no board ${op.anchor.board} in artboard/${id}` });
    return;
  }
  try {
    sendJson(res, 200, boardComments.applyAgent(id, op, agent, requestStorageAdmission(req)));
  } catch (err) {
    sendJson(res, err instanceof RemoteTransferError ? err.status : 400, {
      ...(err instanceof RemoteTransferError ? { code: err.code } : {}),
      error: (err as Error).message,
    });
  }
}

// The watcher debounces and its backup poll can lag a second, and a document's warnings arrive only after its merge plays out.
async function serveAgentCheck(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  ctx: ServerContext,
  type: string,
  id: string,
) {
  let page: string | undefined;
  try {
    const body = await readCommentBody(req);
    if (body && typeof body === 'object' && typeof (body as { page?: unknown }).page === 'string')
      page = (body as { page: string }).page;
  } catch {
    // An older CLI posts no body: check the whole artifact.
  }
  const { root, documents, signatures } = ctx;
  const ref = artifactKeyOf(`${type}/${id}`);
  const dir = ref && resolveArtifactDir(root, ref.type, ref.id);
  if (!ref || !dir) {
    sendJson(res, 404, { error: `${type}/${id} not found in ${root}` });
    return;
  }
  if (page !== undefined) {
    if (ref.type !== 'whiteboard') {
      sendJson(res, 400, { error: '--page applies to whiteboards only' });
      return;
    }
    const pages = readWhiteboardPages(dir).map((entry) => entry.id);
    if (!pages.includes(page)) {
      sendJson(res, 400, {
        error: `page ${page} is not on whiteboard/${ref.id}; pages: ${pages.join(', ')}`,
      });
      return;
    }
  }
  const key = `${ref.type}/${ref.id}`;
  for (
    let waited = 0;
    waited < CHECK_WATCH_WAIT_MS && signatures.get(key) !== artifactSignature(dir, ref.type);
    waited += 50
  ) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  let merging = false;
  let unopened = false;
  if (ref.type === 'document') {
    const source = path.join(dir, 'doc.xml');
    const session = await documents.open(ref.id);
    const text = await fs.promises.readFile(source, 'utf8').catch(() => null);
    unopened = (!session || text === null) && fs.existsSync(source);
    if (session && text !== null) {
      session.onFileText(text);
      const timeout = new Promise<'timeout'>((resolve) =>
        setTimeout(() => resolve('timeout'), CHECK_MERGE_WAIT_MS).unref(),
      );
      merging = (await Promise.race([session.settled(), timeout])) === 'timeout';
    }
  }
  ctx.writeState(ref, dir);
  const current = ctx.stateSnapshot(ref, dir);
  let state = artifactStateWarnings(current.payload, current.extra);
  // One page: its own warnings and the board-wide ones, not the other pages'.
  if (page !== undefined)
    state = {
      ...state,
      warnings: state.warnings.filter(
        (warning) =>
          !/^page \S+ could not be read$/.test(warning) ||
          warning === `page ${page} could not be read`,
      ),
    };
  if (unopened)
    state = {
      ...state,
      warnings: [
        'doc.xml could not be opened. Retry check; the server log has the reason.',
        ...state.warnings.filter((warning) => warning !== 'doc.xml not found'),
      ],
    };
  sendJson(res, 200, merging ? { ...state, merging: true } : state);
}

export const agentCommentsRoute: HttpRoute<ServerContext> = {
  path: API_AGENT_COMMENTS_ROUTE,
  methods: ['POST'],
  auth: 'agent',
  handle: (req, res, ctx, { match }) => serveAgentComments(req, res, ctx, match[1]!),
};

export const agentBoardCommentsRoute: HttpRoute<ServerContext> = {
  path: API_AGENT_BOARD_COMMENTS_ROUTE,
  methods: ['POST'],
  auth: 'agent',
  handle: (req, res, ctx, { match }) => serveAgentBoardComments(req, res, ctx, match[1]!),
};

export const agentCheckRoute: HttpRoute<ServerContext> = {
  path: API_AGENT_CHECK_ROUTE,
  methods: ['POST'],
  auth: 'agent',
  handle: (req, res, ctx, { match }) => serveAgentCheck(req, res, ctx, match[1]!, match[2]!),
};
