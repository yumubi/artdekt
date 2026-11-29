/** Served by each preview proxy and loaded first in every proxied HTML page. */
export const PREVIEW_BRIDGE_PATH = '/__artdekt/preview-bridge.js';

/**
 * The page side of a dev server preview. It reports the route, and in comment mode outlines the
 * element under the pointer and reports the clicked one as an anchor. The element path follows
 * the artboard inspector's: `tag#id` where an id is stable, otherwise `tag:nth-of-type(n)` from
 * body. Messages: page → shell `artdekt:preview:{route,pick,located}`; shell → page
 * `{type:'artdekt:preview', action:'mode'|'locate'|'navigate'}`.
 */
export const previewBridge = (shell: string[]) => `(() => {
  if (window.__artdektPreview || window.parent === window) return;
  window.__artdektPreview = true;
  // Only the preview shell may hear this page or drive it.
  const SHELL = ${JSON.stringify(shell)};
  const post = (type, data) => {
    for (const origin of SHELL) window.parent.postMessage(Object.assign({ type: 'artdekt:preview:' + type }, data), origin);
  };
  const route = () => location.pathname + location.search + location.hash;
  let last = null;
  const report = () => {
    const next = route();
    if (next === last) return;
    last = next;
    post('route', { route: next, title: document.title });
  };
  for (const name of ['pushState', 'replaceState']) {
    const original = history[name];
    history[name] = function () {
      const result = original.apply(this, arguments);
      report();
      return result;
    };
  }
  addEventListener('popstate', report);
  addEventListener('hashchange', report);
  addEventListener('load', report);
  if (document.readyState !== 'loading') report();
  else document.addEventListener('DOMContentLoaded', report);

  const pathOf = (el) => {
    const segments = [];
    for (let node = el; node && node !== document.documentElement; node = node.parentElement) {
      const tag = node.tagName.toLowerCase();
      const parent = node.parentElement;
      const same = parent && node !== document.body
        ? Array.from(parent.children).filter((child) => child.tagName === node.tagName)
        : [];
      segments.unshift(
        node.id && node.id.length <= 64 && /^[A-Z][\\w-]*$/i.test(node.id)
          ? tag + '#' + node.id
          : same.length > 1 ? tag + ':nth-of-type(' + (same.indexOf(node) + 1) + ')' : tag,
      );
      if (node.id && /^[A-Z][\\w-]*$/i.test(node.id)) break;
      if (node === document.body) break;
    }
    return segments.join(' > ').slice(0, 4000);
  };
  const rectOf = (el) => {
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
  };
  const textOf = (el) => (el.getAttribute('aria-label') || el.innerText || el.textContent || '')
    .replace(/\\s+/g, ' ').trim().slice(0, 200);

  let mode = 'browse';
  let outline = null;
  const box = () => {
    if (outline && outline.isConnected) return outline;
    outline = document.createElement('div');
    outline.setAttribute('data-artdekt-preview', 'outline');
    outline.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483647;border:2px solid #3b82f6;border-radius:3px;background:rgba(59,130,246,.08);display:none';
    document.documentElement.appendChild(outline);
    return outline;
  };
  const show = (el) => {
    const o = box();
    if (!el) { o.style.display = 'none'; return; }
    const r = el.getBoundingClientRect();
    Object.assign(o.style, { display: 'block', left: r.x + 'px', top: r.y + 'px', width: r.width + 'px', height: r.height + 'px' });
  };
  const target = (event) => {
    const el = event.target;
    return el && el.nodeType === 1 && el !== outline ? el : null;
  };
  addEventListener('pointermove', (event) => { if (mode === 'comment') show(target(event)); }, true);
  // Pick on pointer release: a press that never becomes a click still names the element.
  for (const name of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click']) {
    addEventListener(name, (event) => {
      if (mode !== 'comment') return;
      event.preventDefault();
      event.stopPropagation();
      if (name !== 'pointerup') return;
      const el = target(event);
      if (!el) return;
      post('pick', {
        anchor: {
          route: route(),
          viewport: { w: innerWidth, h: innerHeight },
          kind: 'element',
          rect: rectOf(el),
          selector: pathOf(el),
          tag: el.tagName.toLowerCase(),
          text: textOf(el),
        },
        point: { x: event.clientX, y: event.clientY },
      });
    }, true);
  }
  // The shell's shortcuts still work while the focus is inside the page.
  addEventListener('keydown', (event) => {
    const toggle = (event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'e';
    if (event.key !== 'Escape' && !toggle) return;
    if (toggle) event.preventDefault();
    post('key', { key: event.key, meta: event.metaKey, ctrl: event.ctrlKey, shift: event.shiftKey });
  }, true);
  // Comment markers follow the page: say when its layout may have moved.
  let pending = false;
  const layout = () => {
    if (pending) return;
    pending = true;
    requestAnimationFrame(() => { pending = false; post('layout', {}); });
  };
  addEventListener('scroll', layout, true);
  addEventListener('resize', layout);
  new MutationObserver((records) => {
    if (records.some((record) => !outline || !outline.contains(record.target))) layout();
  }).observe(document.documentElement, { childList: true, subtree: true, attributes: true });
  addEventListener('message', (event) => {
    const data = event.data;
    if (event.source !== window.parent || !SHELL.includes(event.origin) || !data || data.type !== 'artdekt:preview') return;
    if (data.action === 'mode') {
      mode = data.mode === 'comment' ? 'comment' : 'browse';
      document.documentElement.style.cursor = mode === 'comment' ? 'crosshair' : '';
      if (mode !== 'comment') show(null);
    } else if (data.action === 'locate') {
      let el = null;
      try { el = document.querySelector(data.selector); } catch {}
      if (el && data.scroll) el.scrollIntoView({ block: 'center', inline: 'nearest' });
      post('located', { id: data.id, rect: el ? rectOf(el) : null });
      if (el && data.scroll) { show(el); setTimeout(() => { if (mode !== 'comment') show(null); }, 1500); }
    } else if (data.action === 'navigate') {
      if (data.to === 'back') history.back();
      else if (data.to === 'forward') history.forward();
      else if (data.to === 'reload') location.reload();
      else if (typeof data.to === 'string' && data.to.startsWith('/')) location.assign(data.to);
    }
  });
})();
`;
