// Offline protocol check. No deployment entry point, credentials, network or real user.
import { registerHooks } from 'node:module';
import { randomBytes, createHash } from 'node:crypto';
import { URL, URLSearchParams } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
const { Request } = globalThis;
const hook = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'cloudflare:workers')
      return { url: 'data:text/javascript,export class WorkerEntrypoint {}', shortCircuit: true };
    return next(specifier, context);
  },
});
const { OAuthAuthorizationServer, OAuthResourceServer } = await import(
  '@cloudflare/workers-oauth-provider'
);
hook.deregister();
const issuer = 'https://auth.oep.example';
const resource = 'https://mcp.oep.example/mcp';
const callback = 'https://client.example/callback';
const scopes = ['oep:read', 'oep:create', 'oep:prepare'];
function testKV() {
  const rows = new Map();
  return {
    async put(k, value) {
      rows.set(k, value);
    },
    async get(k, options) {
      const value = rows.get(k) ?? null;
      return (options?.type ?? options) === 'json' ? JSON.parse(value) : value;
    },
    async delete(k) {
      rows.delete(k);
    },
    async list({ prefix }) {
      return {
        keys: [...rows.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })),
        list_complete: true,
      };
    },
  };
}
test('O5c-2 offline discovery, consent fixture, PKCE, audience, replay and revocation', async () => {
  const server = new OAuthAuthorizationServer({
    issuer,
    clientIdMetadataDocumentEnabled: false,
    resources: [resource],
    scopesSupported: scopes,
    accessTokenTTL: 300,
  });
  const env = { OAUTH_KV: testKV() };
  const tasks = [];
  const ctx = { waitUntil: (task) => tasks.push(task) };
  const api = server.getOAuthApi(env);
  const mcp = new OAuthResourceServer({
    resourceMetadata: { resource, authorization_servers: [issuer] },
    requiredScopes: [scopes[0]],
    validateToken: () => (res, token) => server.validateToken(res, token, env),
    handler: {
      fetch() {
        throw Error('unexpected invocation');
      },
    },
  });
  const challenge = await mcp.fetch(new Request(resource, { method: 'POST' }), env, ctx);
  assert.equal(challenge.status, 401);
  const path = challenge.headers.get('WWW-Authenticate').match(/resource_metadata="([^"]+)"/)[1];
  const meta = await (await mcp.fetch(new Request(path), env, ctx)).json();
  assert.equal(meta.resource, resource);
  assert.deepEqual(meta.authorization_servers, [issuer]);
  const discovery = await (
    await server.fetch(new Request(issuer + '/.well-known/oauth-authorization-server'), env, ctx)
  ).json();
  assert.equal(discovery.issuer, issuer);
  assert.ok(discovery.code_challenge_methods_supported.includes('S256'));
  assert.equal(discovery.registration_endpoint, undefined);
  const { clientId } = await api.createClient({
    redirectUris: [callback],
    clientName: 'test-client',
    tokenEndpointAuthMethod: 'none',
  });
  const verifier = randomBytes(32).toString('base64url');
  const params = {
    client_id: clientId,
    redirect_uri: callback,
    resource,
    response_type: 'code',
    scope: 'oep:read',
    state: 'state-1',
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  };
  const parse = (options) =>
    api.parseAuthRequest(
      new Request(
        discovery.authorization_endpoint + '?' + new URLSearchParams({ ...params, ...options }),
      ),
    );
  await assert.rejects(parse({ redirect_uri: callback + '/other' }));
  await assert.rejects(parse({ code_challenge_method: 'plain' }));
  const authorize = async () => {
    const request = await parse({});
    // Represents an authenticated owner granting read access, never a login implementation.
    const { redirectTo } = await api.completeAuthorization({
      request,
      userId: 'test-owner',
      metadata: {},
      scope: ['oep:read'],
      props: { revision: 1 },
    });
    const url = new URL(redirectTo);
    assert.equal(url.searchParams.get('state'), params.state);
    return url.searchParams.get('code');
  };
  const exchange = async (code, key) =>
    server.fetch(
      new Request(discovery.token_endpoint, {
        method: 'POST',
        body: new URLSearchParams({
          client_id: clientId,
          redirect_uri: callback,
          resource,
          grant_type: 'authorization_code',
          code,
          code_verifier: key,
        }),
      }),
      env,
      ctx,
    );
  assert.equal(
    (await exchange(await authorize(), randomBytes(32).toString('base64url'))).status,
    400,
  );
  const code = await authorize();
  const result = await exchange(code, verifier);
  assert.equal(result.status, 200);
  const { access_token: token } = await result.json();
  await Promise.all(tasks);
  const auth = await server.validateToken(resource, token, env);
  assert.deepEqual(auth.scope, ['oep:read']);
  assert.equal(auth.props.revision, 1);
  await assert.rejects(server.validateToken('https://other.example/mcp', token, env));
  assert.equal((await exchange(code, verifier)).status, 400);
  await Promise.all(tasks);
  assert.equal(await server.validateToken(resource, token, env), null);
  const next = await (await exchange(await authorize(), verifier)).json();
  const nextAuth = await server.validateToken(resource, next.access_token, env);
  assert.equal(nextAuth.userId, 'test-owner');
  const { items } = await api.listUserGrants('test-owner');
  assert.equal(items.length, 1);
  await api.revokeGrant(items[0].id, 'test-owner');
  assert.equal(await server.validateToken(resource, next.access_token, env), null);
});
