import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { html } from 'oep:app';
import { check } from '../../failure.mjs';
import { bounded, stagingLimit } from '../../host-runtime.mjs';

const uri = 'ui://oep/preview.html';
const mimeType = 'text/html;profile=mcp-app';
const extension = 'io.modelcontextprotocol/ui';
const ui = {
  csp: { connectDomains: [], resourceDomains: [], frameDomains: [], baseUriDomains: [] },
};
const metadata = { ui: { resourceUri: uri }, 'ui/resourceUri': uri };

// The Worker creates a fresh SDK server for each HTTP request. Carry only the
// negotiated capability via a random signed session ID, never a process global.
// The binding is grant-specific. Every request still verifies OAuth twice.
export function negotiate(web, reader, body, request) {
  const tag = (nonce) => createHmac('sha256', reader.uiBinding).update(nonce).digest('base64url');
  let session;
  if (body.method === 'initialize') {
    const types = body.params?.capabilities?.extensions?.[extension]?.mimeTypes;
    if (!Array.isArray(types) || !types.includes(mimeType)) return;
    const nonce = randomUUID();
    session = nonce + '.' + tag(nonce);
  } else {
    const id = request.headers.get('mcp-session-id');
    if (!id || !/^[0-9a-f-]{36}\.[\w-]{43}$/.test(id)) return;
    const [nonce, signature] = id.split('.');
    if (!timingSafeEqual(Buffer.from(tag(nonce)), Buffer.from(signature))) return;
  }
  check(/^https:\/\/[a-z0-9.-]+$/.test(web), 'invalid-origin', 503);
  return {
    session,
    tools: new Set(['read', 'status']),
    metadata,
    register(server) {
      server.registerResource('oep-preview', uri, { mimeType, _meta: { ui } }, async () => ({
        contents: [
          {
            uri,
            mimeType,
            _meta: { ui },
            text: html.replace('data-web="WEB_ORIGIN"', 'data-web="' + web + '"'),
          },
        ],
      }));
    },
    result(name, response) {
      const { canvas, ...text } = response;
      const content = [{ type: 'text', text: JSON.stringify(bounded(text, stagingLimit)) }];
      const editor =
        name === 'read' ? (text.display?.pending.latest?.editor ?? text.openEditor) : text.editor;
      const view =
        name === 'read' ? (canvas ?? { kind: text.kind, content: text.version.content }) : canvas;
      // Fall back to a verified web link if duplicating a large read exceeds the output budget.
      const fallback = {
        content,
        structuredContent: {
          editor,
          omitted: canvas === null ? 'web-review' : 'resource-limit:output',
        },
      };
      if (!view) return fallback;
      const structuredContent = {
        ...view,
        editor,
        display: view.display ?? text.display,
        reviewLabel: text.label,
        pending: name === 'read' ? !!view.preview : text.status === 'pending',
      };
      try {
        return bounded({ content, structuredContent }, stagingLimit);
      } catch (error) {
        if (error.message !== 'resource-limit:output') throw error;
        return fallback;
      }
    },
  };
}
