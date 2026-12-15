import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { URL } from 'node:url';
import { promisify } from 'node:util';
import { checkStatic, publishStatic } from './editor-assets.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { render, checkConfig, deployed, pages } from './bindings.mjs';

import { limits } from './jobs/testing.mjs';
const roles = ['auth', 'web', 'mcp'];
const input = {
  account: randomBytes(16).toString('hex'),
  database_id: randomUUID(),
  database: 'trial-db',
  bodies: 'trial-bodies',
  container: 'trial-job',
  limits: limits(),
  prefix: 'trial-',
  subdomain: 'sandbox',
  clients: [{ id: 'demo', redirect: 'https://client.example/callback' }],
};
for (const role of roles) {
  input[role] = 'trial-' + role;
}
test('static root refuses a stray asset alongside a valid edit directory', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'static-root-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const prefix = await publishStatic(dir, { 'canvas.js': 'a', 'canvas.css': 'b' });
  await writeFile(join(dir, 'old.js'), 'old');
  await assert.rejects(checkStatic(dir), /Unexpected static asset/);
  await rm(join(dir, 'old.js'));
  assert.equal(await checkStatic(dir), prefix);
});

test('bindings pre rejects another auth generation even with matching deployment configs', async (t) => {
  // Run the real CLI in a private tree. Never change a build another test could be using.
  const dir = await mkdtemp(join(tmpdir(), 'preflight-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const repo = join(dir, 'repo');
  const staging = join(repo, 'examples/remote-host/edge/staging');
  for (const name of [
    'bindings.mjs',
    'editor-assets.mjs',
    'templates',
    'jobs/limits.mjs',
    'jobs/profiles.json',
    '../../templates.mjs',
    '../../failure.mjs',
  ])
    await cp(new URL(name, import.meta.url), join(staging, name), { recursive: true });
  const policy = join(dir, 'config', 'policy.json');
  await mkdir(join(dir, 'config'));
  await writeFile(policy, JSON.stringify(input));
  const run = (mode) =>
    promisify(execFile)(process.execPath, [join(staging, 'bindings.mjs'), mode, policy], {
      env: {},
    });
  const out = join(repo, 'work/oep-workers');
  const prefix = await publishStatic(join(out, 'static'), { 'canvas.js': 'a', 'canvas.css': 'b' });
  const auth = (path) =>
    writeFile(join(out, 'auth.js'), JSON.stringify([path + 'canvas.js', path + 'canvas.css']));
  await run('render');
  await auth(prefix);
  await run('pre');
  await auth('/edit/' + '0'.repeat(64) + '/');
  await assert.rejects(run('pre'), { code: 1, stderr: /binding verification failed/ });
  await auth(prefix);
  await run('pre');
});

test('preflight closes each template, including alternate environments and cross-script bindings', async () => {
  for (const role of roles) {
    const config = await render(input, role);
    assert.equal(config.workers_dev, true);
    assert.equal(config.preview_urls, false);
    assert.deepEqual(config.routes, []);
    for (const name of roles)
      assert.equal(
        config.vars[name.toUpperCase() + '_ORIGIN'],
        'https://' + input[name] + '.sandbox.workers.dev',
      );
    for (const change of [
      { workers_dev: false },
      { assets: { ...config.assets, directory: '../' } },
      { assets: { ...config.assets, binding: 'OTHER' } },
      { observability: undefined },
      {
        observability: {
          ...config.observability,
          logs: { ...config.observability?.logs, invocation_logs: true },
        },
      },
      { observability: { ...config.observability, traces: { enabled: true } } },
      { triggers: { crons: [] } },
      { containers: [] },
      { containers: [{ ...config.containers?.[0], max_instances: 2 }] },
      { containers: [{ ...config.containers?.[0], name: 'outside' }] },
      { preview_urls: true },
      { routes: [{ pattern: 'other.example', custom_domain: true }] },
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
    { container: 'other-job' },
    { limits: {} },
    { web_host: 'web.other.test' },
    { zone: 'workers.dev' },
    { subdomain: 'trial.workers.dev' },
    { subdomain: 'host.example' },
    { subdomain: '' },
    { web: input.auth },
    { database: 'other-db' },
    { bodies: 'other-bodies' },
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
  const jobs = ['Job', 'Slots'].map((c) => ({ script: input.auth, id: randomUUID(), class: c }));
  const data = {
    '/containers/applications': [
      {
        name: input.container,
        scheduling_policy: 'durable_object',
        durable_objects: { namespace_id: jobs[0].id },
      },
    ],
    '/workers/subdomain': { subdomain: 'sandbox' },
    ['/d1/database/' + input.database_id]: { uuid: input.database_id, name: input.database },
    '/workers/durable_objects/namespaces': [space, ...jobs],
  };
  const key = (role) => '/workers/scripts/' + input[role] + '/settings';
  for (const role of roles) {
    const { vars, observability } = await render(input, role);
    const bindings = Object.entries(vars).map(([name, text]) => ({
      type: 'plain_text',
      name,
      text,
    }));
    bindings.push({ name: 'AUTH', type: 'durable_object_namespace', namespace_id: space.id });
    if (role === 'auth')
      bindings.push(
        { name: 'BODIES', type: 'r2_bucket', bucket_name: input.bodies },
        { name: 'DB', type: 'd1', id: input.database_id },
        ...jobs.map((n) => ({
          name: n.class === 'Job' ? 'JOBS' : 'SLOTS',
          type: 'durable_object_namespace',
          namespace_id: n.id,
        })),
        ...['STORE_KEY', 'COOKIE_KEY', 'OAUTH_KEY'].map((name) => ({ type: 'secret_text', name })),
      );
    data['/workers/scripts/' + input[role] + '/schedules'] = {
      schedules: role === 'auth' ? [{ cron: '* * * * *' }] : [],
    };
    data['/workers/scripts/' + input[role] + '/subdomain'] = {
      enabled: true,
      previews_enabled: false,
    };
    data['/workers/domains?service=' + input[role]] = [];
    data[key(role)] = { bindings, observability };
  }
  const verify = () => deployed(input, async (path) => data[path]);
  await verify();
  const auth = data[key('auth')];
  const { observability } = auth;
  for (const change of [
    undefined,
    { ...observability, traces: { enabled: true } },
    ...[
      { enabled: false },
      { invocation_logs: true },
      { persist: false },
      { head_sampling_rate: 0 },
    ].map((override) => ({
      ...observability,
      logs: { ...observability.logs, ...override },
    })),
  ]) {
    auth.observability = change;
    await assert.rejects(verify());
  }
  auth.observability = observability;
  const schedule = data['/workers/scripts/' + input.auth + '/schedules'];
  schedule.schedules = [];
  await assert.rejects(verify());
  schedule.schedules = [{ cron: '* * * * *' }];
  const apps = data['/containers/applications'];
  const app = apps[0];
  for (const bad of [
    { name: 'other' },
    { scheduling_policy: 'default' },
    { durable_objects: { namespace_id: jobs[1].id } },
  ]) {
    apps[0] = { ...app, ...bad };
    await assert.rejects(verify());
    apps[0] = app;
  }
  apps.push({ ...app, name: 'extra' });
  await assert.rejects(verify());
  apps.pop();
  for (const role of roles) {
    const { bindings } = data[key(role)];
    const current = bindings.find((b) => b.name === 'AUTH');
    for (const bad of [
      { type: 'service' },
      { environment: 'other' },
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
  const address = data['/workers/scripts/' + input.auth + '/subdomain'];
  address.enabled = false;
  await assert.rejects(verify());
  address.enabled = true;
  address.previews_enabled = true;
  await assert.rejects(verify());
  address.previews_enabled = false;
  const domains = data['/workers/domains?service=' + input.web];
  domains.push({ hostname: 'other.example' });
  await assert.rejects(verify());
  domains.pop();
  data['/workers/subdomain'].subdomain = 'other';
  await assert.rejects(verify());
  data['/workers/subdomain'].subdomain = 'sandbox';
  space.script = 'other';
  await assert.rejects(verify());
  space.script = input.auth;
  data['/d1/database/' + input.database_id].name = 'other';
  await assert.rejects(verify());
});
test('namespace lookup follows pagination and fails on an inconsistent continuation', async () => {
  const read = async (path) => ({
    success: true,
    result: [path],
    result_info: { page: path.endsWith('=2') ? 2 : 1, total_pages: 2 },
  });
  assert.deepEqual(await pages(read, '/namespaces'), ['/namespaces', '/namespaces?page=2']);
  await assert.rejects(pages(() => read('/namespaces'), '/namespaces'));
});
