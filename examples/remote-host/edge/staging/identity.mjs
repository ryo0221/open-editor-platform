import { nameOf } from '../passkeys/name.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { ceremonies } from '../passkeys/ceremony.mjs';
import { generations } from '../token-policy.mjs';
import { check } from '../../failure.mjs';
import { consent, authorizeRequest } from './oauth.mjs';
import { random, digest, json, cookie } from './common.mjs';

const valid = (ok) => check(ok, 'unauthorized', 401);
const duration = 180000;
// The browser's private nonce identifies exactly one pending ceremony.
// Bound the challenge table per account, even if the browser disappears.
async function remember(storage, key, value) {
  await storage.transaction(async (tx) => {
    const entries = await tx.list({ prefix: 'flow:', limit: 33 });
    let active = 0;
    for (const [k, v] of entries) {
      if (v.until <= Date.now()) await tx.delete(k);
      else active++;
    }
    check(active < 32, 'too-many-attempts', 429);
    await tx.put('flow:' + key, { ...value, until: Date.now() + duration });
  });
}
async function take(storage, key, session) {
  const row = await storage.transaction(async (tx) => {
    const v = await tx.get('flow:' + key);
    if (!v || v.session !== session) return;
    await tx.delete('flow:' + key);
    return v;
  });
  valid(row && row.until > Date.now());
  return row;
}
export async function identity(store, subject, { action, body, session, assertion }) {
  const storage = store.ctx.storage;
  const env = store.env;
  if (action === 'consume') {
    const record = await take(storage, 'key:' + body.challenge, session);
    valid(!record.registration && (record.subject ?? '') === (body.subject ?? ''));
    return record;
  }
  if (action === 'redeem') {
    const { code, binding } = body;
    const login = await take(storage, 'web:' + digest(code), binding);
    const raw = subject + '.' + random();
    const row = await env.DB.prepare(
      `INSERT INTO web_session
 SELECT ?,?,i.id,i.epoch,e.epoch,unixepoch()*1000+300000 FROM identity i JOIN entitlement e ON i.id=e.subject
 WHERE i.id=? AND i.epoch=? AND e.epoch=? AND e.product='oep' AND e.enabled=1
 AND NOT EXISTS (SELECT 1 FROM identity_hold WHERE subject=i.id) RETURNING id`,
    )
      .bind(randomUUID(), digestHex(raw), subject, login.identityEpoch, login.productEpoch)
      .first();
    valid(row);
    return json({ ok: true }, 200, { 'Set-Cookie': cookie('oep-review', raw) });
  }
  if (action === 'consent') {
    const login = await take(storage, 'consent:' + body.id, session);
    return consent(store, subject, login, body);
  }
  let used;
  const account = ceremonies(env.DB, {
    rpID: new globalThis.URL(env.AUTH_ORIGIN).hostname,
    waitMs: 86400000,
    // Only a valid, user-verified signature may spend an account's budget.
    afterProof: async (_, id) =>
      storage.transaction(async (tx) => {
        const slot = Math.floor(Date.now() / 60000);
        for (const k of ['proof', 'credential:' + digest(id)]) {
          const row = await tx.get(k);
          const count = row?.slot === slot ? row.count + 1 : 1;
          check(count <= 16, 'too-many-attempts', 429);
          await tx.put(k, { slot, count });
        }
      }),
    pending: {
      set: (key, value) =>
        remember(storage, 'key:' + key, {
          ...value,
          purpose: used?.purpose ?? body.purpose,
          query: body.query,
          binding: body.binding,
        }),
      async get(key) {
        used = assertion ?? (await take(storage, 'key:' + key, session));
        return used;
      },
      delete: () => {}, // take already consumed it in one transaction
    },
  });
  if (action === 'begin') {
    const { purpose, query, binding } = body;
    valid(
      ['rename', 'register', 'login', 'add', 'revoke', 'oauth', 'web', 'disconnect'].includes(
        purpose,
      ),
    );
    if (purpose === 'oauth') authorizeRequest(env, query);
    if (purpose === 'web') valid(/^[\w-]{43}$/.test(binding));
    const method = ['rename', 'register', 'add', 'revoke'].includes(purpose) ? purpose : 'login';
    try {
      if (!body.subject && method !== 'register')
        return await account.discover(session, method, body.parameter);
      return await account.begin(body.subject, session, method, body.parameter);
    } catch (e) {
      if (e.message === 'invite-expired') check(false, 'invite-expired', 410);
      valid(false);
    }
  }
  valid(action === 'complete');
  let result;
  try {
    result = await account.complete(subject, session, body.challenge, body.response);
  } catch (e) {
    if (e.status === 429) throw e;
    if (e.message === 'invite-expired') check(false, 'invite-expired', 410);
    valid(false);
  }
  if (used.purpose === 'register' || used.purpose === 'add' || used.purpose === 'revoke')
    return { ...result, ok: true, subject, displayName: await displayName(env.DB, subject) };
  valid(result?.subject === subject);
  if (used.purpose === 'disconnect') {
    return store.transact(subject, async (provider) => {
      const api = store.provider().server.getOAuthApi(provider);
      let page;
      do {
        page = await api.listUserGrants(subject);
        for (const g of page.items) await api.revokeGrant(g.id, subject);
      } while (page.items.length);
      return { ok: true };
    });
  }
  const keys = (
    await env.DB.prepare('SELECT data FROM accounts WHERE subject=?').bind(subject).first()
  ).data;
  const profile = { subject, displayName: nameOf(JSON.parse(keys)) };
  if (used.purpose === 'login' || used.purpose === 'rename')
    return {
      ...profile,
      keys: JSON.parse(keys)
        .keys.filter((k) => !k.revoked)
        .map(({ id, created, lastUsed, backedUp }) => ({ id, created, lastUsed, backedUp })),
    };
  const epochs = await generations(env.DB, subject);
  valid(epochs && epochs.identityEpoch === result.epoch);
  if (used.purpose === 'web') {
    const code = subject + '.' + random();
    await remember(storage, 'web:' + digest(code), { ...epochs, session: used.binding });
    return { ...profile, redirect: env.WEB_ORIGIN + '/finish#' + code };
  }
  valid(used.purpose === 'oauth');
  const { c, scope } = authorizeRequest(env, used.query);
  const ids = (
    await env.DB.prepare(
      "SELECT id FROM artifact WHERE owner=? AND product='oep' ORDER BY id LIMIT 200",
    )
      .bind(subject)
      .all()
  ).results.map((a) => a.id);
  const id = random();
  await remember(storage, 'consent:' + id, { ...epochs, session, ids, query: used.query });
  return { ...profile, id, ids, client: c.id, redirectUri: c.redirect, scope };
}

function digestHex(value) {
  return createHash('sha256').update(value).digest('hex');
}

export async function displayName(db, subject) {
  const data = await db
    .prepare('SELECT data FROM accounts WHERE subject=?')
    .bind(subject)
    .first('data');
  valid(data);
  return nameOf(JSON.parse(data));
}
