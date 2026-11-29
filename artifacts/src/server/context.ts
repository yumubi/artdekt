import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';
import type { Duplex } from 'node:stream';

import { missingStoryboardAsset, STORYBOARD_FILE } from '../shared/storyboard';
import type { CanvasPayload, DocumentPayload, HtmlPayload, ServerMessage } from '../shared/types';
import { accessPolicy, isLoopbackHost } from './access';
import { type ArtifactRef, artifactSignature, resolveArtifactDir } from './artifacts';
import { createAvatars } from './avatars';
import { type asBoardHumanOp, createBoardCommentRegistry } from './board-comments';
import { originsFor } from './board-port';
import { commentNames } from './comment-names';
import { ensureConfig } from './config';
import { createDeferredInputs } from './deferred-inputs';
import { readDocument } from './document';
import { documentQuestions } from './document-codec';
import type { CommentAdmission } from './document-comments';
import { createDocumentRegistry, type DocumentTiming } from './documents';
import { createDynamicBlocks, dynamicUrls } from './dynamic-blocks';
import type { createGitHubAuth, GitHubConfig } from './github-auth';
import { readHtml } from './html';
import { parseCookies, randomToken, readPersisted, safeEqual } from './http';
import { MAX_RUNTIME_WARNINGS } from './limits';
import { readDocumentApprovalRevisions } from './remote-transfer';
import { createSelectionStore, visibleSelectionObjects } from './selection';
import { readSlideDeck } from './slides';
import { socketAuthorized } from './socket-access';
import {
  artifactLayoutState,
  artifactStateWarnings,
  readCanvas,
  writeArtifactState,
} from './state';
import { createBackgroundWrites } from './storage/background-writes';
import { createPreparedStateFiles } from './storage/prepared-files';
import { listStoryboardAssets, readStoryboard } from './storyboard-source';
import type { createVerificationRuns } from './verification-runs';
import { createVerifyRecordings } from './verify-recordings';
import { readWhiteboardPages, readWhiteboardScene, whiteboardTitle } from './whiteboard';
import { textFrame } from './ws';

export interface ServerOptions {
  boardOrigin?: string;
  configFile?: string;
  debounceMs?: number;
  documentTiming?: DocumentTiming;
  fetch?: typeof fetch;
  github?: GitHubConfig;
  host: string;
  mount?: MountSettings;
  publicOrigin?: string;
  root: string;
  runtimeDir?: string;
  urlHost: string;
  viewerDir: string;
}

export interface MountSettings {
  authorize?: (req: http.IncomingMessage) => boolean;
  backgroundWrite?: (work: (admit: CommentAdmission) => void) => Promise<void>;
  boardPort: number;
  commentFileChanged?: (artifact: string) => void;
  contentAccess?: (
    req: http.IncomingMessage,
    ref: ArtifactRef,
  ) => { contentBase: string; contentExpiresAt: number; snapshotSecret?: string };
  /** Where the Hub keeps this project's feedback store: page answers and their submissions. */
  feedbackHome?: string;
  feedbackProject?: string;
  github?: ReturnType<typeof createGitHubAuth>;
  libraryChanged?: (sourceChanged: boolean) => void;
  localQuestionHome?: string;
  localQuestionProject?: string;
  port: number;
  recordingWrite?: (work: (admit: CommentAdmission) => Promise<void>) => Promise<void>;
  token: string;
  verificationAccess?: (req: http.IncomingMessage) => boolean;
  verificationRuns?: ReturnType<typeof createVerificationRuns>;
  version: string;
}

export type ArtifactPayload = (CanvasPayload | HtmlPayload | DocumentPayload) & {
  warnings: string[];
};

export type ChangeListener = (ref: ArtifactRef, payload: ArtifactPayload, files: string[]) => void;

