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
      name === 'read'
        ? JSON.parse(result.content[0].text).display.pending.latest.editor
        : JSON.parse(result.content[0].text).editor,
    );
    const original = await plain.callTool({ name, arguments: args });
    const clean = (r) => {
      const data = JSON.parse(r.content[0].text);
      delete data.editor;
      delete data.openEditor;
      assert.ok(data.editEditor);
      delete data.editEditor;
      delete data.display.pending.latest.preview;
      delete data.display.pending.latest.editor;
      return data;
    };
    assert.deepEqual(clean(result), clean(original));
    assert.equal(original.structuredContent, undefined);
    assert.deepEqual(Object.keys(result.structuredContent).sort(), [
      'content',
      'display',
      'editor',
      'kind',
      'pending',
      'preview',
      ...(name === 'status' ? ['reviewLabel'] : []),
    ]);
  }
  const context = await browser.newContext({
    offline: true,
    serviceWorkers: 'block',
    viewport: { width: 760, height: 600 },
  });
  try {
    const errors = [];
    // Give Chromium a real top-level site before creating the sandboxed
    // srcdoc. Nothing reaches a network, and site isolation stays enabled.
    // HTTP keeps the secure-context Service Worker API out of this offline fixture.
    // The test runner's registration blocker cannot read it in an opaque frame.
    const host = 'http://host.invalid/';
    const page = await context.newPage();
    await context.route('**/*', (route) => {
      const request = route.request();
      if (
        request.url() === host &&
        request.isNavigationRequest() &&
        request.frame() === page.mainFrame()
      )
        return route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' });
      errors.push('unexpected network');
      return route.abort();
    });
    page.setDefaultTimeout(5000);
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text().slice(0, 140));
    });
    await page.goto(host);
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
      const sibling = globalThis.document.createElement('iframe');
      sibling.name = 'sibling';
      sibling.hidden = true;
      sibling.srcdoc = '<!doctype html><body></body>';
      globalThis.document.body.append(frame, sibling);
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
    const frame = page.frameLocator('iframe[sandbox]');
    await send(read);
    assert.equal(await frame.locator('.source .oep-paper h1').textContent(), 'Untitled document');
    assert.equal(await frame.locator('.proposal .oep-change').textContent(), hostile + ' document');
    assert.match(await frame.locator('.oep-states').textContent(), /版 1.*承認待ち/);
    await send({
      structuredContent: {
        ...read.structuredContent,
        preview: undefined,
        pending: false,
        display: { ...read.structuredContent.display, pending: { count: 1 } },
      },
    });
    await frame.locator('.proposal').waitFor({ state: 'detached' });
    assert.equal(await frame.locator('.source .oep-paper h1').textContent(), 'Untitled document');
    const notice = await frame.locator('.oep-states').textContent();
    assert.match(notice, /承認待ち 1 件.*本人の確認画面/);
    assert.doesNotMatch(notice, /最新の提案|期限/);
    // The same valid result must be ignored for either wrong dimension
    // of the sender. Wait for actual delivery before checking the DOM.
    const message = { jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: status };
    await frame.locator('body').evaluate(() => {
      globalThis.delivery = new Promise((resolve) => {
        globalThis.addEventListener(
          'message',
          (event) =>
            resolve({
              parent: event.source === globalThis.parent,
              origin: event.origin,
              method: event.data.method,
            }),
          { once: true },
        );
      });
    });
    await page
      .frame({ name: 'sibling' })
      .evaluate((data) => globalThis.parent.frames[0].postMessage(data, '*'), message);
    const delivery = await frame.locator('body').evaluate(() => globalThis.delivery);
    assert.deepEqual(delivery, {
      parent: false,
      origin: new URL(host).origin,
      method: message.method,
    });
    assert.equal(await frame.locator('.oep-preview .proposal').count(), 0);
    // Navigating the real parent would tear down the child. Keep its
    // WindowProxy and vary only the reported origin for this second case.
    await frame.locator('body').evaluate((_, data) => {
      globalThis.dispatchEvent(
        new globalThis.MessageEvent('message', {
          data,
          source: globalThis.parent,
          origin: 'https://other.invalid',
        }),
      );
    }, message);
    assert.equal(await frame.locator('.oep-preview .proposal').count(), 0);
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
    await frame.locator('.source .oep-paper').waitFor();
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
export async function checkOtherGrant(connect, proposal, pendingId) {
  const { artifactId } = proposal;
  for (const apps of [false, true]) {
    const client = await connect(apps ? caps(mimeType) : undefined);
    const call = async (name, args) => {
      const response = await client.callTool({ name, arguments: args });
      assert.ok(!response.isError);
      const text = JSON.parse(response.content[0].text);
      const serialized = JSON.stringify(response);
      assert.ok(!serialized.includes(pendingId) && !serialized.includes(proposal.proposalId), name);
      assert.ok(!serialized.includes('Paragraph 99'), name);
      return { text, view: response.structuredContent };
    };
    for (const proposalId of [proposal.proposalId, pendingId]) {
      const { text, view } = await call('status', { artifactId, proposalId });
      assert.deepEqual(Object.keys(text).sort(), ['display', 'editor']);
      const ticket = new URL(text.editor).hash.slice(1).split('.')[0];
      assert.equal(JSON.parse(globalThis.Buffer.from(ticket, 'base64url').toString())[1], null);
      if (apps) assert.deepEqual(view, { editor: text.editor, omitted: 'web-review' });
    }
    const read = await call('read', { artifactId });
    assert.equal(read.view?.preview, undefined);
    const list = await call('list', {});
    for (const display of [
      read.text.display,
      list.text.items.find((i) => i.artifactId === artifactId).display,
      ...(apps ? [read.view.display] : []),
    ]) {
      assert.deepEqual(display.pending, { count: 1 });
      assert.match(display.note, /本人の確認画面/);
    }
  }
}
