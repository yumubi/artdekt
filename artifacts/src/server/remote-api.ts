import type http from 'node:http';
import path from 'node:path';

import { ARTIFACT_LOCATOR_SOURCE } from '../shared/ids';
import type { ArtifactType } from '../shared/types';
import type { MountedProject } from './app';
import {
  ArtifactTrashError,
  assertArtifactNotTrashed,
  findTrashedArtifact,
} from './artifact-trash';
import { listArtifacts } from './artifacts';
import { sendJson } from './http';
import { withProjectMutation } from './project-mutations';
import { type createRemoteEvents, RemoteCursorError } from './remote-events';
import { setRemoteDevice } from './remote-identity';
import {
  decodeDocumentUpload,
  readRemoteArtifact,
  RemoteTransferError,
  writeRemoteArtifact,
} from './remote-transfer';
import { withRequestStorageAdmission } from './storage/request-admission';

interface Device {
  id: string;
  name: string;
  projects: string[];
}
interface Project {
  dir: string;
  id: string;
  name: string;
}
interface Options {
  authenticate: (req: http.IncomingMessage) => Device | null;
  events: ReturnType<typeof createRemoteEvents>;
  mount: (dir: string) => Promise<MountedProject>;
  projects: () => Project[];
  token: string;
  upload?: <T>(
    project: string,
    work: (prepare: () => Promise<(deltaBytes: number) => void>) => Promise<T>,
  ) => Promise<T>;
}
const MAX_BODY = 46 * 1024 * 1024;
const ARTIFACT_ROUTE =
  /^\/api\/remote\/projects\/([a-f0-9]{32})\/artifacts\/(document|artboard|html|slides|storyboard|whiteboard)\/([a-z0-9][a-z0-9-]*)$/;
const AGENT_ROUTE = new RegExp(
  `^/api/remote/projects/([a-f0-9]{32})/agent/(document|artboard|html|slides|storyboard|whiteboard)/(${ARTIFACT_LOCATOR_SOURCE})/(comments|check|changes|review|scene)$`,
);
const EVENTS_ROUTE = /^\/api\/remote\/projects\/([a-f0-9]{32})\/events$/;
const LIST_ROUTE = /^\/api\/remote\/projects\/([a-f0-9]{32})\/artifacts$/;

async function readBody(req: http.IncomingMessage) {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const part of req) {
    const chunk = Buffer.from(part);
    size += chunk.length;
    if (size > MAX_BODY) throw new RemoteTransferError(413, 'body_too_large', '上传内容超过限制');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new RemoteTransferError(400, 'invalid_json', '请求正文必须是 JSON');
  }
}