export function readArtifactSource(
  dir: string,
  ref: ArtifactRef,
  runtime: string[] = [],
): ArtifactPayload {
  if (ref.type === 'artboard') return readCanvas(dir);
  if (ref.type === 'whiteboard') {
    let title = ref.id;
    const warnings: string[] = [];
    try {
      title = whiteboardTitle(readWhiteboardScene(dir).scene, dir);
    } catch {
      warnings.push('Whiteboard scene could not be read');
    }
    // Every added page must read too; its warning names the page, so check --page can pick it.
    let pages: { id: string }[] = [];
    try {
      pages = readWhiteboardPages(dir).slice(1);
    } catch {
      warnings.push('pages.json is invalid');
    }
    for (const page of pages) {
      try {
        readWhiteboardScene(dir, page.id);
      } catch {
        warnings.push(`page ${page.id} could not be read`);
      }
    }
    return { title, version: 0, warnings };
  }
  if (ref.type === 'document') {
    const payload = readDocument(dir, ref.id);
    return { ...payload, warnings: [...payload.warnings, ...runtime] };
  }
  if (ref.type === 'storyboard') {
    try {
      const { bytes, storyboard } = readStoryboard(dir);
      const assets = listStoryboardAssets(dir);
      const missing = missingStoryboardAsset(storyboard, new Set(assets.map(({ path }) => path)));
      const warnings =
        bytes === 0
          ? [`${STORYBOARD_FILE} not found`]
          : missing
            ? [`Missing or invalid storyboard media: ${missing}`]
            : [];
      return { title: storyboard.title, version: 0, warnings };
    } catch {
      return { title: ref.id, version: 0, warnings: ['Storyboard could not be read'] };
    }
  }
  if (ref.type === 'slides') {
    try {
      return { title: readSlideDeck(dir).deck.title, version: 0, warnings: [] };
    } catch {
      return { title: ref.id, version: 0, warnings: ['Slide deck could not be read'] };
    }
  }
  const payload = readHtml(dir, ref.id);
  return {
    ...payload,
    warnings: [...payload.warnings, ...runtime.map((message) => `runtime: ${message}`)],
  };
}

export function titleOf(payload: ArtifactPayload) {
  if ('title' in payload && typeof payload.title === 'string' && payload.title.trim())
    return payload.title.trim();
  if ('canvas' in payload) {
    const title = payload.canvas?.title;
    if (typeof title === 'string' && title.trim()) return title.trim();
  }
  return 'Untitled artifact';
}

