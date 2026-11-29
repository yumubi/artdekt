// @vitest-environment happy-dom
import { expect, test, vi } from 'vitest';

import { PREVIEW_BRIDGE } from '../src/server/preview-bridge';

test('in comment mode a click reports the element as an anchor instead of acting', async () => {
  document.body.innerHTML =
    '<main><ul><li>one</li><li><button class="primary">立即支付</button></li></ul><button id="save">保存设置</button></main>';
  history.replaceState(null, '', '/checkout?step=2');
  const messages: Record<string, any>[] = [];
  const parent = {
    postMessage: vi.fn((message: Record<string, any>) => messages.push(message)),
  };
  Object.defineProperty(window, 'parent', { value: parent, configurable: true });
  // Run the served script as the proxied page would.
  new Function(PREVIEW_BRIDGE)();
  expect(messages.find((m) => m.type === 'artdekt:preview:route')).toMatchObject({
    route: '/checkout?step=2',
  });
  history.pushState(null, '', '/settings');
  expect(messages.at(-1)).toMatchObject({ type: 'artdekt:preview:route', route: '/settings' });

  const send = (data: Record<string, unknown>) =>
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: 'artdekt:preview', ...data },
        source: parent as never,
      }),
    );
  const pay = document.querySelector('button.primary') as HTMLButtonElement;
  const clicked = vi.fn();
  pay.addEventListener('click', clicked);
  pay.click();
  expect(clicked).toHaveBeenCalledTimes(1);
  expect(messages.some((m) => m.type === 'artdekt:preview:pick')).toBe(false);

  send({ action: 'mode', mode: 'comment' });
  // Selection happens on pointer release, so a press without a click (clickCount 0) still picks.
  pay.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, clientX: 20, clientY: 30 }));
  pay.click();
  expect(clicked).toHaveBeenCalledTimes(1);
  expect(messages.filter((m) => m.type === 'artdekt:preview:pick')).toHaveLength(1);
  const pick = messages.find((m) => m.type === 'artdekt:preview:pick')!;
  expect(pick.anchor).toMatchObject({
    route: '/settings',
    kind: 'element',
    tag: 'button',
    text: '立即支付',
    selector: 'body > main > ul > li:nth-of-type(2) > button',
  });
  document.getElementById('save')!.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
  expect(messages.filter((m) => m.type === 'artdekt:preview:pick').at(-1)!.anchor.selector).toBe(
    'button#save',
  );

  send({ action: 'locate', id: 'a', selector: pick.anchor.selector });
  expect(messages.at(-1)).toMatchObject({ type: 'artdekt:preview:located', id: 'a' });
  expect(messages.at(-1)!.rect).not.toBeNull();
  send({ action: 'locate', id: 'b', selector: '#gone' });
  expect(messages.at(-1)).toMatchObject({ type: 'artdekt:preview:located', id: 'b', rect: null });
});
