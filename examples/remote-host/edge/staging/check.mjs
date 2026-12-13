import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { readFile } from 'node:fs/promises';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { basename } from 'node:path';
import { fileURLToPath, URL, URLSearchParams } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { virtualBrowser } from '../passkeys/virtual.mjs';
import { invitation } from './invite.mjs';
import { isolated } from '../../isolation.mjs';
import { bundles } from './build.mjs';
const { Response, Request } = globalThis;
const auth = 'https://auth.oep.test',
  web = 'https://review.oep.test',
  mcp = 'https://mcp.oep.test',
  resource = mcp + '/mcp';
const client_id = 'registered',
  redirect_uri = 'https://client.example/return';
const random = () => randomBytes(32).toString('base64url');
const hash = (s) => createHash('sha256').update(s).digest('base64url');
async function setup(t, local) {
  const files = await bundles(local);
  const workers = files.map((file) => {
    const name = basename(file.path, '.js');
    const key = () => randomBytes(32).toString('hex');
    return {
      name,
      routes: [{ auth, web, mcp }[name] + '/*'],
      script: file.text,
      modules: true,
      compatibilityDate: '2026-10-01',
      compatibilityFlags: ['nodejs_compat', 'global_fetch_strictly_public'],
      bindings: {
        AUTH_ORIGIN: auth,
        WEB_ORIGIN: web,
        MCP_ORIGIN: mcp,
        ...(name === 'auth'
          ? {
              CLIENTS: JSON.stringify([{ id: client_id, redirect: redirect_uri }]),
              STORE_KEY: key(),
              COOKIE_KEY: key(),
              OAUTH_KEY: key(),
            }
          : {}),
      },
      durableObjects: {
        AUTH: {
          className: 'Authorization',
          useSQLite: true,
          ...(name !== 'auth' ? { scriptName: 'auth' } : {}),
        },
      },
      d1Databases: name === 'auth' ? ['DB'] : [],
      async outboundService(request) {
        assert.ok(local && name === 'auth' && request.url === 'https://job.invalid/');
        const { owner, job } = await request.json();
        try {
          return Response.json(await isolated(owner, job, request.signal));
        } catch (e) {
          return Response.json({ error: e.message }, { status: e.status ?? 500 });
        }
      },
    };
  });
  const mf = new Miniflare(convertV4MiniflareOptions({ host: '127.0.0.1', workers }));
  t.after(() => mf.dispose());
  const db = await mf.getD1Database('DB', 'auth');
  const sql = await readFile(new URL('./migrations/0001.sql', import.meta.url), 'utf8');
  await db.batch(
    sql
      .trim()
      .split(/;\n\n/)
      .map((s) => db.prepare(s)),
  );

  async function send(url, init = {}) {
    const { origin } = new URL(url);
    const role = { [auth]: 'auth', [web]: 'web', [mcp]: 'mcp' }[origin];
    assert.ok(role);

    const response = await mf.dispatchFetch(String(url), { ...init, redirect: 'manual' });
    return new Response(response.body, {
      status: response.status,
      headers: Object.fromEntries(response.headers),
    });
  }
  return { db, send };
}
test('published bundle starts all three origins with no execution capability', async (t) => {
  const { send } = await setup(t, false);
  assert.equal((await send(auth + '/.well-known/oauth-authorization-server')).status, 200);
  assert.equal((await send(web + '/signin')).status, 200);
  assert.equal((await send(resource, { method: 'POST' })).status, 401);
});
for (const local of [false, true])
  test(
    local
      ? 'browser UV, consent, isolated jobs and guarded decisions'
      : 'missing execution fails closed before publication',
    async (t) => {
      const { db, send } = await setup(t, local);
      const { page, context, attach } = await virtualBrowser(t);
      await attach();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      let redirect;
      await context.route('**/*', async (route) => {
        const req = route.request();
        if (req.url().startsWith(redirect_uri + '?')) {
          redirect = new URL(req.url());
          return route.fulfill({ body: 'done', contentType: 'text/html' });
        }
        const response = await send(req.url(), {
          method: req.method(),
          headers: await req.allHeaders(),
          body: req.postData() ?? undefined,
        });
        const headers = Object.fromEntries(response.headers);
        delete headers['content-length'];
        delete headers['content-encoding'];
        return route.fulfill({ status: response.status, body: await response.text(), headers });
      });
      async function login(subject) {
        await page.fill('#subject', subject);
        await page.click('form button');
      }
      async function register() {
        const { subject, code, sql } = invitation();
        await db.batch(
          sql
            .trim()
            .split('\n')
            .map((s) => db.prepare(s)),
        );
        await page.goto(auth + '/');
        await page.waitForFunction(() => !!globalThis.document.getElementById('login')?.onsubmit);
        await page.fill('#code', code);
        await login(subject);
        await page.waitForFunction(() =>
          globalThis.document.querySelector('#message').textContent.startsWith('登録しました'),
        );
        await db.prepare("INSERT INTO entitlement VALUES (?,'oep',1,1)").bind(subject).run();
        return subject;
      }
      const person = await register();
      async function issue(subject, offline = true) {
        const code_verifier = random(),
          state = random();
        const fields = {
          client_id,
          redirect_uri,
          resource,
          response_type: 'code',
          state,
          code_challenge: hash(code_verifier),
          code_challenge_method: 'S256',
          scope: 'oep:read oep:create oep:prepare',
        };
        const open = (q) => auth + '/authorize?' + new URLSearchParams(q);
        for (const bad of [
          { state: '' },
          { resource: web },
          { code_challenge_method: 'plain' },
          { redirect_uri: web },
        ])
          assert.equal((await send(open({ ...fields, ...bad }))).status, 400);
        await page.goto(open(fields));
        await login(subject);
        await page.waitForSelector('#allow');
        if (subject === person)
          await page.screenshot({
            path: fileURLToPath(new URL('../../../../work/s1-consent.png', import.meta.url)),
            fullPage: true,
          });
        if (offline) await page.check('#offline');
        await page.click('#allow');
        await page.waitForURL(redirect_uri + '?**');
        assert.equal(redirect.searchParams.get('state'), state);
        return {
          grant_type: 'authorization_code',
          client_id,
          code_verifier,
          code: redirect.searchParams.get('code'),
          resource,
          redirect_uri,
        };
      }
      async function exchange(fields, status = 200) {
        const r = await send(auth + '/oauth/token', {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams(fields).toString(),
        });
        const data = await r.json();
        assert.equal(r.status, status, data.error);
        return data;
      }
      async function connect(token) {
        const client = new Client({ name: 'test', version: '1' });
        t.after(() => client.close());
        await client.connect(
          new StreamableHTTPClientTransport(new URL(resource), {
            requestInit: { headers: { Authorization: 'Bearer ' + token } },
            fetch: async (url, init) => {
              const req = new Request(url, init);
              return send(url, {
                method: req.method,
                headers: Object.fromEntries(req.headers),
                body: req.body ? await req.text() : undefined,
              });
            },
          }),
        );
        assert.deepEqual((await client.listTools()).tools.map((x) => x.name).sort(), [
          'catalog',
          'create',
          'history',
          'list',
          'prepare',
          'read',
          'status',
        ]);
        return async (name, args, deny = false) => {
          const result = await client.callTool({ name, arguments: args });
          const value = JSON.parse(result.content[0].text);
          assert.equal(!!result.isError, deny, name + ' ' + (value.error ?? ''));
          return value;
        };
      }
      const main = await exchange(await issue(person));
      const rpc = await connect(main.access_token);
      const create = { kind: 'slide', requestId: randomUUID() };
      if (!local) {
        assert.equal((await rpc('create', create, true)).error, 'executor-unavailable');
        assert.equal(await db.prepare('SELECT count(*) FROM host_event').first('count(*)'), 0);
        assert.equal(await db.prepare('SELECT count(*) FROM artifact').first('count(*)'), 0);
        assert.deepEqual(errors, []);
        return;
      }
      const { artifactId } = await rpc('create', create);
      assert.equal((await rpc('create', create)).artifactId, artifactId);
      const source = (await rpc('read', { artifactId })).version;
      const proposal = await rpc('prepare', {
        artifactId,
        versionId: source.versionId,
        requestId: randomUUID(),
        summary: 'タイトルを更新',
        operations: [
          {
            id: 'slide.set-title',
            version: '1.0.0',
            input: { slide: source.content.slides[0].id, title: '確認用' },
          },
        ],
      });
      const { editor, status } = await rpc('status', {
        artifactId,
        proposalId: proposal.proposalId,
      });
      assert.equal(status, 'pending');
      await page.goto(editor);
      await page.waitForURL(auth + '/signin?**');
      await login(person);
      await page.waitForSelector('#accept');
      await page.setViewportSize({ width: 390, height: 844 });
      await page.screenshot({
        path: fileURLToPath(new URL('../../../../work/s1-review.png', import.meta.url)),
        fullPage: true,
      });
      assert.equal(
        await page.evaluate(
          () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
        ),
        true,
      );
      const csrf = await page.locator('meta[name="oep-csrf"]').getAttribute('content');
      const cookie = (await context.cookies(web)).find((x) => x.name === '__Host-oep-review');
      assert.ok(cookie.secure && cookie.httpOnly && cookie.sameSite === 'Strict');
      const ticket = new URL(editor).hash.slice(1);
      const sessionHeaders = {
        cookie: cookie.name + '=' + cookie.value,
        'content-type': 'application/json',
        origin: web,
        'x-oep-csrf': csrf,
      };
      const view = await send(web + '/human/view', {
        method: 'POST',
        headers: sessionHeaders,
        body: JSON.stringify({ ticket }),
      });
      const { proof } = await view.json();
      assert.ok(proof);
      const decision = JSON.stringify({
        ticket,
        proof,
        requestId: randomUUID(),
        versionId: source.versionId,
      });
      for (const extra of [{ origin: auth, 'x-oep-csrf': csrf }, { origin: web }]) {
        const r = await send(web + '/human/accept', {
          method: 'POST',
          headers: {
            cookie: cookie.name + '=' + cookie.value,
            'content-type': 'application/json',
            ...extra,
          },
          body: decision,
        });
        assert.equal(r.status, 403);
      }
      const deniedBearer = await send(web + '/human/accept', {
        method: 'POST',
        headers: { ...sessionHeaders, authorization: 'Bearer ' + main.access_token },
        body: decision,
      });
      assert.equal(deniedBearer.status, 401);
      assert.equal((await rpc('history', { artifactId })).items.length, 1);
      await page.click('#accept');
      await page.waitForSelector('#undo');
      assert.equal((await rpc('read', { artifactId })).version.content.slides[0].title, '確認用');
      assert.equal((await rpc('history', { artifactId })).items.length, 2);
      await page.click('#undo');
      await page.waitForSelector('#undo', { state: 'hidden' });
      assert.equal((await rpc('read', { artifactId })).version.contentHash, source.contentHash);
      assert.equal((await rpc('history', { artifactId })).items.length, 3);
      const second = await register();
      const other = await exchange(await issue(second, false));
      assert.ok(!other.refresh_token);
      await (
        await connect(other.access_token)
      )('read', { artifactId }, true);
      const denied = async (token) =>
        assert.equal(
          (await send(resource, { method: 'POST', headers: { Authorization: 'Bearer ' + token } }))
            .status,
          401,
        );
      const code = await issue(person);
      const prior = await exchange(code);
      await exchange(code, 400);
      await denied(prior.access_token);
      assert.equal((await rpc('read', { artifactId })).version.contentHash, source.contentHash);
      const refresh = {
        client_id,
        resource,
        grant_type: 'refresh_token',
        refresh_token: main.refresh_token,
      };
      const next = await exchange(refresh);
      assert.ok(next.refresh_token);
      await exchange(refresh, 400);
      await denied(next.access_token);
      const restored = await exchange(await issue(person));
      await page.goto(auth + '/');
      await page.selectOption('#action', 'disconnect');
      await login(person);
      await page.waitForFunction(() =>
        globalThis.document.querySelector('#message').textContent.includes('完了しました'),
      );
      await denied(restored.access_token);
      await db.prepare('INSERT INTO identity_hold VALUES (?)').bind(second).run();
      await denied(other.access_token);
      assert.deepEqual(errors, []);
    },
  );
