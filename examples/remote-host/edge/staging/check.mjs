import './editor-check.mjs';
import { checkApp, checkBinding, checkOtherGrant } from './app-check.mjs';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { readFile } from 'node:fs/promises';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { basename, join } from 'node:path';
import { fileURLToPath, URL, URLSearchParams } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { virtualBrowser } from '../passkeys/virtual.mjs';
import { identity } from './identity.mjs';
import { invitation } from './invite.mjs';
import { maintain, inspectJob } from './jobs/maintenance.mjs';
import { reserve, claim, settle } from './jobs/limits.mjs';
import { supervise, limits, storage } from './jobs/testing.mjs';
import { bundles, output } from './build.mjs';
const { Response, Request } = globalThis;
const auth = 'https://trial-auth.sandbox.workers.dev',
  web = 'https://trial-web.sandbox.workers.dev',
  mcp = 'https://trial-mcp.sandbox.workers.dev',
  resource = mcp + '/mcp';
const client_id = 'registered',
  redirect_uri = 'https://client.example/return';
const random = () => randomBytes(32).toString('base64url');
const hash = (s) => createHash('sha256').update(s).digest('base64url');
async function setup(t, local, execute = supervise, ready = () => true) {
  const tasks = [];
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
              JOB_LIMITS: JSON.stringify(limits()),
              CLIENTS: JSON.stringify([
                { id: client_id, redirect: redirect_uri },
                { id: 'other', redirect: redirect_uri },
              ]),
              STORE_KEY: key(),
              COOKIE_KEY: key(),
              OAUTH_KEY: key(),
            }
          : {}),
      },
      durableObjects: {
        ...(name === 'auth' && local
          ? {
              SLOTS: { className: 'Slots', useSQLite: true },
              JOBS: { className: 'Job', useSQLite: true },
            }
          : {}),
        AUTH: {
          className: 'Authorization',
          useSQLite: true,
          ...(name !== 'auth' ? { scriptName: 'auth' } : {}),
        },
      },
      r2Buckets: name === 'auth' ? ['BODIES'] : [],
      d1Databases: name === 'auth' ? ['DB'] : [],
      async outboundService(request) {
        assert.ok(local && name === 'auth' && request.url === 'https://job.invalid/');
        if (request.method === 'HEAD') return new Response(null, { status: ready() ? 200 : 503 });
        const job = await request.json();
        tasks.push(job.task);
        const result = await execute(job);
        return result instanceof Response ? result : Response.json(result);
      },
    };
  });
  const mf = new Miniflare(convertV4MiniflareOptions({ host: '127.0.0.1', workers }));
  t.after(() => mf.dispose());
  const db = await mf.getD1Database('DB', 'auth');
  const sql = (
    await Promise.all(
      ['0001', '0002', '0003', '0004', '0005'].map((id) =>
        readFile(new URL('./migrations/' + id + '.sql', import.meta.url), 'utf8'),
      ),
    )
  ).join('\n');
  await db.batch(
    sql
      .trim()
      .split(/;\n\n/)
      .map((s) => db.prepare(s)),
  );

  async function send(url, init = {}) {
    const { origin, pathname } = new URL(url);
    // Static asset interception, independent of the Worker and its secrets.
    if (
      origin === web &&
      /^\/edit\/[a-f0-9]{64}\/(chunks\/)?[a-z0-9_-]+\.(js|css)$/i.test(pathname)
    ) {
      return new Response(await readFile(join(output, 'static', pathname)), {
        headers: { 'content-type': pathname.endsWith('js') ? 'text/javascript' : 'text/css' },
      });
    }
    const role = { [auth]: 'auth', [web]: 'web', [mcp]: 'mcp' }[origin];
    assert.ok(role);

    const response = await mf.dispatchFetch(String(url), { ...init, redirect: 'manual' });
    return new Response(response.body, {
      status: response.status,
      headers: Object.fromEntries(response.headers),
    });
  }
  return { db, send, tasks, mf, namespace: await mf.getDurableObjectNamespace('AUTH', 'auth') };
}
test(
  'real SLOTS admission holds two distinct jobs, refuses bypass and does not queue',
  { timeout: 20000 },
  async (t) => {
    const gates = [Promise.withResolvers(), Promise.withResolvers()];
    const release = Promise.withResolvers();
    let launched = 0,
      probes = 0;
    const { mf } = await setup(
      t,
      true,
      async () => {
        gates[launched++]?.resolve();
        await release.promise;
        return { cpuUs: 1000, processingMs: 1, peakKiB: 1000, outputBytes: 14, data: { ok: true } };
      },
      () => ++probes > 1,
    );
    const slots = await mf.getDurableObjectNamespace('SLOTS', 'auth');
    const jobs = await mf.getDurableObjectNamespace('JOBS', 'auth');
    const invoke = async (ns, key, body) => {
      const response = await ns
        .get(ns.idFromName(key))
        .fetch('https://internal.invalid/', { method: 'POST', body: JSON.stringify(body) });
      return { status: response.status, ...(await response.json()) };
    };
    const job = { task: 'create', kind: 'slide', actor: 'agent/test' };
    const submit = (owner) =>
      invoke(slots, 'oep-jobs-v1', { owner, actor: job.actor, job, requestId: randomUUID() });
    const direct = (attempt) => invoke(jobs, attempt, { attempt, job });
    assert.equal((await direct(randomUUID())).status, 409);
    assert.deepEqual(await submit('one'), { status: 503, error: 'job-not-started' });
    assert.equal(launched, 0);
    const a = submit('one');
    let b;
    try {
      await gates[0].promise;
      assert.equal((await submit('one')).status, 429);
      b = submit('two');
      await gates[1].promise;
      assert.equal((await submit('three')).status, 429);
      assert.equal(launched, 2);
    } finally {
      release.resolve();
    }
    const [first, second] = await Promise.all([a, b]);
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.notEqual(first.attempt, second.attempt);
    assert.equal((await direct(first.attempt)).status, 409);
    assert.equal((await submit('one')).status, 200);
    assert.equal(launched, 3);
  },
);
test('published bundle starts all three origins with no execution capability', async (t) => {
  const { send, namespace } = await setup(t, false);
  const wrong = namespace.get(namespace.idFromName(random()));
  const result = await wrong.fetch('https://internal.invalid/', {
    method: 'POST',
    body: JSON.stringify({ subject: random(), action: 'limit', data: { max: 1 } }),
  });
  assert.equal(result.status, 401);
  assert.equal((await send(auth + '/.well-known/oauth-authorization-server')).status, 200);
  assert.equal((await send(web + '/signin')).status, 200);
  // Exercise the actual Worker too. Allow one UTC minute rollover.
  for (let i = 1; i <= 201; ++i) {
    const r = await send(auth + '/oauth/token', { method: 'POST' });
    await r.text();
    if (r.status === 429) {
      assert.ok(i >= 101);
      break;
    }
    assert.equal(r.status, 400);
    assert.ok(i < 201, 'token endpoint did not enforce the IP budget');
  }
  assert.equal((await send(resource, { method: 'POST' })).status, 401);
});
test('a storage receipt and a guarded publication must commit together', async (t) => {
  const { db } = await setup(t, false);
  const subject = random();
  await db.prepare('INSERT INTO identity VALUES (?,1)').bind(subject).run();
  const event = db.prepare(
    "INSERT INTO host_event(subject,revision,actor,action,artifact,request,allowed) VALUES (?,1,'human','reject','id','request',?)",
  );
  const attempt = randomUUID();
  await db
    .prepare("INSERT INTO storage_hold VALUES(?,?,'day','month',1024,1024,'reserved')")
    .bind(attempt, subject)
    .run();
  const receipt = db.prepare('INSERT INTO storage_event VALUES (?,?,1,100)').bind(attempt, subject);
  await assert.rejects(event.bind(subject, 1).run(), /missing_storage_event/);
  await assert.rejects(db.batch([receipt, event.bind(subject, 0)]), /publication_authorized/);
  assert.equal(await db.prepare('SELECT count(*) AS n FROM storage_event').first('n'), 0);
  const charge = () =>
    db.prepare('SELECT charged FROM storage_hold WHERE attempt=?').bind(attempt).first('charged');
  assert.equal(await charge(), 1024);
  await db.batch([receipt, event.bind(subject, 1)]);
  assert.equal(await charge(), 100);
  assert.equal(await db.prepare('SELECT count(*) AS n FROM storage_event').first('n'), 1);
});
test('redemption checks both generations before inserting a session', async (t) => {
  const { db } = await setup(t, false);
  const subject = random();
  await db.batch([
    db.prepare('INSERT INTO identity VALUES (?,2)').bind(subject),
    db.prepare("INSERT INTO entitlement VALUES (?,'oep',2,1)").bind(subject),
  ]);
  for (const epoch of [
    { identityEpoch: 1, productEpoch: 2 },
    { identityEpoch: 2, productEpoch: 1 },
  ]) {
    const storage = {
      transaction: (fn) =>
        fn({
          get: () => ({ ...epoch, session: 'binding', until: Date.now() + 30000 }),
          delete: () => {},
        }),
    };
    await assert.rejects(
      identity({ ctx: { storage }, env: { DB: db } }, subject, {
        action: 'redeem',
        body: { binding: 'binding', code: random() },
      }),
      /unauthorized/,
    );
  }
  assert.equal(await db.prepare('SELECT count(*) FROM web_session').first('count(*)'), 0);
});
for (const local of [false, true])
  test(
    local
      ? 'browser UV, consent, isolated jobs and guarded decisions'
      : 'missing execution fails closed before publication',
    async (t) => {
      const { db, send, tasks } = await setup(t, local);
      const { page, context, attach } = await virtualBrowser(t);
      await attach();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      page.on('console', (m) => {
        if (m.type() === 'error' && !m.text().startsWith('Failed to load resource'))
          errors.push(m.text().slice(0, 120));
      });
      let redirect;
      // Submit a copy through a second browser with its own cookies and valid
      // CSRF before the original. It must not consume the first browser's flow.
      const replayed = new Set();
      const otherBrowser = await context
        .browser()
        .newContext({ offline: true, serviceWorkers: 'block' });
      const otherPage = await otherBrowser.newPage();
      await otherBrowser.route('**/*', async (route) => {
        const req = route.request();
        const response = await send(req.url(), {
          method: req.method(),
          headers: await req.allHeaders(),
          body: req.postData() ?? undefined,
        });
        const headers = Object.fromEntries(response.headers);
        delete headers['content-length'];
        delete headers['content-encoding'];
        await route.fulfill({ status: response.status, headers, body: await response.text() });
      });
      await otherPage.goto(auth + '/');
      const authCSRF = await otherPage.locator('meta[name="csrf"]').getAttribute('content');
      async function tryOther(req) {
        if (replayed.has(req.url())) return;
        const redeem = req.url() === web + '/redeem';
        if (!redeem && ![auth + '/complete', auth + '/consent'].includes(req.url())) return;
        if (redeem) {
          const original = await req.allHeaders();
          delete original['x-oep-csrf'];
          const noCSRF = await send(req.url(), {
            method: 'POST',
            headers: original,
            body: req.postData(),
          });
          assert.equal(noCSRF.status, 403);
          await otherPage.goto(web + '/signin');
          await otherPage.waitForURL(auth + '/signin?**');
          await otherPage.goto(web + '/binding');
        }
        const status = await otherPage.evaluate(
          async ({ url, csrf, body }) => {
            const response = await globalThis.fetch(url, {
              method: 'POST',
              body,
              headers: {
                'content-type': 'application/json',
                'x-oep-csrf': csrf ?? (await (await globalThis.fetch('/binding')).json()).binding,
              },
            });
            return response.status;
          },
          { url: req.url(), csrf: redeem ? null : authCSRF, body: req.postData() },
        );
        assert.equal(status, 401);
        replayed.add(req.url());
      }
      await context.route('**/*', async (route) => {
        const req = route.request();
        if (local) await tryOther(req);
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
        const { subject, code, sql } = invitation("Tester's label");
        await db.batch(
          sql
            .trim()
            .split('\n')
            .map((s) => db.prepare(s)),
        );
        await page.goto(auth + '/');
        await page.waitForFunction(() => !!globalThis.document.getElementById('login')?.onsubmit);
        await page.selectOption('#action', 'register');
        await page.fill('#code', code);
        const completion = page.waitForResponse(auth + '/complete');
        await login(subject);
        assert.equal((await completion).status(), 200, 'original challenge must remain usable');
        await page.waitForFunction(() =>
          globalThis.document.querySelector('#message').textContent.startsWith('登録しました'),
        );
        await db.prepare("INSERT INTO entitlement VALUES (?,'oep',1,1)").bind(subject).run();
        return subject;
      }
      const person = await register();
      if (local) {
        await page.goto(auth + '/');
        await login('');
        await page.waitForFunction(() =>
          globalThis.document.querySelector('#message').textContent.includes('最終利用'),
        );
        assert.equal(await page.inputValue('#subject'), person);
        assert.match(await page.textContent('#account'), /Tester's label/);
        await page.selectOption('#action', 'rename');
        await page.fill('#displayName', 'New label');
        await login('');
        await page.waitForFunction(() =>
          globalThis.document.querySelector('#account').textContent.endsWith('New label'),
        );
        await page.selectOption('#action', 'add');
        await login('');
        await page.waitForFunction(() =>
          globalThis.document.querySelector('#message').textContent.includes('別の保存先'),
        );
        await context.clearCookies({ name: '__Host-oep-auth' });
        await login('');
        await page.waitForSelector('#reload');
        assert.match(await page.textContent('#message'), /5 分/);
        await page.click('#reload');
      }
      async function issue(subject, offline = true, artifact) {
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
        if (artifact) await page.check('#artifacts input[value="' + artifact + '"]');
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
      async function clientFor(token, capabilities = {}) {
        const client = new Client({ name: 'test', version: '1' }, { capabilities });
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
        return client;
      }
      async function connect(token) {
        const client = await clientFor(token);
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
      const originalCode = await issue(person);
      await exchange({ ...originalCode, client_id: 'other' }, 400);
      const main = await exchange(originalCode);
      assert.equal(
        (
          await send(resource, {
            method: 'POST',
            headers: { Authorization: 'Broken ' + main.access_token },
          })
        ).status,
        401,
      );
      const rpc = await connect(main.access_token);
      const create = { kind: 'slide', requestId: randomUUID() };
      if (!local) {
        assert.equal((await rpc('create', create, true)).error, 'executor-unavailable');
        assert.equal(await db.prepare('SELECT count(*) FROM host_event').first('count(*)'), 0);
        assert.equal(await db.prepare('SELECT count(*) FROM artifact').first('count(*)'), 0);
        assert.deepEqual(errors, []);
        return;
      }
      assert.equal(
        (await rpc('create', { ...create, kind: 'cad' }, true)).error,
        'resource-limit:class',
      );
      assert.deepEqual(tasks, []);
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
      assert.equal(proposal.display.label, '版 1 への提案・承認待ち');
      const { editor, status } = await rpc('status', {
        artifactId,
        proposalId: proposal.proposalId,
      });
      assert.equal(status, 'pending');
      await page.goto(editor);
      await page.waitForURL(auth + '/signin?**');
      await login('');
      await page.click('#continue');
      await page.waitForSelector('#accept');
      await page.waitForSelector('.proposal figure img');
      assert.match(await page.locator('.proposal figcaption').first().textContent(), /確認用/);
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
      assert.deepEqual(tasks, ['create', 'prepare', 'accept', 'undo']);
      const saved = (
        await db
          .prepare(
            'SELECT action,bytes,attempt FROM storage_event JOIN host_event USING(subject,revision) ORDER BY revision',
          )
          .all()
      ).results;
      assert.deepEqual(
        saved.map((r) => r.action),
        tasks,
      );
      assert.equal(new Set(saved.map((r) => r.attempt)).size, 4);
      assert.ok(saved.every((r) => r.bytes > 0 && r.bytes <= 1048576));
      const open = async (url) => {
        await page.goto('about:blank');
        await page.goto(url);
        await page.waitForSelector('.oep-preview');
      };
      const doc = await rpc('create', { kind: 'document', requestId: randomUUID() });
      const docRef = { artifactId: doc.artifactId };
      const old = await rpc('read', docRef);
      await open(old.openEditor);
      const prefix = await page.locator('#canvas').getAttribute('data-module');
      assert.match(prefix, /^\/edit\/[0-9a-f]{64}\/canvas\.js$/);
      for (const selector of ['script[src="/review.js"]', 'link[href="/review.css"]'])
        assert.match(await page.locator(selector).getAttribute('integrity'), /^sha256-/);
      assert.equal(await page.textContent('.oep-paper h1'), 'Untitled document');
      assert.equal(await page.isVisible('#edit'), false);
      // The agent's text operations cannot insert rich links. Mount a native
      // linked block through the same served module under the review page's CSP.
      const anchor = await page.evaluate(async (content) => {
        const { mount } = await import(globalThis.document.querySelector('#canvas').dataset.module);
        const block = content.blocks[0];
        block.rich = [{ text: block.text, link: 'https://external.invalid/page' }];
        const root = globalThis.document.createElement('div');
        globalThis.document.body.append(root);
        const unmount = mount(root, { kind: 'document', content }, () => {});
        try {
          const a = root.querySelector('.oep-paper h1 a');
          return a && { label: a.textContent, href: a.getAttribute('href') };
        } finally {
          unmount();
          root.remove();
        }
      }, old.version.content);
      assert.deepEqual(anchor, { label: 'Untitled document', href: null });
      const hostile = '<script>window.pwned=1</script><img src=x onerror=alert(1)>';
      const rename = (text) =>
        rpc('prepare', {
          ...docRef,
          versionId: old.version.versionId,
          requestId: randomUUID(),
          summary: '見出しの変更',
          operations: [
            {
              id: 'text.replace',
              version: '1.0.0',
              input: {
                segment: old.version.content.blocks[0].id,
                start: 0,
                end: 8,
                expected: 'Untitled',
                text,
              },
            },
          ],
        });
      const competing = await rename('Alternative');
      const change = await rename(hostile);
      const links = await rpc('status', { ...docRef, proposalId: change.proposalId });
      const pendingRead = await rpc('read', docRef);
      assert.equal(pendingRead.display.label, '版 1');
      assert.equal(pendingRead.display.pending.count, 2);
      assert.equal(pendingRead.display.pending.latest.proposalId, change.proposalId);
      assert.match(pendingRead.display.note, /版 1 への提案・承認待ち/);
      assert.equal(
        (await rpc('list', {})).items.find((x) => x.artifactId === docRef.artifactId).display
          .pending.count,
        2,
      );
      await open(pendingRead.openEditor);
      assert.equal(await page.textContent('.proposal .oep-change'), hostile + ' document');
      assert.equal(await page.isVisible('#accept'), false);
      const sessionId = await checkApp(
        context.browser(),
        (caps) => clientFor(main.access_token, caps),
        docRef,
        { ...docRef, proposalId: change.proposalId },
        main.access_token,
        hostile,
      );
      await open(links.openEditor);
      assert.equal(await page.isVisible('#accept'), false);
      assert.equal(await page.textContent('.proposal .oep-change'), hostile + ' document');
      assert.equal(await page.locator('.oep-paper script,.oep-paper img').count(), 0);
      const pinnedTicket = new URL(links.openEditor).hash.slice(1);
      const fixed = await send(web + '/human/view', {
        method: 'POST',
        headers: sessionHeaders,
        body: JSON.stringify({ ticket: pinnedTicket }),
      });
      assert.equal((await fixed.json()).proof, undefined);
      for (const action of ['accept', 'reject', 'undo', 'save']) {
        const blocked = await send(web + '/human/' + action, {
          method: 'POST',
          headers: sessionHeaders,
          body: JSON.stringify({
            ticket: pinnedTicket,
            ...(action === 'save'
              ? {
                  operations: [
                    { id: 'owner.field', version: '1', input: { field: 'blocks', value: [] } },
                  ],
                  resultHash: 'x',
                }
              : {}),
            proof,
            versionId: old.version.versionId,
            requestId: randomUUID(),
          }),
        });
        assert.equal(blocked.status, 403);
        assert.equal((await blocked.json()).error, 'read-only-link');
      }
      await open(links.editor);
      await page.setViewportSize({ width: 1200, height: 820 });
      await page.screenshot({
        path: fileURLToPath(new URL('../../../../work/r1-document.png', import.meta.url)),
        fullPage: true,
      });
      assert.equal(await page.textContent('.source .oep-change'), 'Untitled document');
      await page.click('#accept');
      await page.waitForSelector('#undo');
      assert.equal(
        (await rpc('read', docRef)).version.content.blocks[0].text,
        hostile + ' document',
      );
      await open(old.openEditor);
      assert.equal(await page.textContent('.oep-paper h1'), 'Untitled document');
      // The saved head has advanced. Never pair it with a proposal from
      // the old base. Only its pinned read-only link can compare the pair.
      assert.equal((await rpc('read', docRef)).display.label, '版 2');
      const stale = await rpc('status', { ...docRef, proposalId: competing.proposalId });
      assert.equal(stale.status, 'stale');
      const capable = await clientFor(main.access_token, {
        extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } },
      });
      for (const proposalId of [change.proposalId, competing.proposalId]) {
        const response = await capable.callTool({
          name: 'status',
          arguments: { ...docRef, proposalId },
        });
        assert.equal(JSON.parse(response.content[0].text).display.number, 2);
        assert.equal(response.structuredContent.display.label, '版 1');
        assert.equal(response.structuredContent.content.blocks[0].text, 'Untitled document');
      }
      await open(stale.editor);
      assert.equal(await page.textContent('.source .oep-paper h1'), hostile + ' document');
      assert.equal(await page.locator('.oep-preview .proposal').count(), 0);
      assert.equal(await page.isVisible('#accept'), false);
      await open(stale.openEditor);
      assert.equal(await page.textContent('.source .oep-change'), 'Untitled document');
      assert.equal(await page.textContent('.proposal .oep-change'), 'Alternative document');
      assert.equal(await page.isVisible('#accept'), false);
      for (const [kind, selector] of [
        ['schedule', '.ep-schedule'],
        ['estimate', '.ep-estimate'],
        ['ladder', '.lad-viewport'],
      ]) {
        const saved = await rpc('create', { kind, requestId: randomUUID() });
        await open((await rpc('read', { artifactId: saved.artifactId })).openEditor);
        await page.waitForSelector(selector);
        assert.equal(await page.isVisible('#edit'), false);
        await open((await rpc('read', { artifactId: saved.artifactId })).editEditor);
        await page.waitForSelector('#surface ' + selector);
      }
      async function complete(action, input) {
        const accepted = await rpc(action, input);
        assert.equal(accepted.status, 'accepted');
        assert.ok(accepted.jobId);
        for (let i = 0; i < 100; ++i) {
          await new Promise((resolve) => globalThis.setTimeout(resolve, 200));
          const job = await rpc('status', { jobId: accepted.jobId });
          if (['accepted', 'running'].includes(job.status)) continue;
          assert.equal(job.status, 'completed', job.error ?? job.status);
          return job.result;
        }
        assert.fail('Job did not finish');
      }
      const design = await complete('create', { kind: 'design', requestId: randomUUID() });
      const art = { artifactId: design.artifactId };
      const manga = await rpc('read', art);
      const parentId = manga.version.content.pagination.pages[0].frameId;
      const proposedPage = await complete('prepare', {
        ...art,
        versionId: design.versionId,
        requestId: randomUUID(),
        summary: '台詞',
        operations: [
          {
            id: 'design.dialogue-add',
            version: '1.0.0',
            input: { id: 'line', parentId, text: hostile, x: 50, y: 50, width: 300, height: 50 },
          },
        ],
      });
      const pendingPage = await rpc('status', { ...art, proposalId: proposedPage.proposalId });
      await open(pendingPage.editor);
      await page.waitForFunction(
        () => globalThis.document.querySelector('.proposal img')?.naturalWidth > 0,
      );
      assert.equal(await page.evaluate(() => globalThis.pwned), undefined);
      await page.click('#accept');
      await page.waitForSelector('#undo');
      const pageTwo = await rpc('read', art);
      assert.equal(pageTwo.version.content.elements.find((e) => e.id === 'line').text, hostile);
      await open(pageTwo.editEditor);
      for (const name of ['連動コマ割りをプレビュー', 'このページの連動解除をプレビュー']) {
        await page.getByRole('button', { name, exact: true }).click({ timeout: 5000 });
        await page
          .getByRole('button', { name: 'このコマ割りを採用', exact: true })
          .click({ timeout: 5000 });
      }
      const addText = page.getByRole('button', { name: '台詞を追加' });
      await addText.waitFor({ timeout: 5000 });
      await addText.click({ timeout: 5000 });
      await page.waitForSelector('#draft[data-dirty]', { timeout: 3000 });
      await page.getByRole('button', { name: 'Designで詳細編集' }).click();
      await page.getByRole('button', { name: '漫画ワークスペース' }).click();
      await page.waitForSelector('#surface [data-workspace="manga"]');
      await page.screenshot({ path: join(output, '../design-owner.png') });
      await page.setViewportSize({ width: 390, height: 850 });
      await page.waitForSelector('#surface .ep-right', { state: 'hidden' });
      assert.ok(
        await page.evaluate(
          () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
        ),
      );
      await page.screenshot({ path: join(output, '../design-mobile.png') });
      await page.setViewportSize({ width: 1200, height: 820 });
      await page.click('#save');
      await page.waitForFunction(
        () => globalThis.document.querySelector('#title').textContent.includes('版 3'),
        undefined,
        { timeout: 6000 },
      );
      const pageThree = await rpc('read', art);
      assert.equal(pageThree.version.content.schemaVersion, 4);
      assert.equal(pageThree.version.content.pagination.pages[0].division, undefined);
      assert.ok(pageThree.version.content.elements.some((e) => e.panelGeometry));
      assert.ok(pageThree.version.content.elements.some((e) => e.text === '台詞'));
      await page.click('#undo');
      await page.waitForFunction(() =>
        globalThis.document.querySelector('#title').textContent.includes('版 4'),
      );
      assert.equal((await rpc('read', art)).version.contentHash, pageTwo.version.contentHash);
      const clip = await complete('create', { kind: 'animation', requestId: randomUUID() });
      const motion = { artifactId: clip.artifactId };
      const frames = await rpc('read', motion);
      const composition = frames.version.content.compositions[0];
      await open(frames.openEditor);
      const slider = page.getByRole('slider', { name: 'フレームを選択' });
      const frame = page.getByAltText('アニメーションの選択フレーム');
      const firstFrame = await frame.getAttribute('src');
      await slider.press('End');
      assert.notEqual(await frame.getAttribute('src'), firstFrame);
      assert.equal(await page.isVisible('#edit'), false);
      await open(frames.editEditor);
      await page.waitForSelector('#surface .animation2');
      for (const label of ['Add Animation image', 'Add Animation font']) {
        assert.equal(await page.getByLabel(label, { exact: true }).count(), 0);
      }
      assert.equal(
        await page
          .getByRole('button', { name: 'Add public input', exact: true, includeHidden: true })
          .count(),
        0,
      );
      await page.getByRole('button', { name: 'Add text', exact: true }).click({ timeout: 5000 });
      await page.waitForSelector('#draft[data-dirty]', { timeout: 3000 });
      await page.screenshot({ path: join(output, '../motion-owner.png') });
      await page.click('#save');
      await page.waitForSelector('#undo', { timeout: 8000 });
      const edited = await rpc('read', motion);
      assert.equal(edited.display.label, '版 2');
      assert.equal(
        edited.version.content.compositions[0].layers.length,
        composition.layers.length + 1,
      );
      await page.click('#undo');
      await page.waitForFunction(() =>
        globalThis.document.querySelector('#title').textContent.includes('版 3'),
      );
      assert.equal((await rpc('read', motion)).version.contentHash, frames.version.contentHash);
      const plant = await complete('create', { kind: 'factory', requestId: randomUUID() });
      const line = { artifactId: plant.artifactId };
      const layout = await rpc('read', line);
      await open(layout.openEditor);
      await page.getByRole('img', { name: '生産ラインの配置' }).first().waitFor({ timeout: 5000 });
      assert.equal(await page.getByRole('button', { name: 'Run', exact: true }).count(), 0);
      await open(layout.editEditor);
      await page.getByLabel('Seed', { exact: true }).waitFor();
      assert.equal(await page.getByTestId('fac-control').count(), 0);
      assert.equal(
        await page
          .getByRole('button', { name: 'Add PLC', exact: true, includeHidden: true })
          .count(),
        0,
      );
      await page.getByRole('button', { name: 'Run', exact: true }).click({ timeout: 5000 });
      await page
        .locator('.fac-status')
        .filter({ hasText: /Result: [1-9]/ })
        .waitFor({ timeout: 12000 });
      await page.getByRole('tab', { name: '3D', exact: true }).click();
      await page.waitForSelector('.fac-3d-canvas canvas, .fac-3d-status', { timeout: 6000 });
      assert.equal(await page.getByRole('button', { name: 'Record video' }).isDisabled(), true);
      const time = page.getByTestId('fac-replay-time');
      const startTime = await time.textContent();
      await page.getByLabel('Replay time (s)', { exact: true }).press('ArrowRight');
      assert.notEqual(await time.textContent(), startTime);
      await page.screenshot({ path: join(output, '../factory-3d.png') });
      await page.getByRole('tab', { name: 'Plan', exact: true }).click();
      const seed = page.getByLabel('Seed', { exact: true });
      await seed.fill('42', { timeout: 5000 });
      await seed.press('Tab');
      await page.waitForSelector('#draft[data-dirty]', { timeout: 3000 });
      await page.click('#save');
      await page.waitForSelector('#undo', { timeout: 9000 });
      assert.equal((await rpc('read', line)).version.content.run.seed, 42);
      await page.click('#undo');
      await page.waitForFunction(() =>
        globalThis.document.querySelector('#title').textContent.includes('版 3'),
      );
      assert.equal((await rpc('read', line)).version.contentHash, layout.version.contentHash);
      const hundred = {
        ...docRef,
        versionId: (await rpc('read', docRef)).version.versionId,
        requestId: randomUUID(),
        summary: '100 paragraphs',
        operations: Array.from({ length: 100 }, (_, i) => ({
          id: 'block.insert',
          version: '1.0.0',
          input: { id: 'paragraph-' + i, type: 'paragraph', text: 'Paragraph ' + i },
        })),
      };
      const maxProposal = await rpc('prepare', hundred);
      assert.ok(maxProposal.proposalId);
      const jobCount = tasks.length;
      const plain = await clientFor(main.access_token);
      assert.equal(
        (
          await plain.callTool({
            name: 'prepare',
            arguments: {
              ...hundred,
              requestId: randomUUID(),
              operations: [...hundred.operations, hundred.operations[0]],
            },
          })
        ).isError,
        true,
      );
      assert.equal(tasks.length, jobCount);
      await open((await rpc('read', { artifactId })).editEditor);
      await page.waitForSelector('#surface .slide-surface');
      const own = await rpc('create', { kind: 'document', requestId: randomUUID() });
      const ref = { artifactId: own.artifactId };
      const firstView = await rpc('read', ref);
      const alternative = await rpc('prepare', {
        ...ref,
        versionId: own.versionId,
        requestId: randomUUID(),
        summary: 'Other title',
        operations: [
          {
            id: 'text.replace',
            version: '1.0.0',
            input: {
              segment: firstView.version.content.blocks[0].id,
              start: 0,
              end: 8,
              expected: 'Untitled',
              text: 'Alternative',
            },
          },
        ],
      });
      const state = await rpc('status', { ...ref, proposalId: alternative.proposalId });
      await open(state.editEditor);
      const input = page.locator('#surface .ProseMirror').first();
      await input.waitFor();
      assert.ok(await page.isVisible('#latest'));
      const mobile = async (width) => {
        await page.setViewportSize({ width, height: 850 });
        assert.ok(
          await page.evaluate(
            () => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth,
          ),
        );
        await page.screenshot({ path: join(output, '../editor-' + width + '.png') });
      };
      await mobile(1200);
      await page.setViewportSize({ width: 390, height: 850 });
      await page.waitForSelector('#surface .ep-right', { state: 'hidden' });
      await mobile(390);
      // A click in the middle of the mobile editor can land in another block.
      // Pin the actual heading before typing and check each handoff to storage.
      const heading = input.locator('h1').first();
      const first = firstView.version.content.blocks[0];
      assert.equal(await heading.getAttribute('data-block-id'), first.id);
      await heading.click();
      await page.keyboard.press('Control+Home');
      await page.keyboard.insertText(hostile);
      assert.equal(await heading.textContent(), hostile + first.text);
      await page.waitForSelector('#draft[data-dirty]');
      assert.equal(await page.evaluate(() => globalThis.pwned), undefined);
      let validDraft;
      // Keep the native session on a refused write. Cross the real job limit
      // with an oversized version of this operation at the transport boundary.
      await page.route(
        web + '/human/save',
        async (route) => {
          const body = route.request().postDataJSON();
          validDraft = globalThis.structuredClone(body);
          body.operations[0].input.value[0].text = 'x'.repeat(1024 * 1024);
          const refused = await send(web + '/human/save', {
            method: 'POST',
            headers: sessionHeaders,
            body: JSON.stringify(body),
          });
          assert.equal(refused.status, 413);
          await route.fulfill({
            status: refused.status,
            contentType: 'application/json',
            body: await refused.text(),
          });
        },
        { times: 1 },
      );
      await page.click('#save');
      await page.waitForSelector('#error');
      assert.match(await page.textContent('#error'), /下書き/);
      assert.ok((await input.textContent()).includes(hostile));
      assert.equal((await rpc('read', ref)).display.number, 1);
      // Send the native operations under otherwise valid credentials and proofs.
      const submit = async (action, data) =>
        send(web + '/human/' + action, {
          method: 'POST',
          headers: sessionHeaders,
          body: JSON.stringify(data),
        });
      const proposalTicket = new URL(state.editor).hash.slice(1);
      const review = await (await submit('view', { ticket: proposalTicket })).json();
      assert.ok(review.proof);
      const wrongTicket = await submit('save', {
        ...validDraft,
        requestId: randomUUID(),
        ticket: proposalTicket,
        proof: review.proof,
      });
      assert.equal(wrongTicket.status, 403);
      assert.equal((await wrongTicket.json()).error, 'editor-link-required');
      assert.equal(validDraft.operations[0].input.value[0].text, hostile + first.text);
      assert.notEqual(firstView.version.contentHash, validDraft.resultHash);
      const mismatch = await submit('save', {
        ...validDraft,
        requestId: randomUUID(),
        resultHash: firstView.version.contentHash,
      });
      assert.equal(mismatch.status, 409);
      assert.equal((await mismatch.json()).error, 'result-changed');
      assert.equal((await rpc('read', ref)).version.versionId, firstView.version.versionId);
      const savedRequest = page.waitForRequest(web + '/human/save');
      await page.click('#save');
      const req = await savedRequest;
      await page.waitForSelector('#undo');
      const latest = await rpc('read', ref);
      assert.equal(latest.display.label, '版 2');
      assert.deepEqual(req.postDataJSON().operations, validDraft.operations);
      assert.equal(latest.version.contentHash, validDraft.resultHash);
      assert.equal(latest.version.content.blocks[0].text, hostile + first.text);
      assert.equal(
        (await rpc('status', { ...ref, proposalId: alternative.proposalId })).status,
        'stale',
      );
      const staleSave = await send(web + '/human/save', {
        method: 'POST',
        headers: sessionHeaders,
        body: JSON.stringify({ ...req.postDataJSON(), requestId: randomUUID() }),
      });
      assert.equal(staleSave.status, 409);
      assert.equal((await staleSave.json()).error, 'stale-source');
      await page.click('#undo');
      await page.waitForSelector('#undo', { state: 'hidden' });
      await page.waitForFunction(() =>
        globalThis.document.querySelector('#title').textContent.includes('版 3'),
      );
      assert.equal((await rpc('read', ref)).version.contentHash, firstView.version.contentHash);
      const second = await register();
      const other = await exchange(await issue(second, false));
      assert.ok(!other.refresh_token);
      await checkBinding(send, resource, sessionId, main.access_token, true);
      await checkBinding(
        send,
        resource,
        (sessionId[0] === '0' ? '1' : '0') + sessionId.slice(1),
        main.access_token,
        false,
      );
      await checkBinding(send, resource, sessionId, other.access_token, false);
      await (
        await connect(other.access_token)
      )('read', { artifactId }, true);
      const denied = async (token) =>
        assert.equal(
          (await send(resource, { method: 'POST', headers: { Authorization: 'Bearer ' + token } }))
            .status,
          401,
        );
      const code = await issue(person, true, docRef.artifactId);
      const prior = await exchange(code);
      await checkBinding(send, resource, sessionId, prior.access_token, false);
      await checkOtherGrant(
        (caps) => clientFor(prior.access_token, caps),
        {
          ...docRef,
          proposalId: change.proposalId,
        },
        maxProposal.proposalId,
      );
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
      await checkBinding(send, resource, sessionId, next.access_token, 401);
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
      assert.deepEqual(
        [...replayed].sort(),
        [auth + '/complete', auth + '/consent', web + '/redeem'].sort(),
      );
      assert.deepEqual(errors, []);
    },
  );

async function mailbox(t, execute) {
  const { mf, db, send, tasks } = await setup(t, true, execute);
  const worker = await mf.getWorker('auth');
  const tick = async () => {
    const result = await worker.scheduled({ cron: '* * * * *' });
    assert.equal(result.outcome, 'ok');
  };
  const post = (op, generation = null, attempt = null) =>
    db
      .prepare('INSERT INTO slot_command(op,generation,attempt) VALUES(?,?,?)')
      .bind(op, generation, attempt)
      .run();
  async function command(...args) {
    await post(...args);
    await tick();
    return JSON.parse(
      await db.prepare('SELECT reply FROM slot_command ORDER BY seq DESC LIMIT 1').first('reply'),
    );
  }
  const slots = await mf.getDurableObjectNamespace('SLOTS', 'auth');
  const submit = () =>
    slots.get(slots.idFromName('oep-jobs-v1')).fetch('https://internal.invalid/', {
      method: 'POST',
      body: JSON.stringify({
        owner: 'one',
        actor: 'agent/test',
        requestId: randomUUID(),
        job: { kind: 'slide', task: 'create', actor: 'agent/test' },
      }),
    });
  return { db, send, tasks, post, tick, command, submit };
}

test('abandon refuses unsafe releases and only frees the selected owner without refunding reservations', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.UTC(2026, 11, 14) });
  const db = storage();
  const job = (owner) => ({ owner, attempt: randomUUID(), at: Date.now(), action: 'create' });
  const one = job('one'),
    two = job('two');
  const { attempt } = one;
  await reserve(db, limits(), one);
  await reserve(db, limits(), two);
  await claim(db, attempt);
  await assert.rejects(settle(db, one, undefined), /execution-unconfirmed/);
  const original = db.get('result:' + attempt);
  const budgets = () =>
    Object.keys(limits()).map((group) =>
      db.get(
        [
          'budget',
          group,
          group.startsWith('person') ? one.owner : '*',
          group.endsWith('Day') ? '2026-12-14' : '2026-12',
        ].join(':'),
      ),
    );
  const reserved = budgets();
  assert.ok(reserved.every((b) => b.wallMs > 0 && b.storageBytes > 0));
  let seq = 0;
  const stopped = { running: false, inspect: async () => null };
  const jobStorage = { kv: { put: () => {} } };
  const inspect = (machine) => (id, stopOnly) => inspectJob(machine, jobStorage, id, stopOnly);
  async function refused(reason, generation, id = attempt, probe = inspect(stopped)) {
    const before = db.get('active');
    const reply = await maintain(db, { op: 'abandon', attempt: id, generation, seq: ++seq }, probe);
    assert.equal(reply.result, 'refused');
    assert.equal(reply.reason, reason);
    assert.deepEqual(db.get('active'), before);
    assert.equal(db.get('recovery:' + id), undefined);
  }
  await refused('not-paused', 1);
  const { pause } = await maintain(db, { op: 'pause', seq: ++seq });
  await refused('wrong-generation', pause + 1);
  await refused('unknown-attempt', pause, randomUUID());
  await refused('not-unconfirmed', pause, two.attempt);
  await claim(db, two.attempt);
  await refused('not-unconfirmed', pause, two.attempt);
  await refused('stop-unconfirmed', pause, attempt, async () => ({
    attempt: two.attempt,
    stopped: true,
    launchBlocked: true,
  }));
  await refused('stop-unconfirmed', pause, attempt, async () => ({
    attempt,
    stopped: false,
    launchBlocked: true,
  }));
  await refused('stop-unconfirmed', pause, attempt, async () => ({ attempt, stopped: true }));
  for (const machine of [
    { ...stopped, running: true },
    { ...stopped, inspect: async () => ({}) },
    { ...stopped, inspect: () => new Promise(() => {}) },
    {
      ...stopped,
      async inspect() {
        this.running = true;
        return null;
      },
    },
  ]) {
    const pending = refused('stop-unconfirmed', pause, attempt, inspect(machine));
    await new Promise((resolve) => globalThis.setImmediate(resolve));
    t.mock.timers.tick(30000);
    await pending;
  }
  // The pause must still hold when the transaction commits, even with valid proof.
  await refused('not-paused', pause, attempt, async () => {
    await db.transaction((tx) => tx.put('pause', null));
    return { attempt, stopped: true, launchBlocked: true };
  });
  const { pause: generation } = await maintain(db, { op: 'pause', seq: ++seq });
  const cmd = { op: 'abandon', attempt, generation, seq: ++seq };
  const reply = await maintain(db, cmd, inspect(stopped));
  assert.equal(reply.result, 'abandoned');
  assert.deepEqual(reply.active, [{ attempt: two.attempt, claimed: true }]);
  const audit = { by: 'operator', reason: 'abandoned-unmeasured', at: Date.now(), generation };
  assert.deepEqual(db.get('recovery:' + attempt), audit);
  t.mock.timers.tick(1000);
  assert.deepEqual(await maintain(db, cmd), reply);
  const repeat = await maintain(db, { ...cmd, seq: ++seq });
  assert.equal(repeat.result, 'refused');
  assert.equal(repeat.reason, 'already-released');
  const after = await maintain(db, { ...cmd, op: 'reconcile', seq: ++seq });
  assert.equal(after.result, 'released');
  assert.deepEqual(db.get('recovery:' + attempt), audit);
  assert.deepEqual(db.get('result:' + attempt), original);
  assert.deepEqual(budgets(), reserved);
  await maintain(db, { op: 'resume', generation, seq: ++seq });
  await assert.rejects(reserve(db, limits(), job('two')), /concurrency/);
  await reserve(db, limits(), job('one'));
});

