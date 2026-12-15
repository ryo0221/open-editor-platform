import { checkPublication } from './editor-assets.mjs';
import { configured } from './jobs/limits.mjs';
// Closed S2 manifest. Adding a binding requires an explicit policy change.
import { readFile, writeFile, realpath } from 'node:fs/promises';
import { join, relative, isAbsolute, dirname } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import process from 'node:process';
const root = dirname(fileURLToPath(import.meta.url));
const repo = join(root, '../../../..');
const diagnostics = {
  enabled: true,
  logs: { enabled: true, invocation_logs: false, head_sampling_rate: 1, persist: true },
  traces: { enabled: false },
};
const roles = ['auth', 'mcp', 'web'];
const secrets = ['STORE_KEY', 'OAUTH_KEY', 'COOKIE_KEY'];
const read = async (path) => JSON.parse(await readFile(path, 'utf8'));
const requireOk = (ok) => {
  if (!ok) throw Error('Binding policy failed');
};
const exact = (data, keys) =>
  requireOk(isDeepStrictEqual(Object.keys(data).sort(), [...keys].sort()));
const host = (input, role) => input[role] + '.' + input.subdomain + '.workers.dev';
function validate(input) {
  exact(input, [
    'prefix',
    'subdomain',
    'account',
    'database',
    'database_id',
    'bodies',
    'clients',
    'container',
    'limits',
    ...roles,
  ]);
  requireOk(
    /^[a-z][a-z0-9-]+-$/.test(input.prefix) &&
      /^[a-f0-9]{32}$/.test(input.account) &&
      /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(input.database_id),
  );
  requireOk(configured(input.limits));
  const names = [
    input.container,
    input.database,
    input.bodies,
    ...roles.map((role) => input[role]),
  ];
  requireOk(
    new Set(names).size === 6 &&
      names.every(
        (n) =>
          n.startsWith(input.prefix) && /^[a-z0-9-]+$/.test(n) && n.length > input.prefix.length,
      ),
  );
  const dnsLabel = (value) =>
    typeof value === 'string' && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(value);
  requireOk(dnsLabel(input.subdomain) && roles.every((role) => dnsLabel(input[role])));
  const hosts = roles.map((role) => host(input, role));
  requireOk(
    Array.isArray(input.clients) &&
      input.clients.length &&
      new Set(input.clients.map((c) => c.id)).size === input.clients.length,
  );
  for (const c of input.clients) {
    exact(c, ['id', 'redirect']);
    const url = new URL(c.redirect);
    requireOk(
      /^[\w-]{1,80}$/.test(c.id) &&
        url.protocol === 'https:' &&
        !url.hash &&
        !url.username &&
        !url.password &&
        !url.search &&
        !hosts.includes(url.hostname) &&
        url.href === c.redirect,
    );
  }
}
export async function render(input, role) {
  validate(input);
  requireOk(roles.includes(role));
  const template = await read(join(root, 'templates', role + '.json'));
  const values = {
    ...input,
    clients: JSON.stringify(input.clients),
    limits: JSON.stringify(input.limits),
    bundle: join(repo, 'work/oep-workers'),
    migrations: join(root, 'migrations'),
  };
  const cfg = JSON.parse(JSON.stringify(template), (_, v) =>
    typeof v === 'string'
      ? v.replace(/<(\w+)>/g, (_, k) => {
          requireOk(Object.hasOwn(values, k));
          return values[k];
        })
      : v,
  );

  checkConfig(input, role, cfg);
  return cfg;
}
export function checkConfig(input, role, cfg) {
  validate(input);
  const auth = role === 'auth';
  const keys = [
    'name',
    'account_id',
    'main',
    'compatibility_date',
    'compatibility_flags',
    'workers_dev',
    'preview_urls',
    'routes',
    'vars',
    'durable_objects',
  ];
  if (role === 'web') {
    keys.push('assets');
    requireOk(
      isDeepStrictEqual(cfg.assets, {
        directory: join(repo, 'work/oep-workers/static'),
        html_handling: 'none',
        not_found_handling: 'none',
      }),
    );
  }
  exact(
    cfg,
    auth
      ? [
          ...keys,
          'migrations',
          'd1_databases',
          'r2_buckets',
          'containers',
          'triggers',
          'observability',
        ]
      : keys,
  );
  requireOk(
    roles.includes(role) &&
      cfg.name === input[role] &&
      cfg.account_id === input.account &&
      cfg.workers_dev === true &&
      cfg.preview_urls === false,
  );
  requireOk(isDeepStrictEqual(cfg.routes, []));
  const vars = Object.fromEntries(
    roles.map((r) => [r.toUpperCase() + '_ORIGIN', 'https://' + host(input, r)]),
  );
  if (auth) {
    requireOk(
      isDeepStrictEqual(cfg.r2_buckets, [{ binding: 'BODIES', bucket_name: input.bodies }]),
    );
    requireOk(isDeepStrictEqual(cfg.observability, diagnostics));
    requireOk(isDeepStrictEqual(cfg.triggers, { crons: ['* * * * *'] }));
    vars.CLIENTS = JSON.stringify(input.clients);
    vars.JOB_LIMITS = JSON.stringify(input.limits);
  }
  requireOk(isDeepStrictEqual(cfg.vars, vars));
  requireOk(
    isDeepStrictEqual(cfg.durable_objects, {
      bindings: [
        { name: 'AUTH', class_name: 'Authorization', ...(auth ? {} : { script_name: input.auth }) },
        ...(auth
          ? [
              { name: 'SLOTS', class_name: 'Slots' },
              { name: 'JOBS', class_name: 'Job' },
            ]
          : []),
      ],
    }),
  );
  if (auth) {
    requireOk(
      isDeepStrictEqual(cfg.d1_databases, [
        {
          binding: 'DB',
          database_name: input.database,
          database_id: input.database_id,
          migrations_dir: join(root, 'migrations'),
        },
      ]),
    );
    requireOk(
      isDeepStrictEqual(cfg.migrations, [
        { tag: 'v1', new_sqlite_classes: ['Authorization'] },
        { tag: 'v2', new_sqlite_classes: ['Slots', 'Job'] },
      ]),
    );
    requireOk(
      isDeepStrictEqual(cfg.containers, [
        {
          name: input.container,
          class_name: 'Job',
          scheduling_policy: 'durable_object',
          images: { job: { dockerfile: join(repo, 'work/oep-workers/job/Dockerfile') } },
        },
      ]),
    );
  }
}
export async function deployed(input, get) {
  validate(input);
  const db = await get('/d1/database/' + input.database_id);
  requireOk(db.uuid === input.database_id && db.name === input.database);
  requireOk((await get('/workers/subdomain')).subdomain === input.subdomain);
  const spaces = await get('/workers/durable_objects/namespaces');
  // Resolve applications through their DO namespaces, not their display names alone.
  const owned = new Set(
    spaces.filter((n) => roles.some((r) => n.script === input[r])).map((n) => n.id),
  );
  const apps = (await get('/containers/applications')).filter(
    (a) => a.name === input.container || owned.has(a.durable_objects?.namespace_id),
  );
  const jobSpaces = spaces.filter((n) => n.script === input.auth && n.class === 'Job');
  requireOk(
    apps.length === 1 &&
      apps[0].name === input.container &&
      apps[0].scheduling_policy === 'durable_object' &&
      jobSpaces.length === 1 &&
      apps[0].durable_objects?.namespace_id === jobSpaces[0].id,
  );
  const classes = { AUTH: 'Authorization', SLOTS: 'Slots', JOBS: 'Job' };
  for (const role of roles) {
    const { schedules } = await get('/workers/scripts/' + input[role] + '/schedules');
    requireOk(
      Array.isArray(schedules) &&
        isDeepStrictEqual(
          schedules.map((s) => s.cron),
          role === 'auth' ? ['* * * * *'] : [],
        ),
    );
    const address = await get('/workers/scripts/' + input[role] + '/subdomain');
    requireOk(address.enabled === true && address.previews_enabled === false);
    const domains = await get('/workers/domains?service=' + input[role]);
    requireOk(Array.isArray(domains) && domains.length === 0);
    const cfg = await render(input, role);
    const expected = new Map(
      Object.entries(cfg.vars).map(([name, text]) => [name, { type: 'plain_text', text }]),
    );
    expected.set('AUTH', { type: 'durable_object_namespace' });
    if (role === 'auth') {
      for (const name of ['SLOTS', 'JOBS'])
        expected.set(name, { type: 'durable_object_namespace' });
      expected.set('BODIES', { type: 'r2_bucket', bucket_name: input.bodies });
      expected.set('DB', { type: 'd1', id: input.database_id });
      for (const name of secrets) expected.set(name, { type: 'secret_text' });
    }
    const { bindings, observability } = await get('/workers/scripts/' + input[role] + '/settings');
    if (role === 'auth') {
      requireOk(
        observability?.enabled === true &&
          observability.traces?.enabled !== true &&
          Object.entries(diagnostics.logs).every(([k, v]) => observability.logs?.[k] === v),
      );
    }
    for (const b of bindings) {
      const spec = expected.get(b.name);
      requireOk(spec && Object.entries(spec).every(([k, v]) => b[k] === v));
      if (Object.hasOwn(classes, b.name)) {
        const matches = spaces.filter(
          (n) => n.script === input.auth && n.class === classes[b.name],
        );
        requireOk(matches.length === 1 && matches[0].id);
        requireOk(
          (b.namespace_id
            ? b.namespace_id === matches[0].id
            : b.class_name === classes[b.name] &&
              (role === 'auth' || b.script_name === input.auth)) &&
            (!b.script_name || b.script_name === input.auth) &&
            (!b.class_name || b.class_name === classes[b.name]) &&
            !b.environment,
        );
      }
      expected.delete(b.name);
    }
    requireOk(!expected.size);
  }
}
export async function pages(get, suffix) {
  const items = [];
  for (let page = 1; page <= 100; page++) {
    const body = await get(
      page === 1 ? suffix : suffix + (suffix.includes('?') ? '&' : '?') + 'page=' + page,
    );
    requireOk(body.success);
    if (!Array.isArray(body.result)) {
      requireOk(page === 1);
      return body.result;
    }
    const info = body.result_info;
    items.push(...body.result);
    if (!info) return items;
    requireOk(!info.page || info.page === page);
    if (
      info.total_pages != null
        ? info.total_pages <= page
        : info.total_count != null
          ? items.length >= info.total_count
          : !info.per_page || body.result.length < info.per_page
    )
      return items;
  }
  throw Error('Unresolved pagination');
}
async function main() {
  const [, , mode, path] = process.argv;
  const file = await realpath(path);
  const out = dirname(file);
  const rel = relative(repo, out);
  requireOk(rel.startsWith('../') || isAbsolute(rel));
  const input = await read(file);
  validate(input);
  if (mode === 'post') {
    const token = process.env.CLOUDFLARE_API_TOKEN;
    requireOk(token);
    return deployed(input, (path) =>
      pages(async (suffix) => {
        const response = await globalThis.fetch(
          'https://api.cloudflare.com/client/v4/accounts/' + input.account + suffix,
          { headers: { Authorization: 'Bearer ' + token }, redirect: 'error' },
        );
        requireOk(response.ok);
        return response.json();
      }, path),
    );
  }
  requireOk(mode === 'render' || mode === 'pre');
  if (mode === 'pre') await checkPublication(join(repo, 'work/oep-workers'));
  for (const role of roles) {
    const expected = await render(input, role);
    const path = join(out, role + '.json');
    if (mode === 'render')
      await writeFile(path, JSON.stringify(expected, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    requireOk(isDeepStrictEqual(expected, await read(path)));
  }
}
if (process.argv[1] === fileURLToPath(import.meta.url))
  main().then(
    () => globalThis.console.log('Binding policy OK'),
    () => {
      globalThis.console.error('Configuration or binding verification failed. Stop deployment.');
      process.exitCode = 1;
    },
  );
