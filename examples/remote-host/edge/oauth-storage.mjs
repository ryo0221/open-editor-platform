// Local adapter for the OSS provider's storage API. No Workers KV binding.
// All operations for a grant must use the same object, including validation.
import { DurableObject } from 'cloudflare:workers';
import { OAuthAuthorizationServer } from '@cloudflare/workers-oauth-provider';

function providerStorage(tx) {
  const now = Math.floor(Date.now() / 1000);
  return {
    async put(key, body, { expiration, expirationTtl } = {}) {
      const until = expiration ?? (expirationTtl === undefined ? null : now + expirationTtl);
      await tx.put(key, { body, until });
    },
    async get(key, options) {
      const row = await tx.get(key);
      if (!row || (row.until !== null && row.until <= now)) return null;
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
export class Authorization extends DurableObject {
  async transact(fn) {
    return this.ctx.blockConcurrencyWhile(() =>
      this.ctx.storage.transaction(async (tx) => {
        const pending = [];
        const result = await fn(
          { OAUTH_KV: providerStorage(tx) },
          { waitUntil: (job) => pending.push(job) },
        );
        for (const task of pending) await task;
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