test('operator mailbox can abandon an unmeasured Job without changing its D1 storage hold', async (t) => {
  const { db, post, command, submit } = await mailbox(
    t,
    async () => new Response(null, { status: 503 }),
  );
  assert.equal((await submit()).status, 503);
  const { pause, active } = await command('pause');
  const [{ attempt }] = active;
  await assert.rejects(post('abandon', pause), /CHECK/);
  await assert.rejects(post('abandon', null, attempt), /CHECK/);
  const hold = () => db.prepare('SELECT * FROM storage_hold WHERE attempt=?').bind(attempt).first();
  const before = await hold();
  assert.equal(before.state, 'reserved');
  assert.equal((await command('reconcile', pause, attempt)).result, 'unconfirmed');
  assert.equal((await command('abandon', pause, attempt)).result, 'abandoned');
  assert.deepEqual(await hold(), before);
  assert.equal((await command('reconcile', pause, attempt)).result, 'released');
  assert.equal((await command('abandon', pause, attempt)).reason, 'already-released');
  assert.deepEqual((await command('status')).active, []);
});

test('operator mailbox drains SLOTS and recovers a stopped job with a lost destroy acknowledgement exactly once', async (t) => {
  const { send, tasks, post, tick, command, submit } = await mailbox(t, async () =>
    Response.json(
      {
        cpuUs: 1000,
        processingMs: 1,
        peakKiB: 1000,
        outputBytes: 14,
        data: { ok: true },
      },
      { headers: { 'x-test-destroy': 'lost' } },
    ),
  );
  assert.equal((await send(auth + '/maintenance', { method: 'POST', body: '{}' })).status, 403);
  await tick();
  assert.equal((await submit()).status, 503);
  assert.equal((await submit()).status, 429);
  await post('pause');
  await assert.rejects(post('status'), /UNIQUE/);
  await tick();
  const { active, pause } = await command('status');
  assert.ok(pause);
  assert.equal(active.length, 1);
  assert.equal(active[0].claimed, true);
  const id = active[0].attempt;
  assert.equal((await submit()).status, 503);
  assert.equal((await command('reconcile', pause + 1, id)).result, 'refused');
  const recovered = await command('reconcile', pause, id);
  assert.equal(recovered.result, 'stopped');
  assert.equal(recovered.active.length, 0);
  assert.equal((await command('reconcile', pause, id)).result, 'refused');
  assert.equal((await command('resume', pause + 1)).result, 'refused');
  assert.equal((await submit()).status, 503);
  assert.equal((await command('resume', pause)).result, 'resumed');
  assert.deepEqual(tasks, ['create']);
  assert.equal((await submit()).status, 503);
  assert.deepEqual(tasks, ['create', 'create']);
});

