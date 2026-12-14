import { executePending } from './jobs/async.mjs';
import { collect } from './bodies.mjs';
export { Slots, Job } from './jobs/objects.mjs';
import { poll } from './jobs/maintenance.mjs';
import { toSlots } from './jobs/transport.mjs';
import { admit } from './rate.mjs';
import { createHmac } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { ProductStore } from '../product-store.mjs';
import { unavailable, makeServer } from '../oauth-storage.mjs';
import { reviewWeb } from '../review-handler.mjs';
import { check } from '../../failure.mjs';
import { readJson } from '../../protocol.mjs';
import { token, verify, parameters, authorizeRequest } from './oauth.mjs';
import { identity, displayName } from './identity.mjs';
import { dispatch } from './product.mjs';
import {
  sameSite,
  route,
  worker,
  asset,
  cookie,
  cookieOf,
  scopes,
  random,
  json,
  Response,
  failure,
} from './common.mjs';
import { files } from 'oep:assets';

function requireKeys(env) {
  check(
    [env.OAUTH_KEY, env.COOKIE_KEY, env.STORE_KEY].every((k) => /^[0-9a-f]{64}$/.test(k)) &&
      new Set([env.OAUTH_KEY, env.COOKIE_KEY, env.STORE_KEY]).size === 3,
    'configuration',
    503,
  );
}
export class Authorization extends ProductStore {
  async alarm() {
    await executePending(this.ctx.storage, async (user, action, args) => {
      check(this.ctx.id.equals(this.env.AUTH.idFromName(user.owner)), 'unauthorized', 401);
      return dispatch(this, user.owner, true)(user, action, args);
    });
  }
  provider() {
    const issuer = this.env.AUTH_ORIGIN;
    const resource = this.env.MCP_ORIGIN + '/mcp';
    return { issuer, resource, server: makeServer(issuer, resource) };
  }
  async fetch(request) {
    try {
      requireKeys(this.env);
      const { subject, action, data } = await request.json();
      check(this.ctx.id.equals(this.env.AUTH.idFromName(subject)), 'unauthorized', 401);
      if (action === 'limit') {
        const slot = Math.floor(Date.now() / 60000);
        const ok = await this.ctx.storage.transaction(async (tx) => {
          const row = await tx.get('rate');
          const count = row?.slot === slot ? row.count + 1 : 1;
          await tx.put('rate', { slot, count });
          return count <= data.max;
        });
        return json({ ok }, ok ? 200 : 429);
      }
      if (action === 'token' || action === 'identity') {
        const value =
          action === 'token'
            ? await token(this, subject, data)
            : await identity(this, subject, data);
        check(value !== unavailable, 'unavailable', 503);
        return value instanceof Response ? value : json(value);
      }
      if (action === 'agent') {
        const user = await verify(this, subject, data.bearer);
        check(user !== unavailable, 'unavailable', 503);
        check(user, 'unauthorized', 401);
        if (!data.action) {
          // Private Worker-to-Worker material. No grant or key is sent to the view.
          const uiBinding = createHmac('sha256', this.env.OAUTH_KEY)
            .update(
              JSON.stringify([
                'ui-session',
                subject,
                user.id,
                user.identityEpoch,
                user.productEpoch,
              ]),
            )
            .digest('base64url');
          return json({ ...user, uiBinding, displayName: await displayName(this.env.DB, subject) });
        }
        check(
          ['catalog', 'read', 'list', 'history', 'status'].includes(data.action) ||
            (data.action === 'prepare' && user.prepare) ||
            (data.action === 'create' && user.create),
          'forbidden',
          403,
        );
        return json(await dispatch(this, subject)(user, data.action, data.args, request.signal));
      }
      check(action === 'review', 'not-found', 404);
      const sign = (...values) =>
        createHmac('sha256', this.env.COOKIE_KEY)
          .update(JSON.stringify(values))
          .digest('base64url');
      const handle = reviewWeb({
        origin: this.env.WEB_ORIGIN,
        db: this.env.DB,
        load: (file) => files[file],
        sign,
        dispatch: dispatch(this, subject),
      }).handle;
      return handle(
        new globalThis.Request(data.url, {
          method: data.method,
          headers: data.headers,
          body: data.body,
          signal: request.signal,
        }),
      );
    } catch (e) {
      return failure(e);
    }
  }
}
async function limit(env, label, max) {
  const name = createHmac('sha256', env.COOKIE_KEY)
    .update('rate:' + label)
    .digest('hex');
  return (await route(env, name, 'limit', { max })).ok;
}
const handler = worker('AUTH', async (request, env, url) => {
  requireKeys(env);
  const path = url.pathname;
  const issuer = env.AUTH_ORIGIN;
  if (request.method === 'GET') {
    if (path === '/.well-known/oauth-authorization-server')
      return json({
        issuer,
        authorization_endpoint: issuer + '/authorize',
        token_endpoint: issuer + '/oauth/token',
        response_types_supported: ['code'],
        grant_types_supported: ['authorization_code', 'refresh_token'],
        token_endpoint_auth_methods_supported: ['none'],
        code_challenge_methods_supported: ['S256'],
        scopes_supported: scopes,
      });
    if (path === '/auth.js' || path === '/review.css')
      return asset(files[path.slice(1)], path.endsWith('js') ? 'text/javascript' : 'text/css');
    check(['/', '/authorize', '/signin'].includes(path), 'not-found', 404);
    if (path === '/authorize') authorizeRequest(env, url.search);
    const nonce = random();
    return asset(files['auth.html'].replace('CSRF_VALUE', csrf(env, nonce)), 'text/html', {
      'Set-Cookie': cookie('oep-auth', nonce),
    });
  }
  check(request.method === 'POST' && !request.headers.has('authorization'), 'unauthorized', 401);
  await admit(request.headers.get('cf-connecting-ip') ?? 'local', (key, max) =>
    limit(env, key, max),
  );
  if (path === '/oauth/token') {
    check(
      /^application\/x-www-form-urlencoded(;|$)/i.test(request.headers.get('content-type') ?? ''),
      'invalid_request',
    );
    const fields = parameters(await limited(request));
    const key = fields.grant_type === 'refresh_token' ? fields.refresh_token : fields.code;
    check(key && key.split('.').length === 2, 'invalid_grant');
    return route(env, key.split('.')[0], 'token', fields);
  }
  sameSite(request, issuer);
  const nonce = cookieOf(request, 'oep-auth');
  check(nonce && request.headers.get('x-oep-csrf') === csrf(env, nonce), 'expired-page', 403);
  if (path === '/touch')
    return json({ ok: true }, 200, { 'Set-Cookie': cookie('oep-auth', nonce) });
  check(['/begin', '/complete', '/consent'].includes(path), 'not-found', 404);
  const body = await readJson(request.body ?? [], request.headers.get('content-type'));
  const input = { action: path.slice(1), body, session: nonce };
  // Isolate pending assertions by browser even on the ID-first fallback.
  const page = createHmac('sha256', env.COOKIE_KEY)
    .update('page:' + nonce)
    .digest('hex');
  if (path === '/begin' && body.purpose !== 'register') return route(env, page, 'identity', input);
  if (path === '/complete' && body.response?.response?.signature) {
    const taken = await route(env, page, 'identity', { ...input, action: 'consume' });
    if (!taken.ok) return taken;
    const assertion = await taken.json();
    const subject =
      assertion.subject ??
      (await env.DB.prepare('SELECT subject FROM credential_owner WHERE id=?')
        .bind(body.response.id)
        .first('subject'));
    check(subject, 'unauthorized', 401);
    return route(env, subject, 'identity', { ...input, assertion });
  }
  return route(env, body.subject, 'identity', input);
});
export default {
  ...handler,
  async scheduled(_, env) {
    await poll(env.DB, (body) => toSlots(env.SLOTS, body));
    await collect(env.DB, env.BODIES);
  },
};
function csrf(env, nonce) {
  return createHmac('sha256', env.COOKIE_KEY)
    .update('auth:' + nonce)
    .digest('base64url');
}
async function limited(request) {
  const chunks = [];
  let size = 0;
  for await (const c of request.body ?? []) {
    size += c.length;
    check(size <= 16384, 'invalid_request', 413);
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString();
}
