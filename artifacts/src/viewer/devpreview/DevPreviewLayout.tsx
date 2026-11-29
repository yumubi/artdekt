import { cssVar } from '@lobehub/ui/stylex/cssVar.stylex';
import * as stylex from '@stylexjs/stylex';
import {
  ArrowLeft,
  ArrowRight,
  Crosshair,
  LocateFixed,
  Monitor,
  MousePointer2,
  PanelRight,
  RotateCw,
  Unplug,
  X,
} from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { Thread } from '../../shared/comments';
import type { PreviewAnchor, PreviewViewport } from '../../shared/preview';
import { useTranslation } from '../i18n';

const styles = stylex.create({
  page: {
    position: 'fixed',
    inset: 0,
    display: 'flex',
    flexDirection: 'column',
    backgroundColor: cssVar.colorBgLayout,
    color: cssVar.colorText,
    fontFamily: cssVar.fontFamily,
    fontSize: 13,
  },
  bar: {
    display: 'flex',
    alignItems: 'center',
    gap: 4,
    height: 44,
    paddingInline: 8,
    borderBottomWidth: 1,
    borderBottomStyle: 'solid',
    borderBottomColor: cssVar.colorBorderSecondary,
    backgroundColor: cssVar.colorBgContainer,
  },
  icon: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    height: 30,
    minWidth: 30,
    paddingInline: 6,
    borderWidth: 0,
    borderRadius: 6,
    backgroundColor: { 'default': 'transparent', ':hover': cssVar.colorFillTertiary },
    color: 'inherit',
    cursor: 'pointer',
    fontSize: 13,
  },
  active: { backgroundColor: cssVar.colorFillSecondary },
  address: {
    flex: 1,
    maxWidth: 480,
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    height: 30,
    paddingInline: 10,
    borderRadius: 8,
    backgroundColor: cssVar.colorFillQuaternary,
  },
  dot: { width: 8, height: 8, borderRadius: 4, flexShrink: 0 },
  online: { backgroundColor: '#22c55e' },
  offlineDot: { backgroundColor: '#a3a3a3' },
  input: {
    flex: 1,
    minWidth: 0,
    borderWidth: 0,
    backgroundColor: 'transparent',
    color: 'inherit',
    fontFamily: cssVar.fontFamilyCode,
    fontSize: 12,
    outline: 'none',
  },
  spacer: { flex: 1 },
  segment: {
    display: 'flex',
    gap: 2,
    padding: 2,
    borderRadius: 8,
    backgroundColor: cssVar.colorFillQuaternary,
  },
  body: { flex: 1, display: 'flex', minHeight: 0 },
  stage: {
    position: 'relative',
    flex: 1,
    display: 'flex',
    justifyContent: 'center',
    overflow: 'auto',
  },
  frameBox: { position: 'relative', height: '100%', backgroundColor: '#fff' },
  frame: { display: 'block', width: '100%', height: '100%', borderWidth: 0 },
  pin: {
    position: 'absolute',
    width: 20,
    height: 20,
    marginLeft: -10,
    marginTop: -10,
    borderRadius: 10,
    backgroundColor: '#3b82f6',
    color: '#fff',
    fontSize: 11,
    fontWeight: 600,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 0,
    cursor: 'pointer',
    boxShadow: '0 1px 3px rgba(0,0,0,.3)',
  },
  pinMissing: { backgroundColor: '#a3a3a3' },
  composer: {
    position: 'absolute',
    width: 280,
    padding: 10,
    display: 'grid',
    gap: 8,
    borderRadius: 10,
    backgroundColor: cssVar.colorBgElevated,
    boxShadow: cssVar.boxShadowSecondary,
    zIndex: 5,
  },
  textarea: {
    minHeight: 64,
    padding: 8,
    borderRadius: 6,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: cssVar.colorBorder,
    backgroundColor: cssVar.colorBgContainer,
    color: 'inherit',
    fontFamily: 'inherit',
    fontSize: 13,
    resize: 'vertical',
  },
  row: { display: 'flex', alignItems: 'center', gap: 6, justifyContent: 'flex-end' },
  primary: {
    height: 28,
    paddingInline: 12,
    borderWidth: 0,
    borderRadius: 6,
    backgroundColor: cssVar.colorPrimary,
    color: '#fff',
    cursor: 'pointer',
  },
  panel: {
    width: 360,
    display: 'flex',
    flexDirection: 'column',
    borderLeftWidth: 1,
    borderLeftStyle: 'solid',
    borderLeftColor: cssVar.colorBorderSecondary,
    backgroundColor: cssVar.colorBgContainer,
  },
  panelHead: { display: 'flex', alignItems: 'center', gap: 6, padding: 10 },
  list: {
    flex: 1,
    overflow: 'auto',
    paddingInline: 10,
    display: 'grid',
    alignContent: 'start',
    gap: 10,
  },
  card: {
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    borderRadius: 10,
    overflow: 'hidden',
  },
  cardHead: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    padding: 8,
    backgroundColor: cssVar.colorFillQuaternary,
  },
  chip: {
    paddingInline: 6,
    borderRadius: 4,
    backgroundColor: cssVar.colorFillSecondary,
    fontFamily: cssVar.fontFamilyCode,
    fontSize: 11,
  },
  number: {
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: cssVar.colorTextQuaternary,
    color: '#fff',
    fontSize: 11,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
  },
  selector: {
    padding: 8,
    paddingBottom: 0,
    color: cssVar.colorTextTertiary,
    fontFamily: cssVar.fontFamilyCode,
    fontSize: 11,
    overflowWrap: 'anywhere',
  },
  message: { padding: 8, display: 'grid', gap: 4 },
  who: { display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 },
  time: { color: cssVar.colorTextTertiary, fontWeight: 400, fontSize: 11 },
  link: {
    borderWidth: 0,
    backgroundColor: 'transparent',
    color: cssVar.colorText,
    cursor: 'pointer',
    fontSize: 12,
    paddingInline: 4,
  },
  foot: {
    display: 'flex',
    justifyContent: 'space-between',
    padding: 10,
    color: cssVar.colorTextTertiary,
    fontSize: 11,
    fontFamily: cssVar.fontFamilyCode,
  },
  offline: {
    position: 'absolute',
    top: '50%',
    left: '50%',
    transform: 'translate(-50%, -50%)',
    width: 440,
    padding: 24,
    display: 'grid',
    gap: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: cssVar.colorBorderSecondary,
    backgroundColor: cssVar.colorBgContainer,
  },
  offlineTitle: { fontSize: 16, fontWeight: 600 },
  rebind: { display: 'flex', gap: 8 },
  urlInput: {
    flex: 1,
    height: 32,
    paddingInline: 10,
    borderRadius: 6,
    borderWidth: 1,
    borderStyle: 'solid',
    borderColor: cssVar.colorBorder,
    backgroundColor: cssVar.colorBgContainer,
    color: 'inherit',
  },
  muted: { color: cssVar.colorTextTertiary, fontSize: 12 },
});

