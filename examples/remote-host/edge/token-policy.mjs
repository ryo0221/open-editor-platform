// Internal OAuth adapter. The caller owns the per-subject issuer transaction.
// Never parse the provider's opaque tokens or its private grant records.
export async function generations(db, subject) {
  return db
    .prepare(
      `SELECT i.epoch AS identityEpoch, e.epoch AS productEpoch
       FROM identity i JOIN entitlement e ON e.subject=i.id AND e.product='oep'
      WHERE i.id=? AND e.enabled=1 AND NOT EXISTS
        (SELECT 1 FROM identity_hold WHERE subject=i.id)`,
    )
    .bind(subject)
    .first();
}

export async function currentGrant(db, subject, auth) {
  if (!auth || auth.userId !== subject) return false;
  const live = await generations(db, subject);
  return (
    !!live &&
    auth.props.identityEpoch === live.identityEpoch &&
    auth.props.productEpoch === live.productEpoch
  );
}

// Reclaim a bounded page per rotation, including grants that expired while
// this issuer was idle. Never evict a marker for a live delegation.
const prefix = 'oep:spent:';
const sweepCursor = 'oep:sweep';
async function sweep(tx, live) {
  const cursor = await tx.get(sweepCursor);
  const page = await tx.list({ prefix, ...(cursor ? { startAfter: cursor } : {}), limit: 16 });
  let last;
  for (const [key, entry] of page) {
    if (!live.has(entry.delegation)) await tx.delete(key);
    last = key;
  }
  if (page.size === 16) await tx.put(sweepCursor, last);
  else if (cursor) await tx.delete(sweepCursor);
}

async function spentKey(token) {
  const bytes = new globalThis.TextEncoder().encode(token);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return (
    prefix + Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
  );
}

const denied = { status: 400, error: 'invalid_grant' };

// 1.4.2 accepts the previous refresh token for retries. Public clients here
// consent to single use. Remember *all* successful rotations for this grant.
export async function exchangeToken(
  { server, issuer, resource, subject, tx, env, ctx, api, before },
  fields,
) {
  const refresh = fields.grant_type === 'refresh_token';
  const clientId = fields.client_id;
  if (typeof clientId !== 'string' || !clientId) return denied;
  if (refresh && (typeof fields.refresh_token !== 'string' || !fields.refresh_token)) return denied;
  const key = refresh && (await spentKey(fields.refresh_token));
  const used = key && (await tx.get(key));
  if (used) {
    if (used.clientId === clientId && before.has(used.delegation))
      await api.revokeGrant(used.grantId, subject);
    return denied;
  }
  let verified;
  const response = await server.fetch(
    new globalThis.Request(issuer + '/oauth/token', {
      method: 'POST',
      body: new globalThis.URLSearchParams({ ...fields, resource }),
    }),
    {
      ...env,
      verifiedGrant: (grant) => {
        verified = grant;
      },
    },
    ctx,
  );
  const { access_token: token, refresh_token: next, error } = await response.json();
  if (!response.ok) return { status: response.status, error };
  if (
    !token ||
    !verified ||
    verified.clientId !== clientId ||
    verified.userId !== subject ||
    !before.has(verified.delegation) ||
    (refresh && (!next || next === fields.refresh_token))
  )
    throw Error('unbound token exchange');
  if (key) {
    await sweep(tx, before);
    await tx.put(key, { clientId, grantId: verified.grantId, delegation: verified.delegation });
  }
  return { status: response.status, token, ...(next ? { refresh: next } : {}) };
}
