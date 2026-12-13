import { setup, finish } from './product-store.mjs';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { build } from 'esbuild';
import { randomBytes, createHash } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
test('local Worker contracts', async (t) => {
  const bundle = await build({
    bundle: true,
    format: 'esm',
    platform: 'browser',
    entryPoints: ['fixture.mjs'],
    write: false,
    external: ['cloudflare:workers'],
  });
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      host: '127.0.0.1',
      workers: [
        {
          name: 'edge',
          modules: true,
          script: bundle.outputFiles[0].text,
          compatibilityDate: '2026-10-01',
          compatibilityFlags: ['global_fetch_strictly_public'],
          outboundService: () => {
            throw Error('no outbound requests');
          },
          durableObjects: { AUTH: { className: 'TestIssuer', useSQLite: true } },
          d1Databases: ['DB'],
        },
      ],
    }),
  );
  t.after(() => mf.dispose());
  const ns = await mf.getDurableObjectNamespace('AUTH', 'edge');
  const id = ns.idFromName('local');
  async function call(action, args = {}) {
    const r = await ns
      .get(id)
      .fetch('https://test.invalid/', { method: 'POST', body: JSON.stringify({ action, args }) });
    assert.equal(r.status, 200);
    return r.json();
  }
  const grant = async () => {
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    return { ...(await call('issue', { challenge })), verifier };
  };
  await t.test(
    'same code redeemed concurrently grants at most one token; replay invalidates it',
    async () => {
      const auth = await grant();
      const pair = await Promise.all([call('exchange', auth), call('exchange', auth)]);
      assert.deepEqual(pair.map((v) => v.status).sort(), [200, 400]);
      assert.equal(pair.find((v) => v.status === 400).error, 'invalid_grant');
      const token = pair.find((v) => v.status === 200).token;
      assert.ok(token);
      assert.equal(await call('valid', { token }), false);
    },
  );
  await t.test('revoked grant is unavailable immediately', async () => {
    const { token } = await call('exchange', await grant());
    assert.ok(token);
    assert.equal(await call('valid', { token }), true);
    assert.equal(await call('revoke'), 1);
    assert.equal(await call('valid', { token }), false);
  });
  const db = await mf.getD1Database('DB', 'edge');
  await setup(db);
  const seed = [
    "INSERT INTO identity VALUES ('user',1),('other',1)",
    "INSERT INTO entitlement VALUES ('user','oep',1,1),('user','separate',1,1),('other','oep',1,1)",
    "INSERT INTO access_grant VALUES ('grant','user','oep',1),('separate','user','separate',1),('other','other','oep',1)",
    "INSERT INTO artifact VALUES ('a','user','oep',1),('b','user','separate',1)",
  ];
  await db.batch(seed.map((sql) => db.prepare(sql)));
  const job = {
    id: 'a',
    attempt: 'one',
    subject: 'user',
    product: 'oep',
    request: 'request',
    digest: 'content',
    base: 1,
    identityEpoch: 1,
    productEpoch: 1,
    operations: 1,
    delegation: 'grant',
    expiresAt: Math.floor(Date.now() / 1000) + 300,
  };
  const usage = { cpuUs: 1000, wallMs: 5, peakKiB: 100, ok: true };
  const run = (changes, measured = usage) => finish(db, { ...job, ...changes }, measured);
  const count = (table) => db.prepare('SELECT count(*) AS n FROM ' + table).first('n');
  await t.test(
    'D1 revocation blocks an in-flight result even after regrant, other products retain access',
    async () => {
      await db
        .prepare(
          "UPDATE entitlement SET epoch=epoch+1, enabled=0 WHERE product='oep' AND subject='user'",
        )
        .run();
      assert.equal(await run({}), 'refused');
      await db
        .prepare(
          "UPDATE entitlement SET epoch=epoch+1, enabled=1 WHERE product='oep' AND subject='user'",
        )
        .run();
      assert.equal(await run({ attempt: 'two' }), 'refused');
      assert.equal(
        await run({ attempt: 'foreign', subject: 'other', delegation: 'other' }),
        'refused',
      );
      assert.equal(await count('receipt'), 0);
      assert.equal(
        await run({ attempt: 'independent', id: 'b', product: 'separate', delegation: 'separate' }),
        'saved',
      );
    },
  );
  await t.test('D1 parallel commits, event uniqueness and rollback', async () => {
    const candidate = { productEpoch: 3 };
    const results = await Promise.all(
      ['aa', 'bb'].map((attempt) => run({ ...candidate, attempt })),
    );
    assert.deepEqual(results.sort(), ['refused', 'saved']);
    await assert.rejects(run({ ...candidate, attempt: 'aa' }), /UNIQUE/);
    assert.equal(
      await run({ ...candidate, attempt: 'reuse', base: 2, digest: 'changed' }),
      'refused',
    );
    assert.equal(await count('receipt'), 2);
    assert.equal(await db.prepare("SELECT head FROM artifact WHERE id='a'").first('head'), 2);
    const before = await count('usage');
    await assert.rejects(run({ attempt: 'invalid', operations: 101 }), /invalid operation/);
    await assert.rejects(
      run({ attempt: 'unknown-cost' }, { ...usage, cpuUs: null }),
      /invalid measurement/,
    );
    await db
      .prepare(
        "CREATE TRIGGER fault BEFORE INSERT ON receipt BEGIN SELECT RAISE(ABORT,'fault'); END",
      )
      .run();
    await assert.rejects(
      run({ ...candidate, request: 'new', base: 2, attempt: 'write-failed' }),
      /fault/,
    );
    assert.equal(await count('usage'), before);
    await db.prepare('DROP TRIGGER fault').run();
    assert.equal(
      await run(
        { ...candidate, request: 'new', base: 2, attempt: 'write-failed' },
        { ...usage, ok: false },
      ),
      'failed',
    );
  });
  await t.test(
    'identity generation invalidates outstanding work and separates usage classes',
    async () => {
      await db.prepare("UPDATE identity SET epoch=epoch+1 WHERE id='user'").run();
      assert.equal(
        await run({
          base: 2,
          productEpoch: 3,
          operations: 100,
          attempt: 'old-session',
          request: 'req2',
        }),
        'refused',
      );
      assert.equal(
        await run({
          base: 2,
          identityEpoch: 2,
          productEpoch: 3,
          operations: 100,
          attempt: 'new-session',
          request: 'req2',
        }),
        'saved',
      );
      const groups = await db
        .prepare('SELECT class, sum(cpuUs) AS cpu FROM usage GROUP BY class ORDER BY class')
        .all();
      assert.deepEqual(groups.results, [
        { class: 'heavy', cpu: 2000 },
        { class: 'normal', cpu: 8000 },
      ]);
      assert.equal(await count('receipt'), 3);
    },
  );

  await t.test(
    'token to D1 proposal: revoke while running, reject stale result and saved token',
    async () => {
      await db.batch([
        db.prepare("INSERT INTO identity VALUES ('synthetic',1)"),
        db.prepare("INSERT INTO entitlement VALUES ('synthetic','oep',1,1)"),
        db.prepare("INSERT INTO artifact VALUES ('c','synthetic','oep',1)"),
      ]);
      const issue = async () => {
        const auth = await grant();
        const { token } = await call('exchange', auth);
        const principal = await call('principal', { token });
        assert.ok(principal);
        await db
          .prepare('INSERT INTO access_grant VALUES (?,?,?,1)')
          .bind(principal.delegation, principal.subject, principal.product)
          .run();
        return { token, principal };
      };
      const old = await issue();
      const prepared = { id: 'c', ...old.principal };
      // Disable the save-side grant before confirming revocation to the client.
      await db
        .prepare('UPDATE access_grant SET active=0 WHERE id=?')
        .bind(prepared.delegation)
        .run();
      assert.equal(await call('revoke'), 1);
      assert.equal(await call('principal', { token: old.token }), null);
      assert.equal(await run({ ...prepared, attempt: 'late' }), 'refused');
      const current = await issue();
      assert.equal(await run({ ...prepared, attempt: 'still-old' }), 'refused');
      assert.equal(
        await run({ id: 'c', ...current.principal, attempt: 'expired', expiresAt: 0 }),
        'refused',
      );
      assert.equal(await run({ id: 'c', ...current.principal, attempt: 'fresh' }), 'saved');
      assert.equal(await db.prepare("SELECT head FROM artifact WHERE id='c'").first('head'), 2);
    },
  );
});
