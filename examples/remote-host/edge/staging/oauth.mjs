import { Buffer } from 'node:buffer';
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { check } from '../../failure.mjs';
import { reader } from '../reader.mjs';
import { generations } from '../token-policy.mjs';
import { scopes, URL, URLSearchParams, Request, json } from './common.mjs';

// External client IDs are fixed by the operator. Per-subject internal client IDs
// come from the provider. Never split or interpret a provider credential.
export function credential(env, subject, type, body, decode = false) {
  const key = Buffer.from(env.OAUTH_KEY, 'hex');
  const label = Buffer.from(JSON.stringify([env.AUTH_ORIGIN, env.MCP_ORIGIN, subject, type]));
  if (decode) {
    try {
      const bytes = Buffer.from(body, 'base64url');
      check(bytes.toString('base64url') === body, 'invalid_grant');
      const reader = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
      reader.setAAD(label);
      reader.setAuthTag(bytes.subarray(12, 28));
      return JSON.parse(
        Buffer.concat([reader.update(bytes.subarray(28)), reader.final()]).toString(),
      );
    } catch {
      return null;
    }
  }
  const iv = randomBytes(12);
  const writer = createCipheriv('aes-256-gcm', key, iv);
  writer.setAAD(label);
  const encrypted = Buffer.concat([
    writer.update(Buffer.from(JSON.stringify(body))),
    writer.final(),
  ]);
  return subject + '.' + Buffer.concat([iv, writer.getAuthTag(), encrypted]).toString('base64url');
}
export function parameters(search) {
  const pairs = new URLSearchParams(search);
  check(new Set(pairs.keys()).size === pairs.size, 'invalid_request');
  return Object.fromEntries(pairs);
}
function client(env, id) {
  const item = JSON.parse(env.CLIENTS).find((c) => c.id === id);
  check(
    item && item.redirect.startsWith('https://') && !new URL(item.redirect).hash,
    'invalid_client',
  );
  return item;
}
export function authorizeRequest(env, query) {
  const q = parameters(query);
  const c = client(env, q.client_id);
  const scope = (q.scope ?? '').split(' ');
  check(
    q.redirect_uri === c.redirect &&
      q.response_type === 'code' &&
      q.resource === env.MCP_ORIGIN + '/mcp' &&
      q.state &&
      q.state.length <= 512 &&
      q.code_challenge_method === 'S256' &&
      /^[\w-]{43}$/.test(q.code_challenge) &&
      scope.includes('oep:read') &&
      scope.every((s) => scopes.includes(s)) &&
      new Set(scope).size === scope.length,
    'invalid_request',
  );
  return { c, q, scope };
}
export async function consent(store, subject, login, body) {
  const env = store.env;
  const { c, q, scope } = authorizeRequest(env, login.query);
  const { server, issuer, resource } = store.provider();
  const ids = body.artifacts;
  check(
    Array.isArray(ids) && ids.every((id) => login.ids.includes(id)) && body.allow === true,
    'access_denied',
    403,
  );
  return store.transact(subject, async (storage, exchange, tx) => {
    const epochs = await generations(env.DB, subject);
    check(
      epochs?.identityEpoch === login.identityEpoch && epochs.productEpoch === login.productEpoch,
      'access_denied',
      403,
    );
    const api = server.getOAuthApi(storage);
    const key = 'oep:client:' + JSON.stringify(c);
    let clientId = await tx.get(key);
    if (!clientId) {
      ({ clientId } = await api.createClient({
        redirectUris: [c.redirect],
        clientName: c.id,
        tokenEndpointAuthMethod: 'none',
      }));
      await tx.put(key, clientId);
    }
    const request = await api.parseAuthRequest(
      new Request(
        issuer +
          '/authorize?' +
          new URLSearchParams({
            client_id: clientId,
            redirect_uri: c.redirect,
            response_type: 'code',
            scope: q.scope,
            resource,
            state: q.state,
            code_challenge_method: 'S256',
            code_challenge: q.code_challenge,
          }),
      ),
    );
    const delegation = randomUUID();
    const { redirectTo } = await api.completeAuthorization({
      request,
      revokeExistingGrants: false,
      userId: subject,
      scope,
      metadata: { delegation },
      props: { ...epochs, delegation, artifacts: ids, offline: body.offline === true },
    });
    const dest = new URL(redirectTo);
    const code = dest.searchParams.get('code');
    check(code && dest.searchParams.get('state') === q.state, 'invalid_request');
    await env.DB.prepare("INSERT INTO access_grant VALUES (?,?,'oep',1)")
      .bind(delegation, subject)
      .run();
    dest.searchParams.set(
      'code',
      credential(env, subject, 'code', {
        client: c.id,
        clientId,
        redirect: c.redirect,
        value: code,
      }),
    );
    return { redirect: dest.href };
  });
}
export async function token(store, subject, fields) {
  const env = store.env;
  const { resource, server } = store.provider();
  // Scope narrowing is not supported by this fixed client configuration.
  // Never silently issue a broader token than the refresh request.
  check(!Object.hasOwn(fields, 'scope'), 'invalid_scope');
  const refresh = fields.grant_type === 'refresh_token';
  const type = refresh ? 'refresh' : 'code';
  const external = refresh ? fields.refresh_token : fields.code;
  const c = client(env, fields.client_id);
  check(
    fields.resource === resource &&
      (refresh ||
        (fields.grant_type === 'authorization_code' &&
          fields.redirect_uri === c.redirect &&
          /^[\w.~-]{43,128}$/.test(fields.code_verifier))),
    'invalid_request',
  );
  const data = credential(env, subject, type, external.slice(subject.length + 1), true);
  check(data && data.client === c.id && data.redirect === c.redirect, 'invalid_grant');
  return store.transact(subject, async (storage, exchange) => {
    const result = await exchange({
      grant_type: fields.grant_type,
      client_id: data.clientId,
      ...(refresh
        ? { refresh_token: data.value }
        : { code: data.value, redirect_uri: c.redirect, code_verifier: fields.code_verifier }),
    });
    if (!result.token) return json({ error: 'invalid_grant' }, 400);
    const verified = await server.validateToken(resource, result.token, storage);
    if (
      !verified ||
      !(await storage.current(verified)) ||
      !(await reader(env.DB, subject, verified))
    )
      return json({ error: 'invalid_grant' }, 400);
    const wrap = (kind, value) => credential(env, subject, kind, { ...data, value });
    return json({
      token_type: 'Bearer',
      expires_in: Math.max(0, verified.expiresAt - Math.ceil(Date.now() / 1000)),
      scope: verified.scope.join(' '),
      access_token: wrap('access', result.token),
      ...(result.refresh ? { refresh_token: wrap('refresh', result.refresh) } : {}),
    });
  });
}
export async function verify(store, subject, bearer) {
  const data = credential(store.env, subject, 'access', bearer.slice(subject.length + 1), true);
  if (!data || client(store.env, data.client).redirect !== data.redirect) return null;
  const { server, resource } = store.provider();
  return store.transact(subject, async (storage) => {
    const auth = await server.validateToken(resource, data.value, storage);
    if (
      !auth ||
      !auth.scope.includes('oep:read') ||
      auth.clientId !== data.clientId ||
      !(await storage.current(auth))
    )
      return null;
    return reader(store.env.DB, subject, auth);
  });
}
