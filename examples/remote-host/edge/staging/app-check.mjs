import assert from 'node:assert/strict';
import { fileURLToPath, URL } from 'node:url';

const mimeType = 'text/html;profile=mcp-app';
const uri = 'ui://oep/preview.html';
const caps = (type) => ({ extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: [type] } } });

export async function checkApp(browser, connect, doc, proposal, token, hostile) {
  const plain = await connect();
  const wrong = await connect(caps('text/html'));
  const app = await connect(caps(mimeType));
  for (const client of [plain, wrong]) {
    assert.ok((await client.listTools()).tools.every((t) => !t._meta?.ui));
    assert.equal(client.getServerCapabilities().resources, undefined);
    const response = await client.callTool({ name: 'read', arguments: doc });
    assert.equal(response.structuredContent, undefined);
    assert.equal(response.content[0].type, 'text');
    assert.ok(JSON.parse(response.content[0].text).editor);
  }
  assert.equal(
    (await plain.callTool({ name: 'status', arguments: { ...proposal, canvas: true } })).isError,
    true,
  );
  await assert.rejects(app.readResource({ uri: 'ui://oep/missing.html' }));
  const tools = (await app.listTools()).tools;
  assert.deepEqual(
    tools
      .filter((t) => t._meta?.ui?.resourceUri === uri)
      .map((t) => t.name)
      .sort(),
    ['read', 'status'],
  );
  assert.deepEqual(
    (await app.listResources()).resources.map((r) => r.uri),
    [uri],
  );
  const {
    contents: [resource],
  } = await app.readResource({ uri });
  assert.equal(resource.mimeType, mimeType);
  assert.deepEqual(resource._meta.ui.csp.connectDomains, []);
  assert.deepEqual(resource._meta.ui.csp.resourceDomains, []);
  assert.ok(!resource.text.includes(token));
  assert.ok(!resource.text.includes(hostile));
  const read = await app.callTool({ name: 'read', arguments: doc });
  const status = await app.callTool({ name: 'status', arguments: proposal });
  for (const [name, args, result] of [
    ['read', doc, read],
    ['status', proposal, status],
  ]) {
    assert.ok(!result.isError);
    assert.ok(!JSON.stringify(result).includes(token));
    assert.equal(
      result.structuredContent.editor,
      JSON.parse(result.content[0].text)[name === 'read' ? 'openEditor' : 'editor'],
    );
    const original = await plain.callTool({ name, arguments: args });
    const clean = (r) => {
      const data = JSON.parse(r.content[0].text);
      delete data.editor;
      delete data.openEditor;
      return data;
    };
    assert.deepEqual(clean(result), clean(original));
    assert.equal(original.structuredContent, undefined);
    assert.deepEqual(
      Object.keys(result.structuredContent).sort(),
      name === 'read' ? ['content', 'editor', 'kind'] : ['content', 'editor', 'kind', 'preview'],
    );
  }
  const context = await browser.newContext({
    offline: true,
    serviceWorkers: 'block',
    viewport: { width: 760, height: 600 },
  });
  try {
    const errors = [];
    await context.route('**/*', (route) => {
      errors.push('unexpected network');
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(5000);
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text().slice(0, 140));
    });
    await page.evaluate((html) => {
      const frame = globalThis.document.createElement('iframe');
      frame.setAttribute('sandbox', 'allow-scripts');
      frame.width = '720';
      frame.height = '510';
      globalThis.received = [];
      globalThis.addEventListener('message', (e) => {
        if (e.source !== frame.contentWindow) return;
        const m = e.data;
        globalThis.received.push(m);
        if (m.method === 'ui/initialize')
          frame.contentWindow.postMessage(
            {
              jsonrpc: '2.0',
              id: m.id,
              result: {
                protocolVersion: '2026-01-26',
                hostInfo: { name: 'local', version: '1' },
                hostCapabilities: { openLinks: {} },
                hostContext: {},
              },
            },
            '*',
          );
      });
      frame.srcdoc = html;
      globalThis.document.body.append(frame);
    }, resource.text);
    await page.waitForFunction(() =>
      globalThis.received.some((m) => m.method === 'ui/notifications/initialized'),
    );
    const send = (result) =>
      page.evaluate(
        (params) =>
          globalThis.document
            .querySelector('iframe')
            .contentWindow.postMessage(
              { jsonrpc: '2.0', method: 'ui/notifications/tool-result', params },
              '*',
            ),
        result,
      );
    const frame = page.frameLocator('iframe');
    await send(read);
    assert.equal(await frame.locator('.oep-paper h1').textContent(), 'Untitled document');
    await send(status);
    assert.equal(await frame.locator('.proposal .oep-change').textContent(), hostile + ' document');
    assert.equal(
      await frame.locator('.oep-paper img,.oep-paper script,#accept,#undo,#reject').count(),
      0,
    );
    await frame.locator('#open').click();
    await page.waitForFunction(() => globalThis.received.some((m) => m.method === 'ui/open-link'));
    const messages = await page.evaluate(() => globalThis.received);
    assert.equal(
      messages.find((m) => m.method === 'ui/open-link').params.url,
      status.structuredContent.editor,
    );
    assert.ok(
      messages.some((m) => m.method === 'ui/notifications/size-changed' && m.params.height > 0),
    );
    assert.ok(!messages.some((m) => m.method === 'tools/call'));
    await page.screenshot({
      path: fileURLToPath(new URL('../../../../work/r2-preview.png', import.meta.url)),
    });
    await send({
      ...status,
      structuredContent: {
        ...status.structuredContent,
        editor: 'https://other.invalid/review#abc.xyz',
      },
    });
    await frame.locator('#open').waitFor({ state: 'hidden' });
    assert.equal(await frame.locator('.oep-preview').count(), 0);
    await send(read);
    await frame.locator('.oep-paper').waitFor();
    await page.evaluate(() =>
      globalThis.document
        .querySelector('iframe')
        .contentWindow.postMessage(
          { jsonrpc: '2.0', method: 'ui/resource-teardown', id: 9, params: {} },
          '*',
        ),
    );
    await page.waitForFunction(() => globalThis.received.some((m) => m.id === 9 && m.result));
    assert.equal(await frame.locator('.oep-preview').count(), 0);
    assert.deepEqual(errors, []);
    assert.ok(app.transport.sessionId);
    return app.transport.sessionId;
  } finally {
    await context.close();
  }
}

export async function checkBinding(send, resource, session, token, expected) {
  const response = await send(resource, {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + token,
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
      'mcp-session-id': session,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  });
  assert.equal(response.status, expected === 401 ? 401 : 200);
  if (expected !== 401)
    assert.equal(
      (await response.json()).result.tools.some((t) => t._meta?.ui),
      expected,
    );
}
export async function checkOtherGrant(connect, proposal) {
  const client = await connect(caps(mimeType));
  const status = await client.callTool({ name: 'status', arguments: proposal });
  assert.equal(status.structuredContent?.omitted, 'web-review');
  assert.deepEqual(Object.keys(status.structuredContent).sort(), ['editor', 'omitted']);
}
