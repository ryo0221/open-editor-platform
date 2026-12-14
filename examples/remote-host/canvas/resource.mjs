import { createHash } from 'node:crypto';
import { browserAssets } from './build.mjs';

const hash = (text) => "'sha256-" + createHash('sha256').update(text).digest('base64') + "'";

// Build only trusted static bytes here. The view receives content after initialization.
export async function resourceHtml() {
  const { js, css } = await browserAssets('app.jsx');
  const style =
    css +
    'body{margin:0;padding:12px;font:14px system-ui;color:#37554c;background:white}.oep-preview{margin-top:0;grid-template-columns:repeat(auto-fit,minmax(min(100%,300px),1fr))}.oep-page{max-height:420px}footer{display:flex;gap:12px;align-items:center;justify-content:space-between}#open{font:inherit;border:0;border-radius:7px;color:white;background:#11695a;padding:10px 14px;cursor:pointer}';
  if (/<\/script/i.test(js) || /<\/style/i.test(style)) throw Error('Unexpected closing tag');
  const policy =
    "default-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'none'; img-src data:; script-src " +
    hash(js) +
    '; style-src ' +
    hash(style);
  return `<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="viewport" content="width=device-width,initial-scale=1"><title>変更のプレビュー</title><style>${style}</style></head><body data-web="WEB_ORIGIN"><div id="view"></div><footer><span id="notice" role="status">表示を待っています…</span><button id="open" hidden>本人の確認画面を開く</button></footer><script type="module">${js}</script></body></html>`;
}
