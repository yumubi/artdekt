// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { DevPreviewLayout } from '../src/viewer/devpreview/DevPreviewLayout';
import { parseRoute } from '../src/viewer/lib/route';

vi.mock('@stylexjs/stylex', () => ({ create: (value: unknown) => value, props: () => ({}) }));
vi.mock('@lobehub/ui/stylex/cssVar.stylex', () => ({ cssVar: {} }));
vi.mock('../src/viewer/tokens.stylex', () => ({ brand: {}, color: {} }));

const anchor = (route: string, selector: string, text: string) => ({
  route,
  viewport: { w: 388, h: 532 },
  kind: 'element',
  rect: { x: 8, y: 88, w: 69, h: 25 },
  selector,
  tag: 'button',
  text,
});
const thread = (id: string, route: string, selector: string, text: string, message: string) => ({
  id,
  anchor: anchor(route, selector, text),
  status: 'open',
  statusAt: '2026-11-29T08:07:55.263Z',
  messages: [{ id: `${id}m`, author: 'human', text: message, at: '2026-11-29T08:07:55.263Z' }],
});

let state: Record<string, unknown>;
let root: Root;
const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
  void input;
  if (init?.method === 'POST') return Promise.resolve(Response.json({ threads: state.threads }));
  return Promise.resolve(Response.json(state));
});

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockClear();
  history.replaceState(null, '', '/preview/dev?project=%2Ftmp%2Fproj');
  state = {
    id: 'dev',
    url: 'http://localhost:5199',
    viewport: 'full',
    proxy: 'http://127.0.0.1:50355',
    upstream: { online: true },
    threads: [
      thread('t1', '/', 'button#pay', '立即支付', '默认样式太丑了'),
      thread('t2', '/settings', 'button#save', '保存设置', '有没有icon化的表达？'),
    ],
  };
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const render = () =>
  act(async () => {
    root.render(<DevPreviewLayout id="dev" />);
  });
const frame = () => document.querySelector('iframe')!;
const fromPage = (data: Record<string, unknown>) =>
  act(async () => {
    window.dispatchEvent(
      new MessageEvent('message', { data, source: frame().contentWindow as never }),
    );
  });
const button = (label: string) =>
  [...document.querySelectorAll('button')].find(
    (entry) => entry.getAttribute('aria-label') === label || entry.textContent?.trim() === label,
  )!;

test('a single segment after /preview is a dev preview; two are a read-only artifact preview', () => {
  expect(parseRoute('/preview/dev')).toEqual({ kind: 'devPreview', id: 'dev' });
  expect(parseRoute('/preview/document')).toEqual({ kind: 'devPreview', id: 'document' });
  expect(parseRoute('/preview/document/plan')).toEqual({
    kind: 'preview',
    type: 'document',
    id: 'plan',
  });
});

test('the toolbar shows the dev server and switches the page into comment mode', async () => {
  await render();
  expect(fetchMock.mock.calls[0]![0]).toBe('/api/dev-preview/dev?project=%2Ftmp%2Fproj');
  expect(frame().getAttribute('src')).toBe('http://127.0.0.1:50355/');
  await fromPage({ type: 'artdekt:preview:route', route: '/' });
  expect(
    (document.querySelector('input[aria-label="Preview address and route"]') as HTMLInputElement)
      .value,
  ).toBe('localhost:5199/');
  expect(button('Comments list').textContent).toContain('2');
  const post = vi.spyOn(frame().contentWindow!, 'postMessage');
  await act(async () => button('Comment').click());
  expect(post).toHaveBeenCalledWith(
    { type: 'artdekt:preview', action: 'mode', mode: 'comment' },
    '*',
  );
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  });
  expect(post).toHaveBeenLastCalledWith(
    { type: 'artdekt:preview', action: 'mode', mode: 'browse' },
    '*',
  );
  expect(document.body.textContent).toContain('local only');
});

test('clicking an element in comment mode opens a composer that saves the comment there', async () => {
  await render();
  await act(async () => button('Comment').click());
  const picked = anchor('/', 'body > main > button', '立即支付');
  await fromPage({ type: 'artdekt:preview:pick', anchor: picked, point: { x: 40, y: 140 } });
  const box = document.querySelector('textarea[aria-label="Comment"]') as HTMLTextAreaElement;
  expect(box).not.toBeNull();
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    setter.call(box, '按钮颜色改成主色');
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => button('Add comment').click());
  const [url, init] = fetchMock.mock.calls.find(([, options]) => options?.method === 'POST')!;
  expect(url).toBe('/api/dev-preview/dev/comments?project=%2Ftmp%2Fproj');
  expect(JSON.parse(String(init!.body))).toEqual({
    op: 'create',
    anchor: picked,
    text: '按钮颜色改成主色',
  });
});