export function createRemoteApi(options: Options) {
  return async (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL,
  ): Promise<boolean> => {
    if (!url.pathname.startsWith('/api/remote/')) return false;
    res.setHeader('Cache-Control', 'no-store');
    const device = req.headers.origin === undefined ? options.authenticate(req) : null;
    if (!device) {
      sendJson(res, 401, { error: '请重新登录，设备凭证无效或已撤销', code: 'unauthorized' });
      return true;
    }
    if (url.pathname === '/api/remote/projects' && req.method === 'GET') {
      sendJson(res, 200, {
        projects: options
          .projects()
          .filter((p) => device.projects.includes(p.id))
          .map(({ id, name }) => ({ id, name })),
      });
      return true;
    }
    const artifactMatch = ARTIFACT_ROUTE.exec(url.pathname);
    const agentMatch = AGENT_ROUTE.exec(url.pathname);
    const eventsMatch = EVENTS_ROUTE.exec(url.pathname);
    const listMatch = LIST_ROUTE.exec(url.pathname);
    const match = artifactMatch ?? agentMatch ?? eventsMatch ?? listMatch;
    const project =
      match && options.projects().find((p) => p.id === match[1] && device.projects.includes(p.id));
    if (!project || !match) {
      sendJson(res, 404, { error: '项目或接口不存在', code: 'not_found' });
      return true;
    }
    try {
      if (eventsMatch) {
        if (req.method !== 'GET') {
          sendJson(res, 405, { error: 'Method not allowed' });
          return true;
        }
        await options.mount(project.dir);
        if (!options.authenticate(req)?.projects.includes(project.id)) {
          sendJson(res, 401, { error: '设备授权已撤销', code: 'unauthorized' });
          return true;
        }
        sendJson(res, 200, options.events.since(project.id, url.searchParams.get('cursor')));
        return true;
      }
      if (listMatch) {
        if (req.method !== 'GET') {
          sendJson(res, 405, { error: 'Method not allowed' });
          return true;
        }
        // What the project holds, for a pull of all of it. A revision here is the source on
        // disk; the single-artifact read settles a document first and is the one pull trusts.
        const mounted = await options.mount(project.dir);
        const artifacts = listArtifacts(path.join(project.dir, '.artdekt', 'artifacts'))
          .artifacts.filter(({ type, id }) => !findTrashedArtifact(project.dir, type, id))
          .flatMap(
            ({
              type,
              id,
            }): { artifact: string; error?: string; revision: string | null; url: string }[] => {
              const link = new URL(mounted.linkFor(type, id));
              link.searchParams.delete('key');
              const artifact = `${type}/${id}`;
              // One artifact being written or broken must not hide the rest; pull reports it.
              try {
                const { revision } = readRemoteArtifact(project.dir, artifact);
                return revision === null ? [] : [{ artifact, revision, url: link.href }];
              } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                return [{ artifact, revision: null, url: link.href, error: message }];
              }
            },
          );
        sendJson(res, 200, { artifacts });
        return true;
      }
      const type = match[2] as ArtifactType;
      const id = match[3]!;
      const artifact = `${type}/${id}`;
      if (agentMatch) {
        const action = agentMatch[4];
        if (
          req.method !== 'POST' ||
          (action === 'comments' && type === 'html') ||
          (action === 'review' && type !== 'document' && type !== 'artboard') ||
          (action === 'changes' && type !== 'document') ||
          (action === 'scene' && type !== 'whiteboard')
        ) {
          sendJson(res, 405, { error: 'Method not allowed' });
          return true;
        }
        const forward = async (prepare?: () => Promise<(delta: number) => void>) => {
          const mounted = await options.mount(project.dir);
          const admit = await prepare?.();
          if (!options.authenticate(req)?.projects.includes(project.id)) {
            sendJson(res, 401, { error: '设备授权已撤销', code: 'unauthorized' });
            return;
          }
          // Forward only the fixed agent route, never caller-selected paths.
          req.url = `/api/agent/${artifact}/${agentMatch[4]}?key=${encodeURIComponent(options.token)}`;
          delete req.headers['x-artdekt-project'];
          setRemoteDevice(req, device.id);
          if (type === 'whiteboard' && agentMatch[4] === 'comments') {
            const assertGrant = () => {
              const current = options.authenticate(req);
              if (
                current?.id !== device.id ||
                !current.projects.includes(project.id) ||
                !options.projects().some(({ id, dir }) => id === project.id && dir === project.dir)
              )
                throw new RemoteTransferError(401, 'unauthorized', '设备授权已撤销');
            };
            const refresh = async () => {
              const currentAdmit = await prepare?.();
              assertGrant();
              return (delta: number) => {
                assertGrant();
                currentAdmit?.(delta);
              };
            };
            await withRequestStorageAdmission(
              req,
              admit ?? (() => undefined),
              () => mounted.handleRequest(req, res),
              refresh,
            );
          } else if (admit)
            await withRequestStorageAdmission(req, admit, () => mounted.handleRequest(req, res));
          else await mounted.handleRequest(req, res);
        };
        if (agentMatch[4] === 'comments' && options.upload)
          await options.upload(project.dir, (prepare) =>
            withProjectMutation(project.dir, () => forward(prepare)),
          );
        else await forward();
        return true;
      }
      if (req.method !== 'GET' && req.method !== 'PUT') {
        sendJson(res, 405, { error: 'Method not allowed' });
        return true;
      }
      if (req.method === 'PUT' && !req.headers['content-type']?.startsWith('application/json')) {
        sendJson(res, 415, { error: 'Expected application/json' });
        return true;
      }
      const body = req.method === 'PUT' ? await readBody(req) : null;
      const perform = (prepare?: () => Promise<(deltaBytes: number) => void>) =>
        withProjectMutation(project.dir, async () => {
          assertArtifactNotTrashed(project.dir, type, id);
          const mounted = await options.mount(project.dir);
          if (type === 'document') {
            try {
              await mounted.settleDocument(id, undefined, await prepare?.());
            } catch (error) {
              // A full quota cannot turn a download into a write bypass or hide the
              // already persisted source. Its revision still describes disk bytes.
              if (
                req.method !== 'GET' ||
                !(error instanceof RemoteTransferError) ||
                error.code !== 'storage_quota_exceeded'
              )
                throw error;
            }
          }
          if (!options.authenticate(req)?.projects.includes(project.id))
            throw new RemoteTransferError(401, 'unauthorized', '设备授权已撤销');
          const decoded =
            req.method === 'PUT' && type === 'document' ? decodeDocumentUpload(body) : undefined;
          const prepared = decoded
            ? await mounted.prepareDocumentUpload(
                id,
                decoded.source,
                decoded.files,
                await prepare?.(),
              )
            : undefined;
          const admit = req.method === 'PUT' ? await prepare?.() : undefined;
          if (!options.authenticate(req)?.projects.includes(project.id))
            throw new RemoteTransferError(401, 'unauthorized', '设备授权已撤销');
          let snapshot =
            req.method === 'PUT'
              ? writeRemoteArtifact(
                  project.dir,
                  artifact,
                  body,
                  admit,
                  prepared,
                  type === 'document' || type === 'whiteboard'
                    ? undefined
                    : (stagedDir) => mounted.prepareArtifactUpload(type, id, stagedDir),
                )
              : readRemoteArtifact(project.dir, artifact);
          if (prepared) {
            await mounted.settleDocument(id, undefined, await prepare?.());
            snapshot = readRemoteArtifact(project.dir, artifact);
          }
          const link = new URL(mounted.linkFor(type, id));
          link.searchParams.delete('key');
          return { ...snapshot, url: link.href };
        });
      const result =
        (req.method === 'PUT' || type === 'document') && options.upload
          ? await options.upload(project.dir, perform)
          : await perform();
      sendJson(res, 200, result);
    } catch (error) {
      if (error instanceof RemoteCursorError)
        sendJson(res, 410, { code: 'cursor_expired', error: error.message });
      else if (error instanceof ArtifactTrashError)
        sendJson(res, error.status, { code: error.code, error: error.message });
      else if (error instanceof RemoteTransferError)
        sendJson(res, error.status, { code: error.code, error: error.message });
      else
        sendJson(res, 500, {
          code: 'remote_operation_failed',
          error: '远程操作失败，请检查服务端日志后重试',
        });
    }
    return true;
  };
}
