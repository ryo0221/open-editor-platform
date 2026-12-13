import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { render, checkConfig, deployed } from './bindings.mjs';

const roles = ['auth', 'web', 'mcp'];
const input = {
  account: randomBytes(16).toString('hex'),
  database_id: randomUUID(),
  database: 'trial-db',
  prefix: 'trial-',
  clients: [{ id: 'demo', redirect: 'https://client.example/callback' }],
};
for (const role of roles) {
  input[role] = 'trial-' + role;
  input[role + '_host'] = role + '.example';
}
test('preflight closes each template, including alternate environments and cross-script bindings', async () => {
  for (const role of roles) {
    const config = await render(input, role);
    for (const change of [
      { services: [{ binding: 'OTHER' }] },
      { env: {} },
      { kv_namespaces: [] },
      { r2_buckets: [] },
      { containers: [] },
      { name: 'trial-wrong' },
      { vars: { ...config.vars, EXTRA: 'x' } },
    ]) {
      assert.throws(() => checkConfig(input, role, { ...config, ...change }));
    }
    config.durable_objects.bindings[0].script_name = 'trial-alien';
    assert.throws(() => checkConfig(input, role, config));
  }
  for (const extra of [
    { prefix: '' },
    { web_host: input.auth_host },
    { database: 'other-db' },
    { web: 'other-web' },
    { auth: 'trial-web' },
    { clients: [{ id: 'app', redirect: 'http://invalid.example/' }] },
  ])
    await assert.rejects(render({ ...input, ...extra }, 'auth'));
  const config = await render(input, 'auth');
  config.d1_databases[0].database_id = randomUUID();
  assert.throws(() => checkConfig(input, 'auth', config));
});
test('read-back resolves actual namespace and database, rejects missing, extra and substituted bindings', async () => {
  const space = { id: randomUUID(), class: 'Authorization', script: input.auth };
  const data = {
    ['/d1/database/' + input.database_id]: { uuid: input.database_id, name: input.database },
    '/workers/durable_objects/namespaces': [space],
  };
  const key = (role) => '/workers/scripts/' + input[role] + '/settings';
  for (const role of roles) {
    const { vars } = await render(input, role);
    const bindings = Object.entries(vars).map(([name, text]) => ({
      type: 'plain_text',
      name,
      text,
    }));
    bindings.push({ name: 'AUTH', type: 'durable_object_namespace', namespace_id: space.id });
    if (role === 'auth')
      bindings.push(
        { name: 'DB', type: 'd1', id: input.database_id },
        ...['STORE_KEY', 'COOKIE_KEY', 'OAUTH_KEY'].map((name) => ({ type: 'secret_text', name })),
      );
    data[key(role)] = { bindings };
  }
  const verify = () => deployed(input, async (path) => data[path]);
  await verify();
  for (const role of roles) {
    const { bindings } = data[key(role)];
    const current = bindings.find((b) => b.name === 'AUTH');
    for (const bad of [
      { type: 'service' },
      { script_name: 'trial-unknown' },
      { namespace_id: randomUUID() },
      { class_name: 'Other' },
    ]) {
      const index = bindings.indexOf(current);
      bindings[index] = { ...current, ...bad };
      await assert.rejects(verify());
      bindings[index] = current;
    }
    bindings.push({ type: 'service', name: 'extra' });
    await assert.rejects(verify());
    bindings.pop();
    const b = bindings.pop();
    await assert.rejects(verify());
    bindings.push(b);
  }
  space.script = 'other';
  await assert.rejects(verify());
  space.script = input.auth;
  data['/d1/database/' + input.database_id].name = 'other';
  await assert.rejects(verify());
});
