import { setup } from './schema.mjs';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { build } from 'esbuild';
import { randomBytes, createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
test('the store exposes no unguarded SQL operations', async () => {
  const { metafile } = await build({
    entryPoints: ['product-store.mjs'],
    format: 'esm',
    metafile: true,
    write: false,
  });
  assert.deepEqual(Object.values(metafile.outputs)[0].exports, ['ProductStore']);
});
test('local Worker contracts', async (t) => {
  const bundle = await build({
    bundle: true,
    format: 'esm',
    platform: 'browser',
    entryPoints: ['fixture.mjs'],
    write: false,
    external: ['cloudflare:workers'],
  });
  const resourcePersistencePath = await mkdtemp(join(tmpdir(), 'oep-issuer-'));
  const options = {
    ...convertV4MiniflareOptions({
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
    resourcePersistencePath,
  };
  let mf, ns, db;
  async function start() {
    mf = new Miniflare(options);
    ns = await mf.getDurableObjectNamespace('AUTH', 'edge');

    db = await mf.getD1Database('DB', 'edge');
  }
  t.after(async () => {
    try {
      await mf?.dispose();
    } finally {
      await rm(resourcePersistencePath, { recursive: true, force: true });
    }
  });
  await start();
  async function call(action, args = {}, status = 200, subject = 'synthetic', route = subject) {
    const r = await ns.get(ns.idFromName(route)).fetch('https://test.invalid/', {
      method: 'POST',
      body: JSON.stringify({ action, args, subject }),
    });
    assert.equal(r.status, status);
    return r.json();
  }
  await setup(db);
  await db.batch([
    db.prepare("INSERT INTO identity VALUES ('synthetic',1)"),
    db.prepare("INSERT INTO entitlement VALUES ('synthetic','oep',1,1)"),
    db.prepare("INSERT INTO artifact VALUES ('c','synthetic','oep',1)"),
  ]);
  const grant = async (subject = 'synthetic') => {
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    return { ...(await call('issue', { challenge }, 200, subject)), verifier };
  };
  await t.test(
    'same code redeemed concurrently grants at most one token; replay invalidates it',
    async () => {
      const auth = { ...(await grant()), pause: true };
      const pair = await Promise.all([call('exchange', auth), call('exchange', auth)]);
      assert.ok(pair.some((v) => v.paused));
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
  const lookup = (job) => call('lookup', { job }, 200, job.subject);
  const record = (changes, measurement = usage) =>
    call(
      'finish',
      { job: { ...job, ...changes }, measurement },
      200,
      changes.subject ?? job.subject,
    );
  const run = async (changes, measured) => (await record(changes, measured)).result;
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
  const candidate = { productEpoch: 3 };
  await t.test('D1 parallel commits and authenticated replay', async () => {
    const retry = (changes = {}) => lookup({ ...job, ...candidate, ...changes });
    assert.deepEqual(await retry(), { result: 'ready' });
    const results = await Promise.all(
      ['aa', 'bb'].map((attempt) => record({ ...candidate, attempt })),
    );
    assert.deepEqual(results.map((r) => r.result).sort(), ['duplicate', 'saved']);
    assert.deepEqual(
      results.map((r) => r.version),
      [2, 2],
    );
    const before = await count('usage');
    const duplicate = { result: 'duplicate', version: 2 };
    assert.deepEqual(await retry(), duplicate);
    assert.deepEqual(await retry({ digest: 'changed' }), { result: 'conflict' });
    assert.deepEqual(await retry({ base: 2 }), { result: 'conflict' });
    assert.deepEqual(await retry({ delegation: 'other' }), { result: 'refused' });
    assert.deepEqual(await retry({ expiresAt: 0 }), { result: 'refused' });
    assert.deepEqual(await record({ ...candidate, attempt: 'aa' }), duplicate);
    await assert.rejects(
      record({ ...candidate, attempt: 'aa', digest: 'altered' }),
      /attempt mismatch/,
    );
    assert.equal(await count('usage'), before);
    assert.deepEqual(await record({ ...candidate, attempt: 'reuse', digest: 'changed' }), {
      result: 'conflict',
    });
    assert.equal(await run({ ...candidate, request: 'another', attempt: 'stale' }), 'refused');
    assert.equal(await count('receipt'), 2);
    assert.equal(await db.prepare("SELECT head FROM artifact WHERE id='a'").first('head'), 2);
  });
  await t.test(
    'failure preserves measurement and only the identical attempt can finish it',
    async () => {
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
      const pending = { ...candidate, request: 'new', base: 2, attempt: 'write-failed' };
      assert.deepEqual(await record({ ...candidate, attempt: 'aa' }), {
        result: 'duplicate',
        version: 2,
      });
      await assert.rejects(record(pending), /fault/);
      assert.equal(await count('usage'), before + 1);
      assert.equal(await count('outcome'), before);
      assert.equal(await count('receipt'), 2);
      assert.equal(await db.prepare("SELECT head FROM artifact WHERE id='a'").first('head'), 2);
      await db.prepare('DROP TRIGGER fault').run();
      await assert.rejects(record(pending, { ...usage, ok: false }), /attempt mismatch/);
      assert.deepEqual(await record(pending), { result: 'saved', version: 3 });
      assert.deepEqual(await record(pending), { result: 'duplicate', version: 3 });
      assert.equal(await count('usage'), before + 1);
      assert.equal(await count('outcome'), before + 1);
      assert.deepEqual(await lookup({ ...job, ...candidate }), {
        result: 'duplicate',
        version: 2,
      });
      assert.equal(
        await run(
          { ...candidate, base: 3, request: 'error', attempt: 'failed' },
          { ...usage, ok: false },
        ),
        'failed',
      );
    },
  );
  await t.test(
    'identity generation invalidates outstanding work and separates usage classes',
    async () => {
      const normal = await count('usage');
      await db.prepare("UPDATE identity SET epoch=epoch+1 WHERE id='user'").run();
      assert.deepEqual(await record({ ...candidate, attempt: 'aa' }), { result: 'refused' });
      assert.equal(
        await run({
          base: 3,
          productEpoch: 3,
          operations: 100,
          attempt: 'old-session',
          request: 'req2',
        }),
        'refused',
      );
      assert.equal(
        await run({
          base: 3,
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
        { class: 'normal', cpu: normal * usage.cpuUs },
      ]);
      assert.equal(await count('receipt'), 4);
    },
  );

  await t.test('different requests racing on one base cannot both advance it', async () => {
    const result = await Promise.all(
      ['left', 'right'].map((request) =>
        run({ request, attempt: request, base: 4, identityEpoch: 2, productEpoch: 3 }),
      ),
    );
    assert.deepEqual(result.sort(), ['refused', 'saved']);
    assert.equal(await db.prepare("SELECT head FROM artifact WHERE id='a'").first('head'), 5);
  });
  await t.test('replay before D1 registration prevents delayed activation', async () => {
    const auth = await grant();
    const { token } = await call('exchange', auth);
    const principal = await call('principal', { token });
    assert.ok(principal);
    assert.equal((await call('exchange', auth)).error, 'invalid_grant');
    await assert.rejects(
      db
        .prepare('INSERT INTO access_grant VALUES (?,?,?,1)')
        .bind(principal.delegation, principal.subject, principal.product)
        .run(),
      /UNIQUE/,
    );
    assert.equal(await run({ id: 'c', ...principal, attempt: 'late-bind' }), 'refused');
  });

  await t.test(
    'token to D1 proposal: revoke while running, reject stale result and saved token',
    async () => {
      const issue = async () => {
        const auth = await grant();
        const { token } = await call('exchange', auth);
        const principal = await call('principal', { token });
        assert.ok(principal);
        await db
          .prepare('INSERT INTO access_grant VALUES (?,?,?,1)')
          .bind(principal.delegation, principal.subject, principal.product)
          .run();
        return { token, principal, auth };
      };
      const old = await issue();
      const prepared = { id: 'c', ...old.principal };
      assert.equal(await call('revoke'), 1);
      assert.equal(await call('principal', { token: old.token }), null);
      assert.equal(await run({ ...prepared, attempt: 'late' }), 'refused');
      const replay = await issue();
      assert.equal((await call('exchange', replay.auth)).error, 'invalid_grant');
      assert.equal(await call('principal', { token: replay.token }), null);
      assert.equal(
        await db
          .prepare('SELECT active FROM access_grant WHERE id=?')
          .bind(replay.principal.delegation)
          .first('active'),
        0,
      );
      assert.equal(await run({ id: 'c', ...replay.principal, attempt: 'after-replay' }), 'refused');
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

  await t.test('a different issuer cannot dispatch a cached job', async () => {
    const work = {
      job: {
        ...job,
        identityEpoch: 2,
        productEpoch: 3,
        base: 5,
        request: 'forged',
        attempt: 'forged',
      },
      measurement: usage,
    };
    const before = await count('usage');
    await assert.rejects(call('revoke', {}, 200, 'user', 'other'), /wrong issuer/);
    for (const action of ['lookup', 'finish']) {
      await assert.rejects(call(action, work, 200, 'user', 'other'), /wrong issuer/);
    }
    assert.equal(await count('usage'), before);
  });
  const second = 'independent-user';
  await db.batch([
    db.prepare('INSERT INTO identity VALUES (?,1)').bind(second),
    db.prepare("INSERT INTO entitlement VALUES (?,'oep',1,1)").bind(second),
  ]);
  for (const cause of ['replay', 'revoke']) {
    await t.test(
      cause + ' survives D1 failure and blocks cached authority until recovery',
      async () => {
        const auth = await grant();
        const { token } = await call('exchange', auth);
        const principal = await call('principal', { token });
        assert.ok(principal);
        await db
          .prepare('INSERT INTO access_grant VALUES (?,?,?,1)')
          .bind(principal.delegation, principal.subject, principal.product)
          .run();
        await db.prepare("INSERT INTO artifact VALUES (?,'synthetic','oep',1)").bind(cause).run();
        const work = {
          job: { ...job, ...principal, id: cause, base: 1, attempt: cause, request: cause },
          measurement: usage,
        };
        const active = () =>
          db
            .prepare('SELECT active FROM access_grant WHERE id=?')
            .bind(principal.delegation)
            .first('active');
        assert.deepEqual(await call('lookup', work), { result: 'ready' });
        const other = (action, args) => call(action, args, 200, second);
        const { token: otherToken } = await other('exchange', await grant(second));
        const otherPrincipal = await other('principal', { token: otherToken });
        assert.equal(otherPrincipal.subject, second);
        const otherId = 'second-' + cause;
        await db.batch([
          db
            .prepare("INSERT INTO access_grant VALUES (?,?,'oep',1)")
            .bind(otherPrincipal.delegation, second),
          db.prepare("INSERT INTO artifact VALUES (?,?,'oep',1)").bind(otherId, second),
        ]);
        const independent = {
          job: { ...work.job, ...otherPrincipal, id: otherId, attempt: otherId },
          measurement: usage,
        };
        const before = await count('receipt');
        const measured = await count('usage');
        const pending = { error: 'revocation-pending' };
        await db
          .prepare(
            "CREATE TRIGGER offline BEFORE INSERT ON access_grant BEGIN SELECT RAISE(ABORT,'offline'); END",
          )
          .run();
        try {
          assert.deepEqual(
            await call(cause === 'replay' ? 'exchange' : 'revoke', auth, 503),
            pending,
          );
          if (cause === 'replay') {
            await mf.dispose();
            await start();
          }
          assert.equal(await active(), 1);
          assert.deepEqual(await call('principal', { token }, 503), pending);
          assert.deepEqual(await call('lookup', work, 503), pending);
          assert.deepEqual(await call('finish', work, 503), pending);
          assert.equal(await count('receipt'), before);
          assert.equal(await count('usage'), measured);
          assert.ok(await other('valid', { token: otherToken }));
          assert.deepEqual(await other('lookup', independent), { result: 'ready' });
          assert.deepEqual(await other('finish', independent), { result: 'saved', version: 2 });
          assert.deepEqual(await call('lookup', work, 503), pending);
        } finally {
          await db.prepare('DROP TRIGGER offline').run();
        }
        // The first request after repair is the late commit, not a token check.
        assert.deepEqual(await call('finish', work), { result: 'refused' });
        assert.equal(await count('usage'), measured + 2);
        assert.equal(await active(), 0);
        assert.equal(await call('valid', { token }), false);
        assert.equal(await count('receipt'), before + 1);
        assert.equal(
          await db.prepare('SELECT head FROM artifact WHERE id=?').bind(cause).first('head'),
          1,
        );
      },
    );
  }
});