export function createServerContext(options: ServerOptions) {
  const root = path.resolve(options.root);
  const viewerDir = path.resolve(options.viewerDir);
  const runtimeDir = options.runtimeDir ? path.resolve(options.runtimeDir) : null;
  const stateDir = path.join(root, '.state');
  fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(stateDir, '.gitignore'), '*\n');
  if (options.configFile) ensureConfig(options.configFile);

  const portFile = path.join(stateDir, '.last-port');
  const tokenFile = path.join(stateDir, '.last-token');
  const mount = options.mount;
  const token = mount?.token ?? (readPersisted(tokenFile) || randomToken());
  if (!mount) fs.writeFileSync(tokenFile, `${token}\n`, { mode: 0o600 });
  const contentToken = randomToken();
  const loopback = isLoopbackHost(options.host) && !options.publicOrigin;
  const keyOk = (key: string | null) => loopback || (key !== null && safeEqual(key, token));
  const agentOk = (req: http.IncomingMessage, key: string | null) =>
    loopback ? req.headers.origin === undefined : key !== null && safeEqual(key, token);
  const runtimeWarnings = new Map<string, { messages: string[]; initialSignature?: string }>();
  const ranVersions = new Map<string, number>();
  const dynamicBlocks = createDynamicBlocks({ maxErrors: MAX_RUNTIME_WARNINGS });
  const runtimeOf = (ref: ArtifactRef, dir: string) =>
    ref.type === 'document'
      ? [...documents.warnings(ref.id), ...dynamicBlocks.state(ref.id, dir).warnings]
      : (runtimeWarnings.get(`${ref.type}/${ref.id}`)?.messages ?? []);
  const contentPrefix = `/c/${contentToken}/`;

  const clients = new Set<Duplex>();
  const selections = createSelectionStore(
    stateDir,
    (kind, id) => resolveArtifactDir(root, kind, id) !== null,
    (key, work) => backgroundWrites.enqueue(key, work),
    (id, objects) => {
      const dir = resolveArtifactDir(root, 'artboard', id);
      return dir ? visibleSelectionObjects(dir, objects) : [];
    },
  );
  selections.clearAll();
  const changeListeners: ChangeListener[] = [];
  const inputs = createDeferredInputs();
  const backgroundWrites = createBackgroundWrites({
    execute:
      mount?.backgroundWrite ??
      (async (work) => {
        work(() => undefined);
      }),
    onError: () => console.warn('Background artifact state could not be saved; retrying'),
  });
  const activityListeners: (() => void)[] = [];
  const startedAt = Date.now();
  const touch = () => {
    ctx.lastActivity = Date.now();
    activityListeners.forEach((listener) => listener());
  };
  const boardOrigins = () =>
    options.boardOrigin
      ? [options.boardOrigin]
      : ctx.boardPort
        ? originsFor(options.urlHost, ctx.boardPort)
        : [];

  const messageListeners: ((message: ServerMessage) => void)[] = [];
  const broadcast = (message: ServerMessage) => {
    for (const listener of messageListeners) listener(message);
    const frame = textFrame(JSON.stringify(message));
    for (const socket of clients) if (socketAuthorized(socket)) socket.write(frame);
  };
  const avatars = createAvatars(options.fetch);
  const names = commentNames({
    agentFile: path.join(stateDir, 'agent'),
    projectDir: path.resolve(root, '../..'),
  });
  const recordings = createVerifyRecordings({
    stateDir,
    withWriteQuota: mount?.recordingWrite,
    onChange: (id) => {
      const ref: ArtifactRef = { type: 'artboard', id };
      const dir = resolveArtifactDir(root, ref.type, id);
      if (!dir) return;
      const payload = refreshState(ref, dir);
      backgroundWrites.enqueue(`artboard/${id}`, (admit) => {
        boardComments.sync(id, admit);
        boardComments.boardsChanged(id, admit);
      });
      const key = `artboard/${id}`;
      broadcast({ type: 'change', artifact: key, files: [] });
      changeListeners.forEach((listener) => listener(ref, payload, []));
    },
  });
  const readArtifact = (dir: string, ref: ArtifactRef, runtime: string[] = []): ArtifactPayload => {
    const payload = readArtifactSource(dir, ref, runtime);
    return ref.type === 'artboard'
      ? recordings.project(ref.id, dir, payload as CanvasPayload)
      : payload;
  };
  const boardComments = createBoardCommentRegistry({
    root,
    stateDir,
    broadcast,
    names,
    evidenceHash: recordings.evidenceHash,
  });
  const listeningTimer = setInterval(
    () => inputs.run('listening', () => boardComments.refreshListening()),
    3000,
  );
  listeningTimer.unref();
  const documents = createDocumentRegistry({
    root,
    stateDir,
    timing: options.documentTiming,
    enqueueWrite: (id, work) => backgroundWrites.enqueue(`document/${id}`, work),
    enqueueCommentWrite: (id, work) => backgroundWrites.enqueue(`document-comments/${id}`, work),
    broadcast,
    names,
    onWarningsChange: (id) => {
      const dir = resolveArtifactDir(root, 'document', id);
      if (!dir) return;
      writeState({ type: 'document', id }, dir);
      broadcast({ type: 'change', artifact: `document/${id}`, files: [] });
    },
    log: (line) => console.info(JSON.stringify({ type: 'document-log', line })),
  });

  const sameOrigin = (req: http.IncomingMessage) => {
    const origin = req.headers.origin;
    const host = req.headers.host ?? '';
    return origin === `http://${host}` || origin === `https://${host}`;
  };

  const documentState = (
    id: string,
    session: NonNullable<Awaited<ReturnType<typeof documents.open>>>,
  ) => {
    let approvalAssetsRevision: string | undefined;
    try {
      if (
        options.mount &&
        documentQuestions(session.state()).some((question) => question.approve)
      ) {
        approvalAssetsRevision = readDocumentApprovalRevisions(
          path.resolve(root, '../..'),
          id,
        )?.assetsRevision;
      }
    } catch {
      // Unsafe or oversized source cannot be approved, but can still be opened for repair.
    }
    return {
      snapshot: Buffer.from(session.snapshot()).toString('base64'),
      lineage: session.lineage(),
      outcome: session.outcome(),
      streaming: session.streaming(),
      agentActiveAt: session.agentActiveAt(),
      now: Date.now(),
      comments: documents.viewerComments(id),
      ...(documents.hasCommentRecovery(id) ? { recoveryPending: true as const } : {}),
      ...(approvalAssetsRevision ? { approvalAssetsRevision } : {}),
    };
  };

  const verdictPreparing = (id: string, op: NonNullable<ReturnType<typeof asBoardHumanOp>>) => {
    if (op.op !== 'create' || !op.anchor.verdict) return false;
    const dir = resolveArtifactDir(root, 'artboard', id);
    if (!dir) return false;
    const payload = readArtifact(dir, { type: 'artboard', id }) as CanvasPayload;
    const members = payload.canvas?.groups?.[op.anchor.group!]?.boards ?? [];
    return members.some((board) => payload.pending.includes(board));
  };

  const isAuthorized = (req: http.IncomingMessage, keyFromQuery: string | null) => {
    if (mount?.authorize) return mount.authorize(req);
    return (
      loopback ||
      (keyFromQuery !== null && safeEqual(keyFromQuery, token)) ||
      safeEqual(parseCookies(req.headers.cookie)[ctx.cookieName] ?? '', token) ||
      Boolean(ctx.github?.authorized(req.headers.cookie))
    );
  };

  const artifactMeta = (ref: ArtifactRef, dir: string, contentOrigin = '') => ({
    ...readArtifact(dir, ref, runtimeOf(ref, dir)),
    ...(ref.type !== 'html' ? { agent: names.agent(ref) } : {}),
    ...(ref.type === 'artboard'
      ? {
          comments: boardComments.viewerComments(ref.id),
          staleThreads: boardComments.stale(ref.id),
          ...boardComments.presence(ref.id),
        }
      : {}),
    contentBase: `${contentOrigin}${contentPrefix}${ref.type}/${ref.id}/`,
  });

  const signatures = new Map<string, string>();
  const stateSnapshot = (ref: ArtifactRef, dir: string) => {
    const payload = readArtifact(dir, ref, runtimeOf(ref, dir));
    const extra =
      ref.type === 'document'
        ? { dynamic: dynamicBlocks.state(ref.id, dir).dynamic }
        : ref.type === 'html' && 'version' in payload
          ? { ran: ranVersions.get(`${ref.type}/${ref.id}`) === payload.version }
          : 'recordings' in payload
            ? { recordings: payload.recordings }
            : {};
    return { payload, extra };
  };
  const writeState = (ref: ArtifactRef, dir: string) => {
    const { payload } = stateSnapshot(ref, dir);
    backgroundWrites.enqueue(`metadata/${ref.type}/${ref.id}`, (admit) => {
      const currentDir = resolveArtifactDir(root, ref.type, ref.id);
      if (!currentDir) return;
      const current = stateSnapshot(ref, currentDir);
      writeArtifactState(stateDir, ref, current.payload, current.extra, admit);
    });
    return payload;
  };
  const prepareDocumentMetadata = (
    id: string,
    xml: string,
    preparedWarnings: string[],
    files: string[],
  ) => {
    const urls = dynamicUrls(xml);
    const uploaded = new Set(files);
    const file = path.join(stateDir, 'document', id, 'warnings.json');
    let previous = 0;
    let previousContents: string | null = null;
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Unsafe document warning state');
      previousContents = fs.readFileSync(file, 'utf8');
      previous = Buffer.byteLength(previousContents);
      const parsed: unknown = JSON.parse(previousContents);
      if (
        !parsed ||
        typeof parsed !== 'object' ||
        !Array.isArray((parsed as { warnings?: unknown }).warnings) ||
        !(parsed as { warnings: unknown[] }).warnings.every(
          (warning) => typeof warning === 'string',
        )
      )
        throw new Error('Invalid document warning state');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    // The upload rewrites every managed asset, so the dynamic runtime states reset.
    // The staged file is the same JSON the watcher writes after the document opens.
    const warnings = [
      ...preparedWarnings,
      ...documents.commentWarnings(id),
      ...urls.filter((url) => !uploaded.has(url)).map((url) => `${url} not found`),
    ];
    const value = artifactStateWarnings(
      { warnings },
      {
        dynamic: Object.fromEntries(urls.map((url) => [url, { ran: false }])),
      },
    );
    const data = `${JSON.stringify(value, null, 2)}\n`;
    return {
      file,
      data,
      delta: Buffer.byteLength(data) - previous,
      validate: () => {
        try {
          if (fs.readFileSync(file, 'utf8') !== previousContents)
            throw new Error('Document warning state changed during upload');
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || previousContents !== null)
            throw error;
        }
      },
    };
  };
  const prepareArtifactMetadata = (
    type: 'artboard' | 'html' | 'slides' | 'storyboard',
    id: string,
    stagedDir: string,
  ) => {
    let payload: ArtifactPayload;
    let extra: Record<string, unknown>;
    let validateRuntime = () => undefined;
    if (type === 'html') {
      const html = readHtml(stagedDir, id);
      const key = `${type}/${id}`;
      const runtime = [...(runtimeWarnings.get(key)?.messages ?? [])];
      const ran = ranVersions.get(key);
      payload = {
        ...html,
        warnings: [...html.warnings, ...runtime.map((message) => `runtime: ${message}`)],
      };
      extra = { ran: ran === html.version };
      validateRuntime = () => {
        if (
          JSON.stringify(runtimeWarnings.get(key)?.messages ?? []) !== JSON.stringify(runtime) ||
          ranVersions.get(key) !== ran
        )
          throw new Error('HTML runtime state changed during upload');
      };
    } else if (type === 'slides' || type === 'storyboard') {
      payload = readArtifactSource(stagedDir, { id, type });
      extra = {};
    } else {
      const canvas = readCanvas(
        stagedDir,
        id,
        path.join(stateDir, 'artboard', id, 'manual-layout.json'),
      );
      const eligible = new Set(
        Object.values(canvas.canvas?.groups ?? {})
          .filter((group) => group.verify)
          .flatMap((group) => group.boards),
      );
      const pending = new Set(canvas.pending);
      const recordings: Record<string, { status: 'processing' }> = {};
      for (const [boardId, board] of Object.entries(canvas.canvas?.boards ?? {})) {
        if (
          board.type !== 'video' ||
          board.trim === false ||
          !eligible.has(boardId) ||
          !canvas.versions[board.file]
        )
          continue;
        recordings[boardId] = { status: 'processing' };
        pending.add(boardId);
      }
      payload = { ...canvas, pending: [...pending].sort() };
      extra = Object.keys(recordings).length ? { recordings } : {};
    }
    const checkedAt = new Date().toISOString();
    const output: Array<{ file: string; data: string; previous: string | null }> = [];
    const add = (name: string, value: unknown) => {
      const file = path.join(stateDir, type, id, name);
      let previous: string | null = null;
      try {
        const stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Unsafe artifact state');
        previous = fs.readFileSync(file, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      output.push({ file, data: `${JSON.stringify(value, null, 2)}\n`, previous });
    };
    if (type === 'artboard')
      add('layout.json', artifactLayoutState((payload as CanvasPayload).layout, checkedAt));
    add('warnings.json', artifactStateWarnings(payload, extra, checkedAt));
    const state = createPreparedStateFiles(stateDir, [
      { file: output[0]!.file, data: output[0]!.data },
    ]);
    for (const item of output.slice(1)) state.addStateFile(item.file, item.data);
    return {
      stateDeltaBytes: output.reduce(
        (sum, item) =>
          sum +
          Buffer.byteLength(item.data) -
          (item.previous === null ? 0 : Buffer.byteLength(item.previous)),
        0,
      ),
      validate: () => {
        validateRuntime();
        for (const item of output) {
          try {
            if (fs.readFileSync(item.file, 'utf8') !== item.previous)
              throw new Error('Artifact state changed during upload');
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || item.previous !== null)
              throw error;
          }
        }
      },
      stage: state.stage,
      abort: state.abort,
      commit: state.commit,
      finalize: state.finalize,
    };
  };
  const refreshState = (ref: ArtifactRef, dir: string) => {
    if (ref.type === 'artboard') selections.refreshArtboard(ref.id);
    signatures.set(`${ref.type}/${ref.id}`, artifactSignature(dir, ref.type));
    return writeState(ref, dir);
  };

  const ctx = {
    options,
    root,
    viewerDir,
    runtimeDir,
    stateDir,
    portFile,
    mount,
    token,
    contentToken,
    contentPrefix,
    loopback,
    policy: accessPolicy({
      host: options.host,
      urlHost: options.urlHost,
      ports: [],
      publicOrigin: options.publicOrigin,
    }),
    port: 0,
    boardPort: 0,
    cookieName: '',
    github: mount?.github as ReturnType<typeof createGitHubAuth> | undefined,
    startedAt,
    lastActivity: startedAt,
    keyOk,
    agentOk,
    isAuthorized,
    sameOrigin,
    touch,
    boardOrigins,
    runtimeWarnings,
    ranVersions,
    dynamicBlocks,
    runtimeOf,
    clients,
    selections,
    inputs,
    backgroundWrites,
    changeListeners,
    activityListeners,
    messageListeners,
    broadcast,
    avatars,
    names,
    recordings,
    readArtifact,
    boardComments,
    listeningTimer,
    documents,
    documentState,
    verdictPreparing,
    artifactMeta,
    signatures,
    writeState,
    stateSnapshot,
    prepareDocumentMetadata,
    prepareArtifactMetadata,
    refreshState,
  };
  return ctx;
}

export type ServerContext = ReturnType<typeof createServerContext>;

export const projectName = (ctx: ServerContext) =>
  path.basename(path.dirname(path.dirname(ctx.root)));
