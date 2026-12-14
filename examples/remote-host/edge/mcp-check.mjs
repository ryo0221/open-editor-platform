import { streamEndpoint } from '../stream.mjs';
// Run the official MCP client and HTTP transport without listening or making
// external requests. The verified subject is fixed by this synthetic driver.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { randomBytes, createHash } from 'node:crypto';
import { URL } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import { openStore } from '../store.mjs';
import { readEndpoint } from '../read-mcp.mjs';
import { harness } from './harness.mjs';
import { setup } from './schema.mjs';

const resource = 'https://mcp.example/mcp';
const { Request } = globalThis;
test('OAuth to MCP read-only via Streamable HTTP', async (t) => {
  const { db, call } = await harness(t);
  await setup(db);
  await db.batch([
    db.prepare("INSERT INTO identity VALUES ('synthetic',1),('other',1)"),
    db.prepare("INSERT INTO entitlement VALUES ('synthetic','oep',1,1)"),
    db.prepare(
      "INSERT INTO artifact VALUES ('shared','synthetic','oep',2),('hidden','synthetic','oep',1),('foreign','other','oep',1)",
    ),
  ]);
  const store = openStore(':memory:', randomBytes(32));
  t.after(() => store.close());
  for (const id of ['shared', 'hidden', 'foreign']) {
    // Include even a stale local copy of the foreign artifact. D1 must exclude it.
    const v = {
      artifactId: id,
      versionId: id + '1',
      content: { text: 'first-' + id },
      parentVersionId: null,
    };
    store.put('synthetic', 'version', v.versionId, v);
    const latest =
      id === 'shared'
        ? { ...v, versionId: 'shared2', parentVersionId: v.versionId, content: { text: 'second' } }
        : v;
    if (latest !== v) store.put('synthetic', 'version', latest.versionId, latest);
    store.put('synthetic', 'head', id, {
      artifactId: id,
      versionId: latest.versionId,
      kind: 'document',
    });
  }
  const issue = async (scope = ['oep:read']) => {
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const consent = await call('issue', {
      challenge,
      loginEpoch: 1,
      scope,
      artifacts: ['shared', 'foreign'],
      offline: true,
    });
    const pair = await call('exchange', { ...consent, verifier });
    assert.ok(pair.token && pair.refresh);
    return { ...consent, ...pair };
  };
  const activate = async (grant) =>
    db
      .prepare("INSERT INTO access_grant VALUES (?,'synthetic','oep',1)")
      .bind(grant.delegation)
      .run();
  const verify = (args) => call('reader', args);
  const endpoint = await readEndpoint({ resource, verify, store, inputs: { timeZone: 'UTC' } });
  const connect = async ({ token }) => {
    const client = new Client({ name: 'oep-offline', version: '1' });
    t.after(() => client.close());
    await client.connect(
      new StreamableHTTPClientTransport(new URL(resource), {
        requestInit: { headers: { Authorization: 'Bearer ' + token } },
        fetch: (url, init) => endpoint(new Request(url, init)),
      }),
    );
    return client;
  };
  const first = await issue();
  assert.equal(await call('principal', { token: first.token }), null);
  await assert.rejects(connect(first), { code: 401 });
  await activate(first);
  assert.equal(await verify({ resource: resource + '/wrong', token: first.token }), null);
  const writeOnly = await issue(['oep:prepare']);
  await activate(writeOnly);
  await assert.rejects(connect(writeOnly), { code: 401 });
  const client = await connect(first);
  await t.test('only the consented and currently owned fixed versions can be read', async () => {
    const tools = await client.listTools();
    assert.deepEqual(tools.tools.map((x) => x.name).sort(), ['catalog', 'history', 'list', 'read']);
    const invoke = async (name, args = {}) => {
      const result = await client.callTool({ name, arguments: args });
      assert.ok(!result.isError);
      return JSON.parse(result.content[0].text);
    };
    assert.ok((await invoke('catalog')).kinds.includes('document'));
    assert.deepEqual(
      (await invoke('list')).items.map((v) => v.artifactId),
      ['shared'],
    );
    const artifactId = 'shared';
    assert.deepEqual(
      (await invoke('history', { artifactId })).items.map((v) => v.versionId),
      ['shared2', 'shared1'],
    );
    const fixed = await invoke('read', { artifactId, versionId: 'shared1' });
    assert.equal(fixed.version.content.text, 'first-shared');
    assert.equal('editor' in fixed, false);
    for (const args of [
      { artifactId: 'hidden' },
      { artifactId: 'foreign' },
      { artifactId, versionId: 'hidden1' },
    ]) {
      const denied = await client.callTool({ name: 'read', arguments: args });
      assert.equal(denied.isError, true);
      assert.equal(JSON.parse(denied.content[0].text).error, 'not-found');
    }
    for (const name of ['prepare', 'accept', 'create']) {
      const result = await client.callTool({ name, arguments: {} });
      assert.equal(result.isError, true);
    }
  });
  for (const change of ['ownership', 'revocation']) {
    await t.test(change + ' after lookup suppresses the entire buffered result', async () => {
      let checks = 0;
      const gate = await readEndpoint({
        resource,
        store,
        inputs: { timeZone: 'UTC' },
        verify: async (args) => {
          if (++checks === 2 && change === 'ownership')
            await db.prepare("UPDATE artifact SET owner='other' WHERE id='shared'").run();
          else if (checks === 2)
            await db
              .prepare('UPDATE access_grant SET active=0 WHERE id=?')
              .bind(first.delegation)
              .run();
          return verify(args);
        },
      });
      const req = new Request(resource, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + first.token,
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'read', arguments: { artifactId: 'shared' } },
        }),
      });
      const control = await endpoint(req.clone());
      assert.equal(control.status, 200);
      assert.match(await control.text(), /second/);
      const response = await gate(req);
      assert.equal(checks, 2);
      assert.equal(response.status, 401);
      assert.equal(await response.text(), '');
      if (change === 'ownership')
        await db.prepare("UPDATE artifact SET owner='synthetic' WHERE id='shared'").run();
      else await assert.rejects(client.listTools(), { code: 401 });
    });
  }
  await t.test('replayed refresh blocks an already connected successor', async () => {
    const active = await issue();
    await activate(active);
    const successor = await call('refresh', active);
    const live = await connect(successor);
    assert.equal((await live.listTools()).tools.length, 4);
    assert.equal((await call('refresh', active)).status, 400);
    await assert.rejects(live.callTool({ name: 'list', arguments: {} }), { code: 401 });
  });
});

test('a display rename during a request is not a grant change', async () => {
  const run = async (change) => {
    let step = 0;
    const expires = Date.now() + 60000;
    const serve = streamEndpoint({
      resource,
      sign: JSON.stringify,
      tools: () => new Set(['read']),
      verify: async () => ({
        owner: 'synthetic',
        id: 'grant',
        scope: ['one'],
        displayName: 'before',
        expires,
        ...(step++ ? change : {}),
      }),
    });
    const response = await serve(
      new Request(resource, {
        method: 'POST',
        headers: {
          authorization: 'Bearer synthetic',
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      }),
    );
    return response.status;
  };
  assert.equal(await run({ displayName: 'after' }), 200);
  assert.equal(await run({ displayName: 'after', scope: [] }), 401);
});
