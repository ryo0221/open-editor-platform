// Local adapter for the OSS provider's storage API. No Workers KV binding.
// All operations for a grant must use the same object, including validation.
import { DurableObject } from 'cloudflare:workers';
import { OAuthAuthorizationServer } from '@cloudflare/workers-oauth-provider';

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
// The local issuer is single-subject. Use public grant metadata rather than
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
export class Authorization extends DurableObject {
  async transact(subject, fn, afterRead) {
    return this.ctx.blockConcurrencyWhile(() =>
      this.ctx.storage.transaction(async (tx) => {
        const api = server.getOAuthApi({ OAUTH_KV: providerStorage(tx) });
        const before = await delegations(api, subject);
        const pending = [];
        const result = await fn(
          { OAUTH_KV: providerStorage(tx, afterRead) },
          { waitUntil: (job) => pending.push(job) },
        );
        for (const task of pending) await task;
        const after = await delegations(api, subject);
        // Idempotent and deny-only. Even if the DO transaction retries, a
        // delegation that has been invalidated must never become active again.
        const removed = [...before].filter((id) => !after.has(id));
        if (removed.length)
          await this.env.DB.batch(
            removed.map((id) =>
              this.env.DB.prepare(
                "INSERT INTO access_grant VALUES (?,?,'oep',0) ON CONFLICT(id) DO UPDATE SET active=0",
              ).bind(id, subject),
            ),
          );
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
  scopesSupported: ['oep:read', 'oep:prepare'],
  accessTokenTTL: 300,
});
