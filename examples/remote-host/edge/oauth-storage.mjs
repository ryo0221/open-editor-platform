// Local adapter for the OSS provider's storage API. No Workers KV binding.
// All operations for a grant must use the same object, including validation.
import { DurableObject } from 'cloudflare:workers';
import { currentGrant, exchangeToken } from './token-policy.mjs';
import { OAuthError, OAuthAuthorizationServer } from '@cloudflare/workers-oauth-provider';

function providerStorage(tx, afterRead) {
  const now = Math.floor(Date.now() / 1000);
  return {
    async put(key, body, { expiration, expirationTtl } = {}) {
      const until = expiration ?? (expirationTtl === undefined ? null : now + expirationTtl);
      await tx.put(key, { body, until });
    },
    async get(key, options) {
      const row = await tx.get(key);
      if (!row || (row.until !== null && row.until <= now)) return null;
      await afterRead?.(key);
      if ((options?.type ?? options) === 'json') return JSON.parse(row.body);
      return row.body;
    },
    delete: (key) => tx.delete(key),
    async list({ prefix = '', cursor, limit = 1000 } = {}) {
      const rows = await tx.list({
        prefix,
        ...(cursor ? { startAfter: cursor } : {}),
        limit: limit + 1,
      });
      const page = [...rows].slice(0, limit);
      const keys = page
        .filter(([, v]) => v.until === null || v.until > now)
        .map(([name]) => ({ name }));
      return {
        keys,
        list_complete: rows.size <= limit,
        cursor: rows.size > limit ? page.at(-1)[0] : undefined,
      };
    },
  };
}
// Each local issuer holds one subject. Use public grant metadata rather than
// inferring revocation from token endpoint status or encrypted provider data.
async function delegations(api, subject) {
  const ids = new Set();
  let cursor;
  do {
    const page = await api.listUserGrants(subject, { cursor });
    for (const { metadata } of page.items) {
      if (!metadata?.delegation) throw Error('unbound grant');
      ids.add(metadata.delegation);
    }
    cursor = page.cursor;
  } while (cursor);
  return ids;
}
// One durable hand-off per issuer. Nothing can enqueue another batch until
// the previous one has been acknowledged. Never store tokens or codes here.
const pendingKey = 'oep:pending-revocations';
export const unavailable = Symbol('revocation-pending');
export class Authorization extends DurableObject {
  async #flush() {
    const pending = await this.ctx.storage.get(pendingKey);
    if (!pending) return true;
    const { subject, removed } = pending;
    try {
      await this.env.DB.batch(
        removed.map((id) =>
          this.env.DB.prepare(
            "INSERT INTO access_grant VALUES (?,?,'oep',0) ON CONFLICT(id) DO UPDATE SET active=0",
          ).bind(id, subject),
        ),
      );
    } catch {
      return false;
    }
    // Retrying after an interrupted acknowledgement can only disable grants.
    await this.ctx.storage.delete(pendingKey);
    return true;
  }
  async guarded(subject, operation) {
    // A different subject must never be a way around an outstanding revocation.
    if (!subject || !this.ctx.id.equals(this.env.AUTH.idFromName(subject)))
      throw Error('wrong issuer');

    return this.ctx.blockConcurrencyWhile(async () => {
      if (!(await this.#flush())) return unavailable;
      const result = await operation();
      return (await this.#flush()) ? result : unavailable;
    });
  }

  async transact(subject, fn, afterRead) {
    return this.guarded(subject, () =>
      this.ctx.storage.transaction(async (tx) => {
        const api = server.getOAuthApi({ OAUTH_KV: providerStorage(tx) });
        const before = await delegations(api, subject);
        const pending = [];
        const env = {
          OAUTH_KV: providerStorage(tx, afterRead),
          current: (auth) => currentGrant(this.env.DB, subject, auth),
        };
        const ctx = { waitUntil: (job) => pending.push(job) };
        const result = await fn(env, (fields) =>
          exchangeToken({ server, issuer, resource, subject, tx, env, ctx, api, before }, fields),
        );
        for (const task of pending) await task;
        const after = await delegations(api, subject);
        // Commit the issuer-side revocation and its pending D1 work together.
        // A D1 failure must not resurrect a token by rolling this back.
        const removed = [...before].filter((id) => !after.has(id));
        if (removed.length) await tx.put(pendingKey, { subject, removed });
        return result;
      }),
    );
  }
}
export const issuer = 'https://auth.example';
export const resource = 'https://mcp.example/mcp';
export const server = new OAuthAuthorizationServer({
  issuer,
  resources: [resource],
  clientIdMetadataDocumentEnabled: false,
  scopesSupported: ['oep:read', 'oep:prepare', 'oep:create'],
  accessTokenTTL: 300,
  refreshTokenTTL: 0,
  async tokenExchangeCallback({ env, grantType, grantId, clientId, userId, props }) {
    if (
      !(await env.current({ userId, props })) ||
      (grantType === 'refresh_token' && props.offline !== true)
    )
      throw new OAuthError('invalid_grant', { description: 'Authorization no longer valid' });
    env.verifiedGrant({ grantId, clientId, userId, delegation: props.delegation });
    if (grantType === 'authorization_code' && props.offline === true)
      return { refreshTokenTTL: 3600 };
  },
});
