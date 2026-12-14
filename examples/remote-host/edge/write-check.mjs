// Offline only: official MCP client, workerd, isolated SDK workers, and an
// independent Chromium browser with user-verified WebAuthn assertions.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { URL } from 'node:url';
import { Buffer } from 'node:buffer';
import process from 'node:process';
import { join } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { harness } from './harness.mjs';
import { setup } from './schema.mjs';
import { signer } from '../store.mjs';
import { combinedHost } from './combined-host.mjs';
import { ceremonies, install } from './passkeys/ceremony.mjs';
import { virtualBrowser } from './passkeys/virtual.mjs';

const { Request } = globalThis;
const subject = 'synthetic';
const all = ['oep:read', 'oep:create', 'oep:prepare'];
test('delegated creation, proposal and independent human review', async (t) => {
  const { db, call } = await harness(t);
  await setup(db);
  await install(db);
  const { context, attach, sign } = await virtualBrowser(t);
  await attach();
  const account = ceremonies(db, { waitMs: 86400000 });
  const invite = await account.invite(subject);
  const register = await account.begin(subject, 'registration', 'register', invite);
  await account.complete(subject, 'registration', register.options.challenge, await sign(register));
  await db.prepare("INSERT INTO entitlement VALUES (?,'oep',1,1)").bind(subject).run();
  let intervene, afterSnapshot;
  const secret = randomBytes(32);
  const host = combinedHost({
    db,
    async call(...args) {
      const result = await call(...args);
      if (args[0] === 'snapshot' && afterSnapshot) {
        const once = afterSnapshot;
        afterSnapshot = null;
        await once();
      }
      return result;
    },
    account,
    subject,
    secret,
    beforePublish: async (action) => {
      const once = intervene;
      intervene = null;
      await once?.(action);
    },
  });
  const login = async () => {
    const login = await host.beginLogin(subject);
    const assertion = await sign(login.request);
    const cookie = await login.finish(assertion);
    await assert.rejects(login.finish(assertion));
    return cookie.split(';')[0];
  };
  const cookie = await login();
  const csrfFor = async (credential) => {
    const response = await host.handle(
      new Request(host.origin + '/review', { headers: { cookie: credential } }),
    );
    assert.equal(response.status, 200);
    return (await response.text()).match(/name="oep-csrf" content="([^"]+)"/)[1];
  };
  const csrf = await csrfFor(cookie);
  const post = async (action, body, extra = {}, status = 200) => {
    const response = await host.handle(
      new Request(host.origin + '/human/' + action, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          origin: host.origin,
          cookie,
          'x-oep-csrf': csrf,
          ...extra,
        },
        body: JSON.stringify(body),
      }),
    );
    const data = await response.json();
    assert.equal(response.status, status, data.error);
    return data;
  };
  const agent = async (scope = all, artifacts = [], offline = false) => {
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const grant = await call('issue', { loginEpoch: 1, challenge, scope, artifacts, offline });
    const { token } = await call('exchange', { ...grant, verifier });
    assert.ok(token);
    await db
      .prepare("INSERT INTO access_grant VALUES (?,?,'oep',1)")
      .bind(grant.delegation, subject)
      .run();
    const client = new Client({ name: 'delegated', version: '1' });
    t.after(() => client.close());
    await client.connect(
      new StreamableHTTPClientTransport(new URL(host.resource), {
        requestInit: { headers: { Authorization: 'Bearer ' + token } },
        fetch: (url, init) => host.mcp(new Request(url, init)),
      }),
    );
    const rpc = async (name, args = {}, denied = false) => {
      const result = await client.callTool({ name, arguments: args });
      assert.equal(
        !!result.isError,
        denied,
        name + ' ' + (result.isError ? result.content[0].text : ''),
      );
      if (!denied) return JSON.parse(result.content[0].text);
    };
    return { rpc, token, id: grant.delegation, client };
  };
  const main = await agent();
  const { rpc } = main;
  const create = { kind: 'slide', requestId: randomUUID() };
  const created = await rpc('create', create);
  const { artifactId } = created;
  const read = () => rpc('read', { artifactId });
  const count = async () => db.prepare('SELECT count(*) AS n FROM host_event').first('n');
  const proposal = async (title) => {
    const { version } = await read();
    return {
      artifactId,
      versionId: version.versionId,
      requestId: randomUUID(),
      summary: 'スライドの見出しを変更',
      operations: [
        {
          id: 'slide.set-title',
          version: '1.0.0',
          input: { slide: version.content.slides[0].id, title },
        },
      ],
    };
  };
  const prepare = async (title, via = rpc) => {
    const args = await proposal(title);
    const result = await via('prepare', args);
    const ref = { artifactId, proposalId: result.proposalId };
    const status = await via('status', ref);
    const ticket = new URL(status.editor).hash.slice(1);
    const view = await post('view', { ticket });
    return {
      args,
      result,
      ref,
      status,
      ticket,
      decision: {
        ticket,
        proof: view.proof,
        versionId: view.head.versionId,
        requestId: randomUUID(),
      },
    };
  };
  const before = await read();
  await t.test('scopes, consent, idempotency and role isolation', async () => {
    assert.deepEqual(await rpc('create', create), created);
    assert.equal(await count(), 1);
    await rpc('create', { ...create, kind: 'document' }, true);
    const stranger = await agent();
    assert.deepEqual((await stranger.rpc('list')).items, []);
    await stranger.rpc('read', { artifactId }, true);
    await stranger.rpc('prepare', await proposal('他の委任'), true);
    const reader = await agent(['oep:read'], [artifactId]);
    await reader.rpc('create', create, true);
    await reader.rpc('prepare', await proposal('読み取りのみ'), true);
    assert.equal((await reader.rpc('read', { artifactId })).version.versionId, created.versionId);
    const tools = (await main.client.listTools()).tools.map((x) => x.name).sort();
    assert.deepEqual(tools, ['catalog', 'create', 'history', 'list', 'prepare', 'read', 'status']);
    for (const name of ['accept', 'reject', 'undo', 'view']) await rpc(name, {}, true);
    assert.equal(await count(), 1);
  });
  const first = await prepare('本人が確認する変更案');
  await t.test('only a reviewed decision from the same human session may save', async () => {
    assert.equal(first.status.status, 'pending');
    assert.equal(first.result.display.label, '版 1 への提案・承認待ち');
    assert.deepEqual((await read()).version, before.version);
    assert.deepEqual(await rpc('prepare', first.args), first.result);
    await rpc('prepare', { ...first.args, summary: '別の要求' }, true);
    const { decision } = first;
    await post('accept', decision, { Authorization: 'Bearer ' + main.token }, 401);
    await post('accept', decision, { cookie: '__Host-oep-review=' + main.token }, 401);
    await post('accept', decision, { origin: 'https://mcp.example' }, 403);
    await post('accept', decision, { 'x-oep-csrf': 'wrong' }, 403);
    await post('accept', { ...decision, proof: 'wrong' }, {}, 409);
    const other = await login();
    await post('accept', decision, { cookie: other, 'x-oep-csrf': await csrfFor(other) }, 409);
    assert.equal(await count(), 2);
  });
  await t.test('accept in the browser, read the saved version, undo as a new version', async () => {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text());
    });
    await context.addCookies([
      {
        name: '__Host-oep-review',
        value: cookie.split('=')[1],
        url: host.origin + '/',
        secure: true,
        httpOnly: true,
        sameSite: 'Strict',
      },
    ]);
    await page.route(host.origin + '/**', async (route) => {
      const r = route.request();
      const response = await host.handle(
        new Request(r.url(), {
          method: r.method(),
          headers: await r.allHeaders(),
          body: r.postData() ?? undefined,
        }),
      );
      await route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: Buffer.from(await response.arrayBuffer()),
      });
    });
    page.setDefaultTimeout(15000);
    await page.goto(first.status.editor);
    for (const [name, width, height] of [
      ['desktop', 1240, 880],
      ['mobile', 390, 844],
    ]) {
      await page.setViewportSize({ width, height });
      await page.locator('#after').filter({ hasText: '本人が確認する変更案' }).waitFor();
      assert.ok(
        (await page.evaluate(() => globalThis.document.documentElement.scrollWidth)) <= width,
      );
      if (process.env.OEP_SHOTS)
        await page.screenshot({ path: join(process.env.OEP_SHOTS, name + '.png'), fullPage: true });
    }
    await page.locator('#accept').click();
    await page.locator('#message').filter({ hasText: '採用して保存しました' }).waitFor();
    const accepted = await read();
    assert.equal(accepted.version.content.slides[0].title, '本人が確認する変更案');
    assert.equal(accepted.version.parentVersionId, created.versionId);
    const status = await rpc('status', first.ref);
    assert.equal(status.status, 'accepted');
    assert.equal(status.author, 'agent/' + main.id);
    assert.match(status.decision.actor, /^human\//);
    await page.locator('#undo').click();
    await page.locator('#message').filter({ hasText: '取り消し' }).waitFor();
    const undone = await read();
    assert.equal(undone.version.contentHash, before.version.contentHash);
    assert.equal(undone.version.parentVersionId, accepted.version.versionId);
    assert.equal((await rpc('history', { artifactId })).items.length, 3);
    assert.deepEqual(errors, []);
    await page.close();
  });
  await t.test('reject and retry leave the head unchanged', async () => {
    const p = await prepare('採用しない変更案');
    const n = await count();
    const rejected = await post('reject', p.decision);
    assert.deepEqual(await post('reject', p.decision), rejected);
    await post('accept', p.decision, {}, 409);
    assert.equal((await rpc('status', p.ref)).status, 'rejected');
    assert.equal((await read()).version.versionId, p.decision.versionId);
    assert.equal(await count(), n + 1);
  });
  const unchanged = async (p, n) => {
    assert.equal(await count(), n);
    assert.equal((await read()).version.versionId, p.decision.versionId);
    assert.equal((await rpc('status', p.ref)).status, 'pending');
  };
  await t.test(
    'a partial batch rolls back, then the identical decision saves exactly once',
    async () => {
      const p = await prepare('保存障害');
      const n = await count();
      await db
        .prepare(
          `CREATE TRIGGER fail_receipt BEFORE INSERT ON host_entry
      WHEN NEW.collection='receipt' BEGIN SELECT RAISE(ABORT,'receipt unavailable'); END`,
        )
        .run();
      try {
        await post('accept', p.decision, {}, 503);
      } finally {
        await db.prepare('DROP TRIGGER fail_receipt').run();
      }
      await unchanged(p, n);
      const accepted = await post('accept', p.decision);
      assert.deepEqual(await post('accept', p.decision), accepted);
      assert.equal((await read()).version.versionId, accepted.versionId);
      assert.equal(await count(), n + 1);
    },
  );
  await t.test(
    'a concurrent rejection wins before publication of the accepted version',
    async () => {
      const p = await prepare('競合');
      const n = await count();
      intervene = () => post('reject', { ...p.decision, requestId: randomUUID() });
      await post('accept', p.decision, {}, 409);
      assert.equal(await count(), n + 1);
      assert.equal((await read()).version.versionId, p.decision.versionId);
      assert.equal((await rpc('status', p.ref)).status, 'rejected');
    },
  );
  await t.test('a changed base or a logged-out reviewer blocks publication', async () => {
    const p = await prepare('保存直前の照合');
    const n = await count();
    intervene = () =>
      db.prepare('UPDATE artifact SET head=head+1 WHERE id=?').bind(artifactId).run();
    try {
      await post('accept', p.decision, {}, 409);
    } finally {
      await db.prepare('UPDATE artifact SET head=head-1 WHERE id=?').bind(artifactId).run();
    }
    await unchanged(p, n);
    const proposalId = p.ref.proposalId;
    const old = await db
      .prepare("SELECT body FROM host_entry WHERE collection='proposal' AND id=?")
      .bind(proposalId)
      .first('body');
    const changeBody = (body) =>
      db
        .prepare("UPDATE host_entry SET body=? WHERE collection='proposal' AND id=?")
        .bind(body, proposalId)
        .run();
    intervene = () => changeBody('{}');
    try {
      await post('accept', p.decision, {}, 409);
    } finally {
      await changeBody(old);
    }
    await unchanged(p, n);
    const other = await login();
    const headers = { cookie: other, 'x-oep-csrf': await csrfFor(other) };
    const { proof } = await post('view', { ticket: p.ticket }, headers);
    intervene = () => post('exit', {}, headers);
    await post('accept', { ...p.decision, proof }, headers, 409);
    await post('view', { ticket: p.ticket }, headers, 401);
    await unchanged(p, n);
  });
  const disable = (id) => db.prepare('UPDATE access_grant SET active=0 WHERE id=?').bind(id).run();
  await t.test(
    'revoking the OAuth author at either commit point leaves no partial write',
    async () => {
      const first = await agent(['oep:read', 'oep:prepare'], [artifactId]);
      const n = await count();
      intervene = () => disable(first.id);
      await assert.rejects(first.rpc('prepare', await proposal('失効')), { code: 401 });
      assert.equal(await count(), n);
      const second = await agent(['oep:read', 'oep:prepare'], [artifactId]);
      const p = await prepare('承認前の失効', second.rpc);
      intervene = () => disable(second.id);
      await post('accept', p.decision, {}, 409);
      assert.equal(await count(), n + 1);
      assert.equal((await read()).version.versionId, p.decision.versionId);
      assert.deepEqual(Object.keys(await rpc('status', p.ref)).sort(), ['display', 'editor']);
      assert.equal((await post('view', { ticket: p.ticket })).review.status, 'revoked');
    },
  );
  await t.test('logout during view suppresses content, preview and proof', async () => {
    const other = await login();
    const headers = { cookie: other, 'x-oep-csrf': await csrfFor(other) };
    const args = { ticket: first.ticket };
    const shown = await post('view', args, headers);
    assert.ok(shown.content && shown.preview && shown.proof);
    afterSnapshot = () => post('exit', {}, headers);
    assert.deepEqual(await post('view', args, headers, 401), { error: 'unauthorized' });
  });
  await t.test(
    'the issuer grant outlives the original bearer only with offline consent',
    async () => {
      const proposer = await agent(['oep:read', 'oep:prepare'], [artifactId], true);
      const p = await prepare('期限の異なる資格', proposer.rpc);
      const key = p.ref.proposalId;
      // Model an older signed proposal without sleeping for a full bearer TTL.
      // Only the recorded bearer deadline changes. The issuer grant stays live.
      const mac = signer(secret);
      const record = JSON.parse(
        await db
          .prepare("SELECT body FROM host_entry WHERE collection='proposal' AND id=?")
          .bind(key)
          .first('body'),
      );
      const { grants } = await call('snapshot');
      assert.ok(grants.find((g) => g.id === proposer.id).expires > record.expires);
      assert.ok(grants.find((g) => g.id === main.id).expires < record.expires);
      record.sourceGrant.expires = Date.now() - 1000;
      record.grant = mac('grant', record.sourceGrant);
      const body = JSON.stringify(record);
      await db
        .prepare(
          "UPDATE host_entry SET body=?,tag=? WHERE owner=? AND collection='proposal' AND id=?",
        )
        .bind(body, mac('entry', subject, 'proposal', key, body), subject, key)
        .run();
      const ticket = p.ticket;
      const view = await post('view', { ticket });
      assert.equal(view.review.status, 'pending');
      const accepted = await post('accept', { ...p.decision, proof: view.proof });
      assert.equal((await read()).version.versionId, accepted.versionId);
    },
  );
  await t.test(
    'the owner can undo a previously accepted change after revoking its proposer',
    async () => {
      const proposer = await agent(['oep:read', 'oep:prepare'], [artifactId]);
      const original = await read();
      const { ticket, decision } = await prepare('採用後に委任を取消', proposer.rpc);
      const accepted = await post('accept', decision);
      await disable(proposer.id);
      await assert.rejects(proposer.client.listTools(), { code: 401 });
      const reviewed = await post('view', { ticket });
      assert.equal(reviewed.undoVersion, original.version.versionId);
      const undo = {
        ticket,
        versionId: accepted.versionId,
        proof: reviewed.proof,
        requestId: randomUUID(),
      };
      await post('undo', { ...undo, proof: decision.proof }, {}, 409);
      const restored = await post('undo', undo);
      assert.deepEqual(await post('undo', undo), restored);
      const current = await read();
      assert.equal(current.version.parentVersionId, accepted.versionId);
      assert.equal(current.version.contentHash, original.version.contentHash);
    },
  );
  await t.test('regrant cannot authorize a delayed decision from an earlier epoch', async () => {
    const p = await prepare('世代変更');
    const n = await count();
    intervene = () =>
      db
        .prepare("UPDATE entitlement SET epoch=epoch+1 WHERE subject=? AND product='oep'")
        .bind(subject)
        .run();
    await post('accept', p.decision, {}, 409);
    await post('accept', p.decision, {}, 401);
    await assert.rejects(read(), { code: 401 });
    assert.equal(await count(), n);
    const fresh = await agent(['oep:read'], [artifactId]);
    assert.equal((await fresh.rpc('read', { artifactId })).version.versionId, p.decision.versionId);
    assert.deepEqual(Object.keys(await fresh.rpc('status', p.ref)).sort(), ['display', 'editor']);
    const session = await login();
    const view = await post(
      'view',
      { ticket: p.ticket },
      { cookie: session, 'x-oep-csrf': await csrfFor(session) },
    );
    assert.equal(view.review.status, 'revoked');
  });
});
