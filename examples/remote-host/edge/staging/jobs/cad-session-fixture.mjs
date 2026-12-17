// Local test driver only. Synthetic OAuth consent and a Chromium virtual
// authenticator. All owner calls pass through the regular Edge review handler.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { openStore, signer } from '../../../store.mjs';
import { check } from '../../../failure.mjs';
import { harness } from '../../harness.mjs';
import { installCadStorage, cadPublication } from './cad-storage-fixture.mjs';
import { stageRequests } from '../../stage.mjs';
import { reviewWeb } from '../../review-web.mjs';
import { ceremonies } from '../../passkeys/ceremony.mjs';
import { virtualBrowser } from '../../passkeys/virtual.mjs';
import { cadObservations, installObservations } from './cad-observations.mjs';

const subject = 'synthetic';
const { Request } = globalThis;
export async function cadSessionFixture(t, origin) {
  const { db, call, bucket } = await harness(t, { withBodies: true });
  await installCadStorage(db);
  await installObservations(db);
  const browser = await virtualBrowser(t);
  await browser.attach();
  const account = ceremonies(db, { waitMs: 86400000 });
  const invite = await account.invite(subject);
  const registration = await account.begin(subject, 'registration', 'register', invite);
  await account.complete(
    subject,
    'registration',
    registration.options.challenge,
    await browser.sign(registration),
  );
  await db.prepare("INSERT INTO entitlement VALUES (?,'oep',1,1)").bind(subject).run();

  const secret = randomBytes(32);
  const sign = signer(secret);
  const records = cadObservations({ db, account, sign });
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const grant = await call('issue', {
    loginEpoch: 1,
    challenge,
    scope: ['oep:read', 'oep:create', 'oep:prepare'],
  });
  const { token } = await call('exchange', { ...grant, verifier });
  assert.ok(token);
  async function delegate(active) {
    await db
      .prepare(
        "INSERT INTO access_grant VALUES (?,?,'oep',?) ON CONFLICT(id) DO UPDATE SET active=excluded.active",
      )
      .bind(grant.delegation, subject, Number(active))
      .run();
  }
  await delegate(true);

  // Retain the authenticated context of successful views inside the driver.
  const views = new Map();
  function host(inputs, createHost, { jobs, slots, beforePublish }) {
    async function dispatch(user, action, args, signal) {
      const publication = cadPublication({ owner: user.owner, jobs, slots, db, bucket, sign });
      const request = stageRequests({
        async call(op, plan, status, owner) {
          if (op === 'publish') {
            await publication.authorize(plan);
            await beforePublish?.(plan);
            check(!signal?.aborted, 'cancelled', 409);
          }
          return call(op, plan, status, owner);
        },
        origin,
        inputs,
        openStore,
        secret,
        createHost: (stage) =>
          createHost({ ...stage, isolated: publication.isolated, loadBody: publication.loadBody }),
      });
      return request(user, action, args, signal);
    }
    const web = reviewWeb({
      db,
      account,
      origin,
      sign,
      async dispatch(user, action, args, signal) {
        const result = await dispatch(user, action, args, signal);
        if (action === 'view' && result.proof) {
          const { head, proof } = result;
          views.set(proof, { user, view: { head, proof } });
        }
        return result;
      },
    });
    async function login() {
      const login = await web.beginLogin(subject);
      const cookie = (await login.finish(await browser.sign(login.request))).split(';')[0];
      const response = await web.handle(new Request(origin + '/review', { headers: { cookie } }));
      assert.equal(response.status, 200);
      const csrf = (await response.text()).match(/name="oep-csrf" content="([^"]+)"/)[1];
      return { cookie, csrf };
    }
    async function post({ cookie, csrf, signal }, action, body) {
      const response = await web.handle(
        new Request(origin + '/human/' + action, {
          method: 'POST',
          signal,
          headers: { origin, cookie, 'x-oep-csrf': csrf, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
      );
      const result = await response.json();
      check(response.ok, result.error, response.status);
      return result;
    }
    return { login, post, dispatch };
  }
  function begin(action, { proof, requestId }, measurement) {
    const { user, view } = views.get(proof);
    return records.begin(user, view, action, requestId, measurement);
  }
  async function confirm(action, decision, measurement) {
    const login = await begin(action, decision, measurement);
    await login.finish(await browser.sign(login.request));
  }
  return {
    db,
    bucket,
    host,
    delegate,
    begin,
    confirm,
    records,
    account,
    sign,
    token,
    browser,
    verify: (args) => call('reader', args, 200, subject),
  };
}
