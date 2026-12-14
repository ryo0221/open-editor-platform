import { test } from 'node:test';
import assert from 'node:assert/strict';
import { admit } from './rate.mjs';
import { randomBytes } from 'node:crypto';
import { credential, verify, consent } from './oauth.mjs';
import { URLSearchParams } from 'node:url';

test('refused traffic from one origin cannot drain the global login allowance', async () => {
  const counts = new Map();
  const consume = (key, max) => {
    const used = (counts.get(key) ?? 0) + 1;
    counts.set(key, used);
    return used <= max;
  };
  for (let i = 0; i < 100; i++) await admit('first', consume);
  for (let i = 0; i < 600; i++) await assert.rejects(admit('first', consume), /too-many-attempts/);
  assert.equal(counts.get('global'), 100);
  for (let i = 0; i < 500; i++) await admit('other' + i, consume);
  await assert.rejects(admit('last', consume), /too-many-attempts/);
});

const redirect = 'https://client.example/return';
const env = {
  AUTH_ORIGIN: 'https://auth.example',
  MCP_ORIGIN: 'https://mcp.example',
  OAUTH_KEY: randomBytes(32).toString('hex'),
  CLIENTS: JSON.stringify([{ id: 'registered', redirect }]),
};
test('the encrypted envelope binds purpose, issuer, resource, subject and validated client', async () => {
  const data = { value: 'opaque', client: 'registered', clientId: 'internal', redirect };
  const bearer = credential(env, 'owner', 'access', data);
  const body = bearer.split('.')[1];
  assert.deepEqual(credential(env, 'owner', 'access', body, true), data);
  for (const [config, subject, type] of [
    [env, 'owner', 'code'],
    [env, 'owner', 'refresh'],
    [env, 'another', 'access'],
    [{ ...env, AUTH_ORIGIN: redirect }, 'owner', 'access'],
    [{ ...env, MCP_ORIGIN: redirect }, 'owner', 'access'],
  ])
    assert.equal(credential(config, subject, type, body, true), null);
  const store = {
    env,
    provider: () => ({
      server: { validateToken: async () => ({ clientId: 'other', scope: ['oep:read'] }) },
    }),
    transact: (_, callback) =>
      callback({
        current: () => {
          throw Error('unexpected verification');
        },
      }),
  };
  assert.equal(await verify(store, 'owner', bearer), null);
});
test('consent refuses unlisted artifacts and stale generations before grant creation', async () => {
  const query = new URLSearchParams({
    client_id: 'registered',
    redirect_uri: redirect,
    response_type: 'code',
    state: 'state',
    code_challenge: 'A'.repeat(43),
    code_challenge_method: 'S256',
    resource: env.MCP_ORIGIN + '/mcp',
    scope: 'oep:read',
  }).toString();
  const login = { ids: ['one'], identityEpoch: 2, productEpoch: 2, query };
  const store = {
    provider: () => ({}),
    env,
    transact: () => {
      throw Error('unexpected grant');
    },
  };
  await assert.rejects(
    consent(store, 'owner', login, { allow: true, artifacts: ['other'] }),
    /access_denied/,
  );
  for (const epochs of [
    { identityEpoch: 1, productEpoch: 2 },
    { identityEpoch: 2, productEpoch: 1 },
  ]) {
    const DB = { prepare: () => ({ bind: () => ({ first: () => epochs }) }) };
    await assert.rejects(
      consent(
        { ...store, env: { ...env, DB }, transact: (_, callback) => callback({}) },
        'owner',
        login,
        { allow: true, artifacts: ['one'] },
      ),
      /access_denied/,
    );
  }
});
