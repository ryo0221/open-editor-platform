import assert from 'node:assert/strict';
import test from 'node:test';
import { identity } from '../staging/identity.mjs';
import { digest } from '../staging/common.mjs';
import { virtualBrowser } from './virtual.mjs';
import { randomBytes, createHash } from 'node:crypto';
import { harness } from '../harness.mjs';
import { setup } from '../schema.mjs';
import { ceremonies, install, origin } from './ceremony.mjs';

test('local passkey lifecycle and authority at save', async (t) => {
  const { db, call } = await harness(t);
  await setup(db);
  await install(db);
  const subject = 'synthetic';
  let now = Date.now();
  const separate = Symbol('separate identity proof');
  const approval = Symbol('approval');
  const waitMs = 24 * 60 * 60_000;
  const settings = {
    now: () => now,
    waitMs,
    verifySeparateProof: (user, proof) => user === subject && proof === separate,
    approve: (user, id, proof) => user === subject && proof === approval,
  };
  const account = ceremonies(db, settings);
  const session = randomBytes(20).toString('hex');
  const start = (action, input) => account.begin(subject, session, action, input);
  const { page, cdp, attach, activate, sign } = await virtualBrowser(t);
  const complete = async (request, response) =>
    account.complete(
      subject,
      session,
      request.options.challenge,
      response ?? (await sign(request)),
    );
  const login = async () => complete(await start('login'));
  const prepare = async (loginEpoch) => {
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const code = await call('issue', { challenge, loginEpoch });
    return code ? { ...code, verifier } : null;
  };
  const issue = async (loginEpoch) => {
    const code = await prepare(loginEpoch);
    if (!code) return null;
    const { token } = await call('exchange', code);
    const principal = await call('principal', { token });
    assert.equal(principal.identityEpoch, loginEpoch);
    await db
      .prepare('INSERT INTO access_grant VALUES (?,?,?,1)')
      .bind(principal.delegation, subject, 'oep')
      .run();
    return { token, principal };
  };
  const save = async (principal, name) =>
    call('finish', {
      job: {
        ...principal,
        id: 'page',
        base: 1,
        request: name,
        attempt: name,
        digest: 'draft',
        operations: 1,
      },
      measurement: { cpuUs: 10, wallMs: 1, peakKiB: 40, ok: true },
    });
  await t.test(
    'a stale login cannot overwrite a concurrent key addition at the same epoch',
    async (t) => {
      const user = 'same-epoch';
      const a = await attach('usb');
      t.after(() => cdp.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId: a }));
      const finish = async (request) =>
        account.complete(user, session, request.options.challenge, await sign(request));
      const invite = await account.invite(user);
      const first = await finish(await account.begin(user, session, 'register', invite));
      const add = await finish(await account.begin(user, session, 'add'));

      const snapshot = () =>
        db
          .prepare(
            'SELECT revision,epoch,data FROM accounts JOIN identity ON subject=id WHERE subject=?',
          )
          .bind(user)
          .first();
      const before = await snapshot();
      let added, committed;
      // Both devices verify against the same revision. Finish registration
      // while the other device still holds the pre-registration login snapshot.
      const device = ceremonies(db, {
        ...settings,
        beforeSave: async (action) => {
          assert.equal(action, 'login');
          added = await finish(add);
          committed = await snapshot();
        },
      });
      const otherSession = randomBytes(20).toString('hex');
      const login = await device.begin(user, otherSession, 'login');
      const assertion = await sign(login);
      await activate(a, false);
      const b = await attach('usb');
      t.after(() => cdp.send('WebAuthn.removeVirtualAuthenticator', { authenticatorId: b }));
      await assert.rejects(
        device.complete(user, otherSession, login.options.challenge, assertion),
        /not authorized/,
      );
      assert.ok(committed, 'the competing addition must have committed');
      assert.equal(committed.epoch, before.epoch);
      assert.equal(committed.revision, before.revision + 1);

      // Even without the SQL condition, RETURNING can reject *after* a bad write.
      const after = await snapshot();
      const ids = JSON.parse(after.data)
        .keys.map((key) => key.id)
        .sort();
      const owners = await db
        .prepare('SELECT id FROM credential_owner WHERE subject=?')
        .bind(user)
        .all();
      assert.deepEqual(ids, owners.results.map((row) => row.id).sort());
      assert.deepEqual(ids, [first.id, added.id].sort());
      assert.deepEqual(after, committed);
      const retry = await account.begin(user, session, 'login');
      assert.deepEqual(await finish(retry), { subject: user, epoch: before.epoch });
    },
  );
  const old = await attach();
  const invitation = await account.invite(subject);
  await assert.rejects(start('register', 'invalid'), /not authorized/);
  const first = await complete(await start('register', invitation));
  await assert.rejects(start('register', invitation), /not authorized/);
  assert.equal(await db.prepare('SELECT count(*) AS n FROM entitlement').first('n'), 0);
  await db.batch([
    db.prepare("INSERT INTO entitlement VALUES (?,'oep',1,1)").bind(subject),
    db.prepare("INSERT INTO artifact VALUES ('page',?,'oep',1)").bind(subject),
  ]);
  await t.test(
    'discoverable assertions bind the credential owner and handle before spending proof limits',
    async () => {
      let charged = 0;
      const device = ceremonies(db, {
        ...settings,
        afterProof: async (owner, id) => {
          assert.equal(owner, subject);
          assert.equal(id, first.id);
          charged++;
        },
      });
      const tryLogin = async (who, alter) => {
        const req = await device.discover(session, 'login');
        assert.deepEqual(req.options.allowCredentials, []);
        const response = await sign(req);
        alter?.(response);
        return device.complete(who, session, req.options.challenge, response);
      };
      await assert.rejects(tryLogin('other'));
      await assert.rejects(
        tryLogin(subject, (r) => {
          r.response.userHandle = 'wrong';
        }),
      );
      await assert.rejects(
        tryLogin(subject, (r) => {
          r.response.signature = 'AA';
        }),
      );
      assert.equal(charged, 0);
      assert.equal((await tryLogin(subject)).subject, subject);
      assert.equal(charged, 1);
    },
  );
  await t.test(
    'the browser assertion must match the requested subject even before verification',
    async () => {
      for (const who of [subject, undefined]) {
        const tx = {
          get: () => ({ subject: who, session, until: Date.now() + 60000 }),
          delete: () => {},
        };
        const store = { ctx: { storage: { transaction: (fn) => fn(tx) } } };
        await assert.rejects(
          identity(store, subject, {
            action: 'consume',
            session,
            body: { challenge: 'test', subject: 'different' },
          }),
          { status: 401 },
        );
      }
    },
  );
  await t.test('the credential index must still match even with a valid signature', async () => {
    const device = ceremonies(
      {
        prepare(sql) {
          if (sql.includes('FROM credential_owner'))
            return { bind: () => ({ first: async () => 'different' }) };
          return db.prepare(sql);
        },
        batch: db.batch.bind(db),
      },
      settings,
    );
    const req = await device.discover(session, 'login');
    await assert.rejects(
      device.complete(subject, session, req.options.challenge, await sign(req)),
      /not authorized/,
    );
  });
  await t.test(
    'valid UV proofs independently exhaust the person and credential budgets',
    async () => {
      const pending = new Map();
      const device = ceremonies(db, { waitMs, pending });
      const prove = async (fullKey, corrupt = false) => {
        const req = await device.discover(session, 'login');
        const response = await sign(req);
        if (corrupt) response.response.signature = 'AA';
        const challenge = req.options.challenge;
        const writes = [];
        const storage = {
          transaction: (fn) =>
            fn({
              get: (key) => ({
                slot: Math.floor(Date.now() / 60000),
                count: key === fullKey ? 16 : 15,
              }),
              put: (key, row) => writes.push([key, row.count]),
            }),
        };
        const result = identity(
          { ctx: { storage }, env: { DB: db, AUTH_ORIGIN: origin } },
          subject,
          {
            action: 'complete',
            session,
            body: { response, challenge },
            assertion: { ...pending.get(challenge), purpose: 'login' },
          },
        );
        if (corrupt) {
          await assert.rejects(result, { status: 401 });
          assert.deepEqual(writes, []);
        } else if (fullKey) await assert.rejects(result, { status: 429 });
        else {
          assert.equal((await result).subject, subject);
          assert.deepEqual(writes, [
            ['proof', 16],
            ['credential:' + digest(first.id), 16],
          ]);
        }
      };
      await prove('proof', true);
      await prove('proof');
      await prove('credential:' + digest(first.id));
      await prove();
    },
  );
  await t.test('bound and single use assertions', async () => {
    const auth = await start('login');
    const response = await sign(auth);
    await assert.rejects(
      account.complete(subject, 'wrong', auth.options.challenge, response),
      /not authorized/,
    );
    await assert.rejects(
      account.complete('other', session, auth.options.challenge, response),
      /not authorized/,
    );
    const duplicate = await Promise.allSettled([
      complete(auth, response),
      complete(auth, response),
    ]);
    assert.equal(duplicate.filter((r) => r.status === 'fulfilled').length, 1);
    const otherOrigin = await start('login');
    await page.goto('https://sub.auth.oep.test/');
    const signedElsewhere = await sign(otherOrigin);
    await page.goto(origin);
    await assert.rejects(complete(otherOrigin, signedElsewhere), /origin/i);
    const wrong = await start('login');
    const tampered = await sign(wrong);
    tampered.response.userHandle = 'other';
    await assert.rejects(complete(wrong, tampered), /not authorized/);
    const expired = await start('login');
    const late = await sign(expired);
    now += 5 * 60_000;
    await assert.rejects(complete(expired, late), /not authorized/);
  });
  await t.test(
    'credential ownership is unique and failed registration commits nothing',
    async () => {
      await account.invite('other');
      await assert.rejects(
        db
          .prepare(
            "UPDATE accounts SET action='register',revision=revision+1,data=? WHERE subject='other'",
          )
          .bind(JSON.stringify({ keys: [{ id: first.id }] }))
          .run(),
        /UNIQUE/,
      );
      assert.equal(
        await db.prepare("SELECT revision FROM accounts WHERE subject='other'").first('revision'),
        0,
      );
      assert.equal(
        await db
          .prepare('SELECT subject FROM credential_owner WHERE id=?')
          .bind(first.id)
          .first('subject'),
        subject,
      );
    },
  );
  const initial = await issue((await login()).epoch);
  await assert.rejects(start('revoke', first.id), /not authorized/);
  const add = await complete(await start('add'));
  await activate(old, false);
  const second = await attach('usb');
  const key = await complete(add);
  assert.notEqual(key.id, first.id);
  await t.test('two competing revocations cannot remove the last key', async () => {
    const keepSecond = await start('revoke', first.id);
    const a = await sign(keepSecond);
    await activate(second, false);
    await activate(old, true);
    const keepFirst = await start('revoke', key.id);
    const b = await sign(keepFirst);
    const results = await Promise.allSettled([complete(keepSecond, a), complete(keepFirst, b)]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    const keepOld = results[1].status === 'fulfilled';
    await activate(old, keepOld);
    await activate(second, !keepOld);
    const next = await start('login');
    assert.deepEqual(
      next.options.allowCredentials.map((k) => k.id),
      [keepOld ? first.id : key.id],
    );
    await complete(next);
    assert.equal(await call('valid', { token: initial.token }), false);
    assert.equal(await issue(1), null);
    assert.deepEqual(await save(initial.principal, 'old'), { result: 'refused' });
  });
  const current = await issue((await login()).epoch);
  const codeBeforeFreeze = await prepare(current.principal.identityEpoch);
  const stale = await complete(await start('add'));
  await activate(old, false);
  await activate(second, false);
  await attach('usb');
  const delayed = await sign(stale);
  await t.test(
    'recovery requires separate proof, wait, approval and fresh registration',
    async () => {
      await assert.rejects(account.freeze(subject, first.recovery, null), /not authorized/);
      const id = await account.freeze(subject, first.recovery, separate);
      await assert.rejects(account.freeze(subject, first.recovery, separate), /not authorized/);
      await assert.rejects(complete(stale, delayed), /not authorized/);
      await assert.rejects(start('login'), /not authorized/);
      assert.equal(await call('valid', { token: current.token }), false);
      assert.equal(await issue(current.principal.identityEpoch), null);
      const refused = await call('exchange', codeBeforeFreeze);
      assert.equal(refused.status, 400);
      assert.equal(refused.error, 'invalid_grant');
      assert.equal(refused.token, undefined);
      assert.equal(await issue(current.principal.identityEpoch + 1), null);
      assert.deepEqual(
        await save(
          { ...current.principal, identityEpoch: current.principal.identityEpoch + 1 },
          'held',
        ),
        { result: 'refused' },
      );
      assert.deepEqual(await save(current.principal, 'frozen'), { result: 'refused' });
      await assert.rejects(account.replacement(subject, id, approval), /not authorized/);
      now += waitMs;
      await assert.rejects(account.replacement(subject, id, null), /not authorized/);
      const expired = await account.replacement(subject, id, approval);
      now += 5 * 60_000;
      await assert.rejects(start('recover', expired), /not authorized/);
      const ticket = await account.replacement(subject, id, approval);
      await assert.rejects(start('login'), /not authorized/);
      const replaced = await complete(await start('recover', ticket));
      assert.notEqual(replaced.recovery, first.recovery);
      await assert.rejects(start('recover', ticket), /not authorized/);
      await assert.rejects(account.freeze(subject, first.recovery, separate), /not authorized/);
      assert.equal(await call('valid', { token: current.token }), false);
      assert.deepEqual(await save(current.principal, 'recovered'), { result: 'refused' });
      const next = await start('login');
      assert.deepEqual(
        next.options.allowCredentials.map((k) => k.id),
        [replaced.id],
      );
      const authorized = await issue((await complete(next)).epoch);
      assert.deepEqual(await save(authorized.principal, 'new'), { result: 'saved', version: 2 });
      const cancelId = await account.freeze(subject, replaced.recovery, separate);
      await account.cancel(subject, cancelId, separate);
      now += waitMs;
      await assert.rejects(account.replacement(subject, cancelId, approval), /not authorized/);
      await login();
      assert.equal(await call('valid', { token: authorized.token }), false);
    },
  );
});
