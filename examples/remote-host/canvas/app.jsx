// The sandbox only exchanges protocol messages with its parent. No tool calls,
// ambient credentials, persistence or network requests.
import { mount } from './view.jsx';
const { document, parent, URL } = globalThis;
const container = document.getElementById('view');
const open = document.getElementById('open');
const notice = document.getElementById('notice');
const version = '2026-01-26';
let closed = false,
  origin,
  unmount,
  link,
  openLinks = false,
  counter = 1;
function send(message) {
  parent.postMessage({ jsonrpc: '2.0', ...message }, origin && origin !== 'null' ? origin : '*');
}
function clear() {
  unmount?.();
  unmount = link = undefined;
  container.replaceChildren();
  open.hidden = true;
}
function failed() {
  clear();
  notice.textContent = '表示できません。会話にあるリンクから保存版を確認してください。';
}
function show(result) {
  clear();
  try {
    if (result.isError) return failed();
    const { kind, content, preview, editor } = result.structuredContent;
    const url = new URL(editor);
    if (
      url.origin !== document.body.dataset.web ||
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.search ||
      url.pathname !== '/review' ||
      !/^#[\w-]+\.[\w-]+$/.test(url.hash)
    )
      return failed();
    if (result.structuredContent.omitted) {
      link = url.href;
      open.hidden = !openLinks;
      notice.textContent =
        result.structuredContent.omitted === 'web-review'
          ? 'この変更案は本人の確認画面でご覧ください。'
          : '表示上限を超えました。本人の確認画面から開いてください。';
      return;
    }
    const { display, reviewLabel, pending } = result.structuredContent;
    unmount = mount(container, { kind, content, preview, display, reviewLabel, pending }, failed);
    link = url.href;
    open.hidden = !openLinks;
    notice.textContent = openLinks
      ? '閲覧専用'
      : '本人の確認画面は会話のリンクから開いてください。';
  } catch {
    failed();
  }
}
open.addEventListener('click', () => {
  if (link && openLinks) send({ id: ++counter, method: 'ui/open-link', params: { url: link } });
});
let height;
const observer = new globalThis.ResizeObserver(() => {
  const next = Math.ceil(document.body.getBoundingClientRect().height);
  if (!closed && height !== next) {
    height = next;
    send({ method: 'ui/notifications/size-changed', params: { height } });
  }
});
globalThis.addEventListener('message', (event) => {
  const m = event.data;
  if (
    closed ||
    event.source !== parent ||
    !m ||
    m.jsonrpc !== '2.0' ||
    (origin !== undefined && event.origin !== origin)
  )
    return;
  if (origin === undefined) {
    if (m.id !== 1 || m.method || m.result?.protocolVersion !== version) return;
    origin = event.origin;
    openLinks = !!m.result.hostCapabilities?.openLinks;
    send({ method: 'ui/notifications/initialized', params: {} });
    observer.observe(document.body);
    return;
  }
  if (m.method === 'ui/notifications/tool-result') show(m.params);
  if (m.method === 'ui/notifications/tool-cancelled') failed();
  if (m.method === 'ui/resource-teardown') {
    closed = true;
    observer.disconnect();
    clear();
    notice.textContent = '';
    send({ id: m.id, result: {} });
  }
});
if (parent !== globalThis)
  send({
    id: 1,
    method: 'ui/initialize',
    params: {
      appInfo: { name: 'oep-preview', version: '1.0.0' },
      appCapabilities: {},
      protocolVersion: version,
    },
  });
