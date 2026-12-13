// Closed S1 manifest. Adding a binding requires an explicit policy change.
import { readFile, writeFile, realpath } from 'node:fs/promises';
import { join, relative, isAbsolute, dirname } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import process from 'node:process';
const root = dirname(fileURLToPath(import.meta.url));
const repo = join(root, '../../../..');
const roles = ['auth', 'mcp', 'web'];
const secrets = ['STORE_KEY', 'OAUTH_KEY', 'COOKIE_KEY'];
const read = async (path) => JSON.parse(await readFile(path, 'utf8'));
const requireOk = (ok) => {
  if (!ok) throw Error('Binding policy failed');
};
const exact = (data, keys) =>
  requireOk(isDeepStrictEqual(Object.keys(data).sort(), [...keys].sort()));
function validate(input) {
  exact(input, [
    'prefix',
    'account',
    'database',
    'database_id',
    'clients',
    ...roles,
    ...roles.map((k) => k + '_host'),
  ]);
  requireOk(
    /^[a-z][a-z0-9-]+-$/.test(input.prefix) &&
      /^[a-f0-9]{32}$/.test(input.account) &&
      /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(input.database_id),
  );
  const names = [input.database, ...roles.map((role) => input[role])];
  requireOk(
    new Set(names).size === 4 &&
      names.every(
        (n) =>
          n.startsWith(input.prefix) && /^[a-z0-9-]+$/.test(n) && n.length > input.prefix.length,
      ),
  );
  const hosts = roles.map((role) => input[role + '_host']);
  requireOk(
    new Set(hosts).size === 3 &&
      hosts.every((h) => /^[a-z0-9.-]+\.[a-z]+$/.test(h) && new URL('https://' + h).hostname === h),
  );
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
  exact(cfg, auth ? [...keys, 'migrations', 'd1_databases'] : keys);
  requireOk(
    roles.includes(role) &&
      cfg.name === input[role] &&
      cfg.account_id === input.account &&
      cfg.workers_dev === false &&
      cfg.preview_urls === false,
  );
  requireOk(
    isDeepStrictEqual(cfg.routes, [{ pattern: input[role + '_host'], custom_domain: true }]),
  );
  const vars = Object.fromEntries(
    roles.map((r) => [r.toUpperCase() + '_ORIGIN', 'https://' + input[r + '_host']]),
  );
  if (auth) vars.CLIENTS = JSON.stringify(input.clients);
  requireOk(isDeepStrictEqual(cfg.vars, vars));
  requireOk(
    isDeepStrictEqual(cfg.durable_objects, {
      bindings: [
        { name: 'AUTH', class_name: 'Authorization', ...(auth ? {} : { script_name: input.auth }) },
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
      isDeepStrictEqual(cfg.migrations, [{ tag: 'v1', new_sqlite_classes: ['Authorization'] }]),
    );
  }
}
export async function deployed(input, get) {
  validate(input);
  const db = await get('/d1/database/' + input.database_id);
  requireOk(db.uuid === input.database_id && db.name === input.database);
  const spaces = await get('/workers/durable_objects/namespaces');
  const matches = spaces.filter((n) => n.script === input.auth && n.class === 'Authorization');
  requireOk(matches.length === 1 && matches[0].id);
  for (const role of roles) {
    const cfg = await render(input, role);
    const expected = new Map(
      Object.entries(cfg.vars).map(([name, text]) => [name, { type: 'plain_text', text }]),
    );
    expected.set('AUTH', { type: 'durable_object_namespace' });
    if (role === 'auth') {
      expected.set('DB', { type: 'd1', id: input.database_id });
      for (const name of secrets) expected.set(name, { type: 'secret_text' });
    }
    const { bindings } = await get('/workers/scripts/' + input[role] + '/settings');
    for (const b of bindings) {
      const spec = expected.get(b.name);
      requireOk(spec && Object.entries(spec).every(([k, v]) => b[k] === v));
      if (b.name === 'AUTH') {
        requireOk(
          (b.namespace_id
            ? b.namespace_id === matches[0].id
            : b.class_name === 'Authorization' &&
              (role === 'auth' || b.script_name === input.auth)) &&
            (!b.script_name || b.script_name === input.auth) &&
            (!b.class_name || b.class_name === 'Authorization') &&
            !b.environment,
        );
      }
      expected.delete(b.name);
    }
    requireOk(!expected.size);
  }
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
    return deployed(input, async (suffix) => {
      const response = await globalThis.fetch(
        'https://api.cloudflare.com/client/v4/accounts/' + input.account + suffix,
        { headers: { Authorization: 'Bearer ' + token }, redirect: 'error' },
      );
      requireOk(response.ok);
      const body = await response.json();
      requireOk(body.success);
      return body.result;
    });
  }
  requireOk(mode === 'render' || mode === 'pre');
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