test('the comments panel splits this route from all routes', async () => {
  await render();
  await fromPage({ type: 'artdekt:preview:route', route: '/' });
  await act(async () => button('Comments list').click());
  expect(button('This route (1)')).toBeDefined();
  expect(document.body.textContent).toContain('默认样式太丑了');
  expect(document.body.textContent).not.toContain('有没有icon化的表达？');
  await act(async () => button('All (2)').click());
  expect(document.body.textContent).toContain('有没有icon化的表达？');
});

test('a stopped dev server shows the offline panel and retries every two seconds', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  state.upstream = { online: false, error: 'ECONNREFUSED' };
  await render();
  expect(document.body.textContent).toContain('Waiting for the local server');
  expect(document.body.textContent).toContain('ECONNREFUSED');
  expect(document.body.textContent).toContain('2 comments');
  const before = fetchMock.mock.calls.length;
  state.upstream = { online: true };
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2100);
  });
  expect(fetchMock.mock.calls.length).toBeGreaterThan(before);
  expect(document.body.textContent).not.toContain('Waiting for the local server');
});

test('a reply the agent writes from the terminal shows up without reloading the page', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  await render();
  await fromPage({ type: 'artdekt:preview:route', route: '/' });
  await act(async () => button('Comments list').click());
  const [first] = state.threads as ReturnType<typeof thread>[];
  first!.messages.push({
    id: 'a1',
    author: 'agent',
    name: 'Claude Code',
    text: '已改成主色按钮',
    at: '2026-11-29T08:09:00.000Z',
  } as never);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(3100);
  });
  expect(document.body.textContent).toContain('已改成主色按钮');
  expect(document.body.textContent).toContain('Claude Code');
});

test('navigation inside the page keeps the frame loaded and re-finds the markers', async () => {
  await render();
  const post = vi.spyOn(frame().contentWindow!, 'postMessage');
  await fromPage({ type: 'artdekt:preview:route', route: '/' });
  expect(post).toHaveBeenCalledWith(
    { type: 'artdekt:preview', action: 'locate', id: 't1', selector: 'button#pay' },
    '*',
  );
  await fromPage({ type: 'artdekt:preview:route', route: '/settings' });
  // A single-page app navigated: the frame is not reloaded behind it.
  expect(frame().getAttribute('src')).toBe('http://127.0.0.1:50355/');
  expect(post).toHaveBeenCalledWith(
    { type: 'artdekt:preview', action: 'locate', id: 't2', selector: 'button#save' },
    '*',
  );
  post.mockClear();
  await fromPage({ type: 'artdekt:preview:layout' });
  expect(post).toHaveBeenCalledWith(
    { type: 'artdekt:preview', action: 'locate', id: 't2', selector: 'button#save' },
    '*',
  );
  await fromPage({ type: 'artdekt:preview:located', id: 't2', rect: null });
  await act(async () => button('Comments list').click());
  expect(document.body.textContent).toContain('Element no longer found');
});

test('locating a comment on another route navigates there, then scrolls to it', async () => {
  await render();
  await fromPage({ type: 'artdekt:preview:route', route: '/' });
  await act(async () => button('Comments list').click());
  await act(async () => button('All (2)').click());
  const post = vi.spyOn(frame().contentWindow!, 'postMessage');
  const locate = [...document.querySelectorAll('aside button')].filter((entry) =>
    entry.textContent?.includes('Locate element'),
  )[1] as HTMLButtonElement;
  await act(async () => locate.click());
  expect(post).toHaveBeenCalledWith(
    { type: 'artdekt:preview', action: 'navigate', to: '/settings' },
    '*',
  );
  await fromPage({ type: 'artdekt:preview:route', route: '/settings' });
  expect(post).toHaveBeenCalledWith(
    { type: 'artdekt:preview', action: 'locate', id: 't2', selector: 'button#save', scroll: true },
    '*',
  );
});

test('the shortcuts work while the focus is inside the page', async () => {
  await render();
  const post = vi.spyOn(frame().contentWindow!, 'postMessage');
  await fromPage({ type: 'artdekt:preview:key', key: 'E', meta: true, shift: true });
  expect(post).toHaveBeenCalledWith(
    { type: 'artdekt:preview', action: 'mode', mode: 'comment' },
    '*',
  );
  await fromPage({ type: 'artdekt:preview:key', key: 'Escape' });
  expect(post).toHaveBeenLastCalledWith(
    { type: 'artdekt:preview', action: 'mode', mode: 'browse' },
    '*',
  );
});