test('large bodies and binary assets use owner-scoped R2 references, atomic charges and orphan-only collection', async (t) => {
  const { mf, db } = await setup(t, false);
  const bucket = await mf.getR2Bucket('BODIES', 'auth');
  const { bodies, collect } = await import('./bodies.mjs');
  const { hold } = await import('./jobs/accounting.mjs');
  const { publish } = await import('../publication.mjs');
  const owner = random(),
    grant = random(),
    attempt = random(),
    artifact = random();
  const body = bodies({ BODIES: bucket, DB: db }, owner, (parts) => hash(JSON.stringify(parts)));
  const content = {
    large: 'x'.repeat(1300000),
    blocks: [
      'data:text/plain;base64,hello',
      'data:text/plain;base64,',
      'data:image/png;base64,QQ',
      'data:image/png;base64,QQ== ',
    ].map((text) => ({ text })),
    image: 'data:image/png;base64,AQID',
  };
  const plan = {
    user: {
      id: grant,
      owner,
      role: 'agent',
      identityEpoch: 1,
      productEpoch: 1,
      expires: Date.now() + 300000,
      create: true,
    },
    id: artifact,
    action: 'create',
    revision: 0,
    expected: [],
    request: random(),
    writes: [
      { id: 'v', collection: 'version', body: JSON.stringify({ artifactId: artifact, content }) },
    ],
  };
  const upload = body.plan(plan);
  await db.batch([
    db.prepare('INSERT INTO identity VALUES(?,1)').bind(owner),
    db.prepare("INSERT INTO entitlement VALUES(?,'oep',1,1)").bind(owner),
    db.prepare("INSERT INTO access_grant VALUES(?,?,'oep',1)").bind(grant, owner),
  ]);
  const quota = {
    ceiling: 2097152,
    capacity: {
      globalDay: 4194304,
      globalMonth: 4194304,
      personDay: 3500000,
      personMonth: 4194304,
    },
  };
  const rec = { owner, attempt, at: Date.now() };
  await hold(db, rec, quota);
  await assert.rejects(hold(db, { ...rec, attempt: random() }, quota), /storage/);
  await upload();
  plan.usage = { attempt, storageBytes: plan.storedBytes };
  assert.ok((await publish(db, owner, plan)).saved);
  const data = await db
    .prepare('SELECT body FROM host_entry WHERE owner=?')
    .bind(owner)
    .first('body');
  assert.ok(data.length < 300 && !data.includes('image') && !data.includes('content":'));
  const metadata = JSON.parse(data);
  const loaded = await body.load(metadata);
  assert.ok(loaded.content.large === content.large && loaded.content.image === content.image);
  assert.deepEqual(loaded.content.blocks, content.blocks);
  assert.equal((await bucket.list()).objects.length, 2);
  const json = await bucket.get(plan.objects.find((n) => n.endsWith(metadata.bodyRef.hash)));
  assert.ok(!(await json.text()).includes('AQID'));
  assert.equal(
    await db
      .prepare('SELECT charged FROM storage_hold WHERE attempt=?')
      .bind(attempt)
      .first('charged'),
    plan.storedBytes,
  );
  const racing = random();
  await hold(db, { ...rec, attempt: racing }, quota);
  await assert.rejects(bodies({ BODIES: bucket }, 'other').load(metadata), /invalid-body/);
  const delayed = {
    ...plan,
    id: random(),
    revision: 1,
    request: random(),
    writes: [{ collection: 'version', id: 'orphan', body: JSON.stringify({ content: 'unused' }) }],
  };
  await body.plan(delayed)();
  delayed.usage = { attempt: racing, storageBytes: delayed.storedBytes };
  await collect(db, bucket);
  assert.equal((await bucket.list()).objects.length, 3);
  await db.prepare('UPDATE body_object SET touched=unixepoch()-604801').run();
  // Pause collection after the claim but before R2 deletion. A late
  // publication must neither revive the object nor settle its reservation.
  let checked = false;
  await collect(db, {
    async delete(name) {
      assert.equal(name, delayed.objects[0]);
      assert.deepEqual(await publish(db, owner, delayed), { saved: false });
      assert.equal(
        await db.prepare('SELECT state FROM body_object WHERE name=?').bind(name).first('state'),
        'deleting',
      );
      assert.equal(
        await db
          .prepare('SELECT state FROM storage_hold WHERE attempt=?')
          .bind(racing)
          .first('state'),
        'reserved',
      );
      assert.equal(await db.prepare("SELECT 1 FROM host_entry WHERE id='orphan'").first(), null);
      assert.ok(await bucket.head(name));
      checked = true;
      await bucket.delete(name);
    },
  });
  assert.ok(checked);
  assert.equal((await bucket.list()).objects.length, 2);
  await bucket.put(plan.objects[0], new Uint8Array([3, 2, 1]));
  await assert.rejects(body.load(metadata), /invalid-body/);
});
