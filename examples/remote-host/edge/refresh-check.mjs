import { setup } from './schema.mjs';
import { harness } from './harness.mjs';
import { randomBytes, createHash } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';

test('local public OAuth client', async (t) => {
  const local = await harness(t);
  const { call } = local;
  await setup(local.db);
  await local.db.batch([
    local.db.prepare("INSERT INTO identity VALUES ('synthetic',1)"),
    local.db.prepare("INSERT INTO entitlement VALUES ('synthetic','oep',7,1)"),
  ]);
  const issue = async (offline = true) => {
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const code = await call('issue', { challenge, loginEpoch: 1, offline });
    return code && { ...code, verifier };
  };
  const start = async () => {
    const code = await issue();
    const pair = await call('exchange', code);
    assert.ok(pair.token && pair.refresh);
    return { ...pair, clientId: code.clientId };
  };
  const rotate = async ({ clientId, refresh }) => {
    const next = await call('refresh', { clientId, refresh });
    assert.ok(next.token && next.refresh && next.refresh !== refresh);
    return { ...next, clientId };
  };
  const refused = (result) => {
    assert.equal(result.status, 400);
    assert.equal(result.error, 'invalid_grant');
    assert.ok(!result.refresh && !result.token);
  };
  await t.test('exchange cannot add offline consent', async () => {
    const pair = await call('exchange', { ...(await issue(false)), offline: true });
    assert.ok(pair.token && !pair.refresh);
    assert.equal((await call('principal', pair)).productEpoch, 7);
  });
  await t.test('an existing refresh token cannot replace offline consent', async () => {
    const seed = async (offline) => {
      const code = await issue(offline);
      const pair = await call('seedRefresh', code);
      assert.ok(pair.token && pair.refresh);
      const principal = await call('principal', { token: pair.token });
      assert.equal(principal.offline, offline);
      return { ...pair, clientId: code.clientId };
    };
    const permitted = await seed(true);
    const denied = await seed(false);
    refused(await call('refresh', { ...denied, offline: true }));
    assert.equal(await call('valid', { token: denied.token }), false);
    await rotate(permitted);
  });
  await t.test(
    'concurrent rotation issues one successor then revokes the whole grant',
    async () => {
      const first = await start();
      const change = () => call('refresh', { ...first, pause: true });
      const pair = await Promise.all([change(), change()]);
      assert.ok(pair.some((p) => p.paused));
      assert.deepEqual(pair.map((p) => p.status).sort(), [200, 400]);
      const next = pair.find((p) => p.status === 200);
      assert.ok(next.token && next.refresh && next.refresh !== first.refresh);
      refused(pair.find((p) => p.status === 400));
      for (const p of [first, next]) assert.equal(await call('valid', p), false);
      refused(await call('refresh', { ...next, clientId: first.clientId }));
    },
  );
  await t.test('older replay after restart revokes only its own grant', async () => {
    const first = await start();
    const other = await start();
    refused(await call('refresh', { ...first, clientId: other.clientId }));
    const second = await rotate(first);
    // Cross a cleanup page. The first marker must survive subsequent rotations.
    let latest = await rotate(second);
    for (let i = 0; i < 17; i++) latest = await rotate(latest);
    await local.start();
    refused(await call('refresh', { ...first, clientId: other.clientId }));
    refused(await call('refresh', { ...first, refresh: first.refresh + 'x' }));
    assert.ok(await call('valid', latest));
    refused(await call('refresh', first));
    assert.equal(await call('valid', latest), false);
    refused(await call('refresh', latest));
    assert.ok(await call('valid', other));
    await rotate(other);
  });
  await t.test('disabled entitlement and regrant do not reinstate old authority', async () => {
    const code = await issue();
    const initial = await start();
    await local.db.prepare('UPDATE entitlement SET enabled=0,epoch=8').run();
    assert.equal(await issue(), null);
    assert.equal(await call('valid', initial), false);
    await local.db.prepare('UPDATE entitlement SET enabled=1,epoch=9').run();
    assert.equal(await call('principal', initial), null);
    refused(await call('exchange', code));
    refused(await call('refresh', initial));
    const fresh = await rotate(await start());
    assert.equal((await call('principal', fresh)).productEpoch, 9);
  });
});