const VIEWPORTS: Record<PreviewViewport, number | null> = { full: null, mobile: 390, tablet: 820 };

interface PreviewState {
  id: string;
  proxy: string;
  threads: Thread<PreviewAnchor>[];
  upstream: { error?: string; online: boolean };
  url: string;
  viewport: PreviewViewport;
}

type Rect = { h: number; w: number; x: number; y: number };

function Icon({
  label,
  onClick,
  active,
  children,
}: {
  active?: boolean;
  children: ReactNode;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      aria-label={label}
      aria-pressed={active}
      title={label}
      type="button"
      {...stylex.props(styles.icon, active && styles.active)}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

/**
 * A dev server running on this machine, framed through its preview proxy. In comment mode the
 * page's bridge reports the clicked element; the comment is kept against that route and element.
 */
export function DevPreviewLayout({ id }: { id: string }) {
  const { t } = useTranslation();
  const project = new URLSearchParams(location.search).get('project') ?? '';
  const query = project ? `?project=${encodeURIComponent(project)}` : '';
  const [data, setData] = useState<PreviewState | null>(null);
  const [failed, setFailed] = useState(false);
  const [route, setRoute] = useState('/');
  const [mode, setMode] = useState<'browse' | 'comment'>('browse');
  const [panel, setPanel] = useState(false);
  const [tab, setTab] = useState<'route' | 'all'>('route');
  const [draft, setDraft] = useState<{
    anchor: PreviewAnchor;
    point: { x: number; y: number };
  } | null>(null);
  const [text, setText] = useState('');
  const [rects, setRects] = useState<Record<string, Rect | null>>({});
  const [rebind, setRebind] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  // The frame loads a route once; later navigation happens inside it.
  const [frameRoute, setFrameRoute] = useState('/');
  const routeRef = useRef('/');
  const pendingLocate = useRef<{ id: string; route: string; selector: string } | null>(null);
  const relocate = useRef<(at: string) => void>(() => undefined);
  const frame = useRef<HTMLIFrameElement>(null);
  const reload = () => {
    setFrameRoute(routeRef.current);
    setReloadKey((key) => key + 1);
  };
  const online = data?.upstream.online ?? true;

  const load = useCallback(async () => {
    try {
      const response = await fetch(`/api/dev-preview/${encodeURIComponent(id)}${query}`, {
        cache: 'no-store',
      });
      if (!response.ok) throw new Error(String(response.status));
      const next = (await response.json()) as PreviewState;
      setData((previous) => {
        if (previous && !previous.upstream.online && next.upstream.online) {
          setFrameRoute(routeRef.current);
          setReloadKey((key) => key + 1);
        }
        return next;
      });
      setRebind((current) => current || next.url);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [id, query]);

  useEffect(() => {
    void load();
  }, [load]);
  // While the dev server is down, probe it every two seconds; reconnect once it answers.
  // Otherwise refresh every three seconds and on focus, so replies from the terminal appear.
  useEffect(() => {
    const timer = setInterval(
      () => {
        if (online && document.hidden) return;
        void load();
      },
      online ? 3000 : 2000,
    );
    window.addEventListener('focus', load);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', load);
    };
  }, [online, load]);

  const send = useCallback((message: Record<string, unknown>) => {
    frame.current?.contentWindow?.postMessage({ type: 'artdekt:preview', ...message }, '*');
  }, []);

  useEffect(() => {
    send({ action: 'mode', mode });
  }, [mode, send]);

  useEffect(() => {
    const toggle = (key: { ctrl?: boolean; key: string; meta?: boolean; shift?: boolean }) => {
      if (key.key === 'Escape') {
        setMode('browse');
        setDraft(null);
        return false;
      }
      if ((key.meta || key.ctrl) && key.shift && key.key.toLowerCase() === 'e') {
        setMode((current) => (current === 'comment' ? 'browse' : 'comment'));
        return true;
      }
      return false;
    };
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow) return;
      const message = event.data as { type?: string } & Record<string, any>;
      if (message?.type === 'artdekt:preview:route' && typeof message.route === 'string') {
        routeRef.current = message.route;
        setRoute(message.route);
        send({ action: 'mode', mode });
        const pending = pendingLocate.current;
        if (pending?.route === message.route) {
          pendingLocate.current = null;
          send({ action: 'locate', id: pending.id, selector: pending.selector, scroll: true });
        }
        relocate.current(message.route);
      } else if (message?.type === 'artdekt:preview:layout') {
        relocate.current(routeRef.current);
      } else if (message?.type === 'artdekt:preview:key' && typeof message.key === 'string') {
        // The page forwards the shell's shortcuts while it has the focus.
        toggle(message as never);
      } else if (message?.type === 'artdekt:preview:pick' && message.anchor) {
        setDraft({
          anchor: message.anchor,
          point: message.point ?? { x: message.anchor.rect.x, y: message.anchor.rect.y },
        });
        setText('');
      } else if (message?.type === 'artdekt:preview:located' && typeof message.id === 'string') {
        setRects((current) => ({ ...current, [message.id]: message.rect ?? null }));
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (
        toggle({ key: event.key, meta: event.metaKey, ctrl: event.ctrlKey, shift: event.shiftKey })
      )
        event.preventDefault();
    };
    window.addEventListener('message', onMessage);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('message', onMessage);
      window.removeEventListener('keydown', onKey);
    };
  }, [mode, send]);

  const threads = useMemo(
    () => (data?.threads ?? []).filter((thread) => thread.messages.some((m) => !m.deleted)),
    [data],
  );
  const here = threads.filter((thread) => thread.anchor.route === route);
  const open = threads.filter((thread) => thread.status === 'open');
  // Find where each open comment on a route sits now: on every route report, page load and
  // layout change the bridge sends, and when the comments change.
  relocate.current = (at: string) => {
    for (const thread of threads)
      if (thread.status === 'open' && thread.anchor.route === at)
        send({ action: 'locate', id: thread.id, selector: thread.anchor.selector });
  };
  const threadKey = threads.map((thread) => `${thread.id}:${thread.status}`).join(',');
  useEffect(() => {
    relocate.current(routeRef.current);
  }, [threadKey]);

  const post = async (suffix: 'comments' | 'config', body: unknown) => {
    const response = await fetch(`/api/dev-preview/${encodeURIComponent(id)}/${suffix}${query}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(String(response.status));
    const next = await response.json();
    if (suffix === 'comments')
      setData((current) => (current ? { ...current, threads: next.threads } : current));
    else setData(next);
  };

  const submit = async () => {
    if (!draft || !text.trim()) return;
    await post('comments', { op: 'create', anchor: draft.anchor, text });
    setDraft(null);
    setText('');
  };

  const locate = (thread: Thread<PreviewAnchor>) => {
    if (thread.anchor.route === route) {
      send({ action: 'locate', id: thread.id, selector: thread.anchor.selector, scroll: true });
      return;
    }
    // Scroll to it once the page reports that route.
    pendingLocate.current = {
      id: thread.id,
      route: thread.anchor.route,
      selector: thread.anchor.selector,
    };
    send({ action: 'navigate', to: thread.anchor.route });
  };

  if (failed && !data)
    return (
      <div {...stylex.props(styles.page)}>
        <p style={{ padding: 24 }}>{t('devPreview.failed')}</p>
      </div>
    );
  const width = data ? VIEWPORTS[data.viewport] : null;
  const host = data ? new URL(data.url).host : '';
  const shown = tab === 'route' ? here : threads;

  return (
    <div {...stylex.props(styles.page)}>
      <div {...stylex.props(styles.bar)}>
        <Icon label={t('devPreview.back')} onClick={() => location.assign('/')}>
          <ArrowLeft size={16} />
        </Icon>
        <Icon
          label={t('devPreview.goBack')}
          onClick={() => send({ action: 'navigate', to: 'back' })}
        >
          <ArrowLeft size={14} />
        </Icon>
        <Icon
          label={t('devPreview.goForward')}
          onClick={() => send({ action: 'navigate', to: 'forward' })}
        >
          <ArrowRight size={14} />
        </Icon>
        <Icon label={t('devPreview.reload')} onClick={reload}>
          <RotateCw size={14} />
        </Icon>
        <div {...stylex.props(styles.address)}>
          <span
            aria-label={t('devPreview.status')}
            role="status"
            title={
              data ? t(online ? 'devPreview.online' : 'devPreview.offline', { url: data.url }) : ''
            }
            {...stylex.props(styles.dot, online ? styles.online : styles.offlineDot)}
          />
          <input
            aria-label={t('devPreview.address')}
            key={`${host}${route}`}
            {...stylex.props(styles.input)}
            defaultValue={`${host}${route}`}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return;
              const value = event.currentTarget.value.trim();
              const next = value.startsWith(host) ? value.slice(host.length) : value;
              send({ action: 'navigate', to: next.startsWith('/') ? next : `/${next}` });
            }}
          />
        </div>
        <div {...stylex.props(styles.spacer)} />
        <Icon
          label={t('devPreview.viewport')}
          onClick={() => {
            if (!data) return;
            const order: PreviewViewport[] = ['full', 'mobile', 'tablet'];
            void post('config', {
              viewport: order[(order.indexOf(data.viewport) + 1) % order.length],
            });
          }}
        >
          <Monitor size={14} />
          {data ? t(`devPreview.${data.viewport}`) : ''}
        </Icon>
        <div {...stylex.props(styles.segment)}>
          <Icon
            active={mode === 'browse'}
            label={t('devPreview.browse')}
            onClick={() => setMode('browse')}
          >
            <MousePointer2 size={14} />
            {t('devPreview.browse')}
          </Icon>
          <Icon
            active={mode === 'comment'}
            label={t('devPreview.comment')}
            onClick={() => setMode('comment')}
          >
            <Crosshair size={14} />
            {t('devPreview.comment')}
          </Icon>
        </div>
        <Icon
          active={panel}
          label={t('devPreview.list')}
          onClick={() => setPanel((value) => !value)}
        >
          <PanelRight size={14} />
          {open.length}
        </Icon>
      </div>
      <div {...stylex.props(styles.body)}>
        <div {...stylex.props(styles.stage)}>
          {data && (
            <div {...stylex.props(styles.frameBox)} style={{ width: width ?? '100%' }}>
              <iframe
                key={reloadKey}
                ref={frame}
                src={`${data.proxy}${frameRoute}`}
                title={`preview/${id}`}
                {...stylex.props(styles.frame)}
                onLoad={() => {
                  send({ action: 'mode', mode });
                  relocate.current(routeRef.current);
                }}
              />
              {online &&
                here
                  .filter((thread) => thread.status === 'open')
                  .map((thread) => {
                    const found = rects[thread.id];
                    const rect = found ?? thread.anchor.rect;
                    return (
                      <button
                        key={thread.id}
                        title={found === null ? t('devPreview.missing') : thread.messages[0]?.text}
                        type="button"
                        aria-label={
                          found === null ? t('devPreview.missing') : thread.messages[0]?.text
                        }
                        {...stylex.props(styles.pin, found === null && styles.pinMissing)}
                        style={{ left: rect.x + rect.w, top: rect.y }}
                        onClick={() => {
                          setPanel(true);
                          setTab('route');
                        }}
                      >
                        {threads.indexOf(thread) + 1}
                      </button>
                    );
                  })}
              {draft && (
                <div
                  {...stylex.props(styles.composer)}
                  style={{ left: Math.max(8, draft.point.x), top: Math.max(8, draft.point.y + 12) }}
                >
                  <div {...stylex.props(styles.selector)}>{draft.anchor.selector}</div>
                  <textarea
                    autoFocus
                    aria-label={t('devPreview.comment')}
                    placeholder={t('devPreview.placeholder')}
                    value={text}
                    {...stylex.props(styles.textarea)}
                    onChange={(event) => setText(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) void submit();
                    }}
                  />
                  <div {...stylex.props(styles.row)}>
                    <button
                      type="button"
                      {...stylex.props(styles.link)}
                      onClick={() => setDraft(null)}
                    >
                      {t('devPreview.cancel')}
                    </button>
                    <button
                      disabled={!text.trim()}
                      type="button"
                      {...stylex.props(styles.primary)}
                      onClick={() => void submit()}
                    >
                      {t('devPreview.add')}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
          {data && !online && (
            <div {...stylex.props(styles.offline)}>
              <Unplug size={18} />
              <div {...stylex.props(styles.offlineTitle)}>{t('devPreview.waiting')}</div>
              <div>
                {t('devPreview.waitingBody', {
                  url: data.url,
                  error: data.upstream.error ?? 'offline',
                  count: threads.length,
                })}
              </div>
              <div {...stylex.props(styles.rebind)}>
                <input
                  aria-label={t('devPreview.address')}
                  value={rebind}
                  {...stylex.props(styles.urlInput)}
                  onChange={(event) => setRebind(event.target.value)}
                />
                <button
                  type="button"
                  {...stylex.props(styles.primary)}
                  onClick={() => void post('config', { url: rebind })}
                >
                  {t('devPreview.rebind')}
                </button>
              </div>
              <div {...stylex.props(styles.row)} style={{ justifyContent: 'space-between' }}>
                <span {...stylex.props(styles.muted)}>{t('devPreview.retrying')}</span>
                <button type="button" {...stylex.props(styles.link)} onClick={() => void load()}>
                  <RotateCw size={12} /> {t('devPreview.retry')}
                </button>
              </div>
            </div>
          )}
        </div>
        {panel && (
          <aside {...stylex.props(styles.panel)}>
            <div {...stylex.props(styles.panelHead)}>
              <div {...stylex.props(styles.segment)}>
                <Icon
                  active={tab === 'route'}
                  label={t('devPreview.route', { count: here.length })}
                  onClick={() => setTab('route')}
                >
                  {t('devPreview.route', { count: here.length })}
                </Icon>
                <Icon
                  active={tab === 'all'}
                  label={t('devPreview.all', { count: threads.length })}
                  onClick={() => setTab('all')}
                >
                  {t('devPreview.all', { count: threads.length })}
                </Icon>
              </div>
              <div {...stylex.props(styles.spacer)} />
              <Icon label={t('devPreview.cancel')} onClick={() => setPanel(false)}>
                <X size={14} />
              </Icon>
            </div>
            <div {...stylex.props(styles.list)}>
              {!shown.length && <div {...stylex.props(styles.muted)}>{t('devPreview.empty')}</div>}
              {shown.map((thread) => (
                <ThreadCard
                  key={thread.id}
                  missing={rects[thread.id] === null}
                  number={threads.indexOf(thread) + 1}
                  thread={thread}
                  onAct={(body) => void post('comments', body)}
                  onLocate={() => locate(thread)}
                />
              ))}
            </div>
            <div {...stylex.props(styles.foot)}>
              <span>preview/{id}</span>
              <span>{t('devPreview.localOnly')}</span>
            </div>
          </aside>
        )}
        {!panel && (
          <span {...stylex.props(styles.foot)} style={{ position: 'fixed', right: 0, bottom: 0 }}>
            {t('devPreview.localOnly')}
          </span>
        )}
      </div>
    </div>
  );
}

function ThreadCard({
  thread,
  number,
  missing,
  onLocate,
  onAct,
}: {
  missing: boolean;
  number: number;
  onAct: (body: Record<string, unknown>) => void;
  onLocate: () => void;
  thread: Thread<PreviewAnchor>;
}) {
  const { t, i18n } = useTranslation();
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  return (
    <div {...stylex.props(styles.card)}>
      <div {...stylex.props(styles.cardHead)}>
        <span {...stylex.props(styles.number)}>{number}</span>
        <span {...stylex.props(styles.chip)}>{thread.anchor.route}</span>
        <div {...stylex.props(styles.spacer)} />
        <button type="button" {...stylex.props(styles.link)} onClick={onLocate}>
          <LocateFixed size={12} /> {t('devPreview.locate')}
        </button>
      </div>
      <div {...stylex.props(styles.selector)}>
        {thread.anchor.selector}
        {missing ? ` · ${t('devPreview.missing')}` : ''}
      </div>
      {thread.messages
        .filter((message) => !message.deleted)
        .map((message) => (
          <div key={message.id} {...stylex.props(styles.message)}>
            <div {...stylex.props(styles.who)}>
              {message.author === 'human' ? t('devPreview.you') : (message.name ?? 'Agent')}
              <span {...stylex.props(styles.time)}>
                {new Date(message.at).toLocaleTimeString(i18n.language, {
                  hour: '2-digit',
                  minute: '2-digit',
                })}
              </span>
              <div {...stylex.props(styles.spacer)} />
              {message.author === 'human' && (
                <>
                  <button
                    type="button"
                    {...stylex.props(styles.link)}
                    onClick={() => setEditing({ id: message.id, text: message.text })}
                  >
                    {t('devPreview.edit')}
                  </button>
                  <button
                    type="button"
                    {...stylex.props(styles.link)}
                    onClick={() =>
                      onAct({ op: 'delete', threadId: thread.id, messageId: message.id })
                    }
                  >
                    {t('devPreview.delete')}
                  </button>
                </>
              )}
            </div>
            {editing?.id === message.id ? (
              <>
                <textarea
                  aria-label={t('devPreview.edit')}
                  value={editing.text}
                  {...stylex.props(styles.textarea)}
                  onChange={(event) => setEditing({ id: message.id, text: event.target.value })}
                />
                <div {...stylex.props(styles.row)}>
                  <button
                    type="button"
                    {...stylex.props(styles.link)}
                    onClick={() => setEditing(null)}
                  >
                    {t('devPreview.cancel')}
                  </button>
                  <button
                    type="button"
                    {...stylex.props(styles.primary)}
                    onClick={() => {
                      onAct({
                        op: 'edit',
                        threadId: thread.id,
                        messageId: message.id,
                        text: editing.text,
                      });
                      setEditing(null);
                    }}
                  >
                    {t('devPreview.save')}
                  </button>
                </div>
              </>
            ) : (
              <div style={{ whiteSpace: 'pre-wrap' }}>{message.text}</div>
            )}
          </div>
        ))}
      <div {...stylex.props(styles.row)} style={{ padding: 8, paddingTop: 0 }}>
        <button
          type="button"
          {...stylex.props(styles.link)}
          onClick={() =>
            onAct({
              op: 'status',
              threadId: thread.id,
              status: thread.status === 'open' ? 'resolved' : 'open',
            })
          }
        >
          {t(thread.status === 'open' ? 'devPreview.resolve' : 'devPreview.reopen')}
        </button>
      </div>
    </div>
  );
}
