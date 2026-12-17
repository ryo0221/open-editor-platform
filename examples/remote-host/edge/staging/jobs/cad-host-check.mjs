// Offline integration only. The browser driver observes the actual Worker
// independently of the web request. Never accept a client-supplied mesh.
import { checkBodyPlan, checkStoredBodies, checkOrphan } from './cad-bodies-check.mjs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { z } from 'zod';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import test from 'node:test';
import { fileURLToPath, URL } from 'node:url';
import { readCandidate } from '../../../../../scripts/cad-kernel/build-csp.mjs';
import {
  cadCspBuild,
  distributionKey,
  profileOf,
} from '../../../../../scripts/cad-kernel/distribution.mjs';
import {
  createHeadless,
  contentHash,
  matchesPrepared,
} from '../../../../../work/remote-host/sdk/index.js';
import { cadSessionFixture } from './cad-session-fixture.mjs';
import { hostRuntime } from '../../../host-runtime.mjs';
import { web } from '../../../protocol.mjs';
import { streamEndpoint } from '../../../stream.mjs';
import { catalog } from '../../../templates.mjs';
import { checkNative } from './cad-browser-check.mjs';
import { plateFixture } from './cad-plate-fixture.mjs';
import { cadReview } from './cad-review.mjs';
import { buildShapeEvaluator, meteredCadJobs } from './cad-shape-local.mjs';
import { budget } from './limits.mjs';
import { limits } from './testing.mjs';
import { cadSlotsFixture } from './cad-slots-fixture.mjs';

const origin = 'https://cad.test';
const kind = 'cad';
const kernel = profileOf(cadCspBuild);
const reviewKey = distributionKey(cadCspBuild);
const ticketOf = (link) => new URL(link).hash.slice(1);

async function connect(t, { sign, token, verify }, dispatch) {
  const resource = 'https://mcp.example/mcp';
  const endpoint = streamEndpoint({
    resource,
    sign,
    verify,
    dispatch,
    withWeb: true,
    tools: (user) => {
      const tools = new Set(['catalog', 'read', 'status', 'history']);
      if (user.create) tools.add('create');
      if (user.prepare) tools.add('prepare');
      return tools;
    },
  });
  const client = new Client({ name: 'offline', version: '1' });
  t.after(() => client.close());
  await client.connect(
    new StreamableHTTPClientTransport(new URL(resource), {
      requestInit: { headers: { Authorization: 'Bearer ' + token } },
      fetch: (url, init) => endpoint(new globalThis.Request(url, init)),
    }),
  );
  assert.deepEqual((await client.listTools()).tools.map((x) => x.name).sort(), [
    'catalog',
    'create',
    'history',
    'prepare',
    'read',
    'status',
  ]);
  return async (name, args) => {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
}

test('owner dimension edits require distinct existing parameters and changed values', async (t) => {
  const { model } = await plateFixture(t);
  const plate = model.f02Plate();
  const edit = (parameterId, value) => ({
    id: 'owner.dimension',
    version: '1',
    input: { parameterId, value },
  });
  const width = edit('W', 100);
  const valid = model.applyDimensions(kind, plate, [width, edit('H', 60)]);
  assert.deepEqual(
    valid.parameters.slice(0, 2).map((p) => p.value),
    [100, 60],
  );
  for (const [reason, operations] of [
    ['unknown parameter', [edit('missing', 100)]],
    ['unchanged value', [edit('W', 80)]],
    ['duplicate parameter', [width, edit('W', 120)]],
    ['extra input key', [{ ...width, input: { ...width.input, name: 'Other' } }]],
  ]) {
    assert.throws(
      () => model.applyDimensions(kind, plate, operations),
      { message: 'not-writable' },
      reason,
    );
  }
  assert.deepEqual(plate, model.f02Plate());
});

test('offline MCP proposal, owner review, native dimension save and undo', async (t) => {
  assert.ok(process.env.CAD_CSP_DIST, 'Set CAD_CSP_DIST');
  const files = await readCandidate(
    process.env.CAD_CSP_DIST,
    cadCspBuild.jsSha256,
    cadCspBuild.wasmSha256,
  );
  const { model, dir } = await plateFixture(t);
  const inputs = { kernel, timeZone: 'UTC' };
  const sdk = await createHeadless(inputs);
  const sessions = await cadSessionFixture(t, origin);
  const shape = await buildShapeEvaluator(dir, process.env.CAD_CSP_DIST);
  let cancelOnCompletion;
  const shapeAttempts = [];
  const fixture = {
    ...cadReview({
      records: sessions.records,
      evaluate: (...args) => jobs.evaluate(...args),
    }),
    starter: 'plate',
  };
  const entries = [...catalog, fixture];
  const slots = await cadSlotsFixture(t, limits(), { db: sessions.db });
  const jobs = meteredCadJobs({
    slots,
    entries,
    async shape(document) {
      const { active, attempts } = await slots.inspect();
      assert.equal(active.length, 1);
      assert.equal(active[0].claimed, true);
      shapeAttempts.push(attempts.find((row) => row.attempt === active[0].attempt));
      const report = await shape(document);
      cancelOnCompletion?.abort();
      return report;
    },
  });
  const options = {
    origin,
    sdk,
    inputs,
    contentHash,
    matchesPrepared,
    ownerEditor: true,
  };
  for (const entry of [
    { kind, jobClass: 'heavy' },
    { kind, jobClass: 'heavy', reviewKey },
    { ...fixture, jobClass: 'light' },
  ])
    assert.throws(
      () => hostRuntime({ ...options, entries: [entry] }),
      /invalid-review-configuration/,
    );
  let beforePublish;
  const expectedBytes = new Map();
  const storage = async () =>
    (
      await sessions.db
        .prepare(
          `SELECT h.attempt, h.state, h.charged, h.ceiling, e.bytes, e.revision, p.action
       FROM storage_hold h LEFT JOIN storage_event e USING(attempt,subject)
       LEFT JOIN host_event p USING(subject,revision) ORDER BY h.attempt`,
        )
        .all()
    ).results;
  const setup = (catalogEntries) =>
    sessions.host(
      inputs,
      (stage) => hostRuntime({ ...options, ...stage, entries: catalogEntries }),
      {
        jobs,
        slots,
        async beforePublish(plan) {
          expectedBytes.set(plan.usage.attempt, await checkBodyPlan(sessions, plan));
          return beforePublish?.(plan.action, plan.usage.attempt);
        },
      },
    );
  const normal = setup();
  const { post: call, login, dispatch } = setup(entries);
  const human = await login();
  const reader = await sessions.verify({
    resource: 'https://mcp.example/mcp',
    token: sessions.token,
  });
  assert.ok(!(await normal.dispatch(reader, 'catalog', {})).kinds.includes(kind));
  const invoke = await connect(t, sessions, dispatch);
  assert.equal((await invoke('catalog', { kind })).jobClass, 'heavy');
  const { artifactId, versionId } = await invoke('create', { kind, requestId: randomUUID() });
  const proposal = (base, width) => ({
    artifactId,
    versionId: base,
    requestId: randomUUID(),
    summary: 'Width ' + width + ' mm',
    operations: [
      {
        id: 'cad.edits',
        version: '1.0.0',
        input: {
          edits: JSON.stringify([{ type: 'setParameter', parameterId: 'W', value: width }]),
        },
      },
    ],
  });
  const { proposalId } = await invoke('prepare', proposal(versionId, 100));
  const status = await invoke('status', { artifactId, proposalId });
  const ticket = ticketOf(status.editor);
  await assert.rejects(call({ ...human, csrf: '' }, 'view', { ticket }), { status: 403 });
  await assert.rejects(call({ ...human, cookie: '' }, 'view', { ticket }), { status: 401 });
  const view = await call(human, 'view', { ticket });
  assert.equal(view.review.status, 'pending');
  assert.equal(view.content.parameters[0].value, 80);
  assert.equal(view.preview.parameters[0].value, 100);
  const accept = { ticket, proof: view.proof, versionId, requestId: randomUUID() };
  // The same signed ticket can reach a Host where this kind is no longer enabled.
  await assert.rejects(normal.post(human, 'accept', accept), {
    message: 'unsupported-template',
    status: 400,
  });
  const switched = setup([{ ...fixture, reviewKey: 'another-build' }]).post;
  await assert.rejects(switched(human, 'accept', accept), /review-required/);
  await assert.rejects(call(human, 'accept', accept), /unverified-result/);
  await sessions.delegate(false);
  await assert.rejects(call(human, 'accept', accept), /not-pending/);
  await sessions.delegate(true);
  assert.equal((await invoke('read', { artifactId })).version.versionId, versionId);
  let accepted, saved;
  let acceptedDigest;
  const observe = async (action, decision, content, geometryDigest) => {
    await sessions.confirm(action, decision, {
      contentHash: await contentHash(content),
      modelHash: model.cadContentHash(content),
      geometryDigest,
    });
  };
  const editTicket = ticketOf(status.editEditor);
  const recordCount = () =>
    sessions.db.prepare('SELECT count(*) AS n FROM cad_observation').first('n');
  await assert.rejects(
    call(human, 'accept', { ...accept, geometryDigest: 'sha256:' + '0'.repeat(64) }),
    /invalid-input/,
  );
  async function checkConfirmations(content, hash) {
    const action = 'accept';
    const { db, records, browser } = sessions;
    const { id, subject } = await db.prepare('SELECT id,subject FROM web_session').first();
    const measurement = {
      contentHash: await contentHash(content),
      modelHash: hash,
      geometryDigest: acceptedDigest,
    };
    const context = {
      owner: subject,
      actor: 'human/' + id,
      action,
      artifactId,
      versionId,
      contentHash: measurement.contentHash,
      reviewKey,
      proof: accept.proof,
      requestId: accept.requestId,
    };
    await t.test(
      'a different challenge cannot confirm a decision, and logout clears a pending record',
      async () => {
        const other = await login();
        const otherView = await call(other, 'view', { ticket });
        const decision = { ...accept, proof: otherView.proof };
        const first = await sessions.begin(action, decision, measurement);
        const second = await sessions.begin(
          action,
          { ...decision, requestId: randomUUID() },
          measurement,
        );
        const assertion = await browser.sign(first.request);
        await assert.rejects(second.finish(assertion));
        assert.equal(await recordCount(), 0);
        await first.finish(assertion);
        assert.equal(await recordCount(), 1);
        await call(other, 'exit', {});
        assert.equal(await recordCount(), 0);
        await assert.rejects(sessions.begin(action, decision, measurement), /access-changed/);
      },
    );
    await t.test(
      'a verified passkey assertion confirms one exact decision for one consumer',
      async () => {
        const pending = await sessions.begin(action, accept, measurement);
        assert.equal(await recordCount(), 0);
        const assertion = await browser.sign(pending.request);
        await pending.finish(assertion);
        await assert.rejects(pending.finish(assertion));
        for (const field of Object.keys(context)) {
          assert.equal(await records.take({ ...context, [field]: 'different' }), null, field);
        }
        const attempts = await Promise.all([records.take(context), records.take(context)]);
        assert.deepEqual(attempts.filter(Boolean), [
          { modelHash: hash, geometryDigest: acceptedDigest },
        ]);
        assert.equal(await recordCount(), 0);
      },
    );
    for (const consume of [false, true]) {
      const state = consume ? 'consumed' : 'pending';
      await t.test(
        `a late tab cannot replace or revive a decision after a newer one is ${state}`,
        async (t) => {
          const newer = { ...accept, requestId: randomUUID() };
          const newerContext = { ...context, requestId: newer.requestId };
          const old = await sessions.begin(action, accept, measurement);
          const { account } = sessions;
          const complete = account.complete;
          let newerConfirmed = false;
          // Pause A after the passkey revision commits but before its D1 insert.
          // B uses the new revision and the same authenticated session.
          t.mock.method(
            account,
            'complete',
            async (...args) => {
              const identity = await complete(...args);
              await sessions.confirm(action, newer, measurement);
              assert.equal(await records.pending(newerContext), true);
              if (consume) assert.equal((await records.take(newerContext)).modelHash, hash);
              newerConfirmed = true;
              return identity;
            },
            { times: 1 },
          );
          const assertion = await browser.sign(old.request);
          const error = await old.finish(assertion).catch((failure) => failure);
          assert.equal(newerConfirmed, true);
          assert.equal(await records.pending(newerContext), !consume);
          assert.equal(await records.take(context), null);
          if (!consume) assert.equal((await records.take(newerContext)).modelHash, hash);
          assert.equal(await records.take(newerContext), null);
          assert.equal(await recordCount(), 0);
          assert.equal(error?.message, 'access-changed');
          assert.equal(error.status, 403);
        },
      );
    }
    await t.test('confirmation detects replacement, tampering and loss of access', async () => {
      await sessions.confirm(action, { ...accept, requestId: 'another' }, measurement);
      await sessions.confirm(action, accept, measurement);
      assert.equal(await recordCount(), 1);
      assert.equal(await records.take({ ...context, requestId: 'another' }), null);
      await db
        .prepare('UPDATE cad_observation SET geometryDigest=?')
        .bind('sha256:' + '0'.repeat(64))
        .run();
      assert.equal(await records.take(context), null);
      assert.equal(await recordCount(), 0);
      await sessions.confirm(action, accept, measurement);
      const pending = await sessions.begin(action, accept, measurement);
      const assertion = await browser.sign(pending.request);
      await db.prepare('UPDATE entitlement SET enabled=0 WHERE subject=?').bind(subject).run();
      try {
        await assert.rejects(pending.finish(assertion), /access-changed/);
        assert.equal(await records.take(context), null);
      } finally {
        await db.prepare('UPDATE entitlement SET enabled=1 WHERE subject=?').bind(subject).run();
      }
    });
  }

  async function review(page, action) {
    const { content, results } = await page.evaluate(() => ({
      content: globalThis.partFixture.read(),
      results: globalThis.partFixture.inspect().results,
    }));
    const hash = model.cadContentHash(content);
    const result = results.find((r) => r.evaluation.contentHash === hash);
    const width = action === 'accept' ? 100 : 121;
    assert.equal(result.evaluation.status, 'ok');
    assert.equal(result.evaluation.buildHash, kernel.buildHash);
    assert.ok(result.triangles > 0);
    assert.ok(Math.abs(result.evaluation.bodies.plate.volumeMm3 - model.f02Volume(width)) < 1e-6);
    if (action === 'accept') {
      acceptedDigest = result.evaluation.geometryDigest;
      await checkConfirmations(content, hash);
      await observe(action, accept, content, 'sha256:' + '0'.repeat(64));
      await assert.rejects(call(human, action, accept), /unverified-result/);
      assert.equal(await recordCount(), 0);
      // A late cancellation must discard the worker's reply before the
      // mismatched review can be reported or the commit guard runs.
      cancelOnCompletion = new globalThis.AbortController();
      const cancelled = { ...accept, requestId: randomUUID() };
      await observe(action, cancelled, content, 'sha256:' + '0'.repeat(64));
      await assert.rejects(
        call({ ...human, signal: cancelOnCompletion.signal }, action, cancelled),
        /cancelled/,
      );
      cancelOnCompletion = undefined;
      assert.equal(await recordCount(), 0);
      const last = shapeAttempts.at(-1);
      assert.equal(last.requestId, cancelled.requestId);
      assert.equal(last.action, 'geometry');
      const { results, active } = await slots.inspect();
      assert.ok(results.find((row) => row.attempt === last.attempt).measurement.cpuUs > 0);
      assert.deepEqual(active, []);
      assert.equal((await invoke('read', { artifactId })).version.versionId, versionId);
    }
    const submit = async (args) => {
      // Intercept only this same-origin request in the offline test browser.
      // The owner session stays with the driver, outside the page.
      const url = origin + '/review/' + action;
      await page.route(
        url,
        async (route) => {
          const body = z.strictObject(web[action]).parse(route.request().postDataJSON());
          const response = await call(human, action, body);
          await route.fulfill({ json: response });
        },
        { times: 1 },
      );
      return page.evaluate(
        async ({ url, args }) => {
          const response = await globalThis.fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(args),
          });
          if (!response.ok) throw Error('review-failed');
          return response.json();
        },
        { url, args },
      );
    };
    if (action === 'accept') {
      assert.deepEqual(content, view.preview);
      await observe(action, accept, content, acceptedDigest);
      accepted = await submit(accept);
      return;
    }
    const editing = await call(human, 'view', { ticket: editTicket });
    assert.deepEqual(editing.content, view.preview);
    const save = z.strictObject(web.save).parse({
      ticket: editTicket,
      proof: editing.proof,
      versionId: accepted.versionId,
      requestId: randomUUID(),
      ...(await page.evaluate(() => globalThis.partFixture.changes())),
    });
    await assert.rejects(
      call(human, 'save', { ...save, resultHash: view.head.contentHash }),
      /result-changed/,
    );
    await assert.rejects(
      call(human, 'save', {
        ...save,
        operations: [
          {
            id: 'owner.field',
            version: '1',
            input: { field: 'kernelProfile', value: kernel },
          },
        ],
      }),
      /invalid-input/,
    );
    await observe(action, save, content, result.evaluation.geometryDigest);
    // The two rejected submissions above use the same request ID and
    // consume their own model reservations. Compare individual attempts.
    const beforeSave = new Set((await slots.inspect()).attempts.map((row) => row.attempt));
    saved = await submit(save);
    const afterSave = await slots.inspect();
    const charges = afterSave.attempts.filter((row) => !beforeSave.has(row.attempt));
    assert.deepEqual(charges.map((row) => row.action).sort(), ['geometry', 'save']);
    for (const row of charges) {
      assert.equal(row.requestId, save.requestId);
      assert.equal(row.charge.wallMs, 30000);
      assert.equal(
        row.charge.storageBytes,
        row.action === 'geometry' ? 0 : budget(kind, entries).bytes,
      );
      assert.equal(afterSave.results.find((r) => r.attempt === row.attempt).result, 'completed');
    }
    const holds = await storage();
    const modelAttempt = charges.find((row) => row.action === 'save').attempt;
    assert.equal(holds.find((row) => row.action === 'save').attempt, modelAttempt);
    // Restart the scheduler between the committed save and its replay.
    await slots.restart();
    assert.deepEqual(await submit(save), saved);
    assert.deepEqual(await slots.inspect(), afterSave);
    assert.deepEqual(await storage(), holds);
    await assert.rejects(call(human, action, { ...save, requestId: randomUUID() }), /stale-source/);
    assert.deepEqual((await invoke('read', { artifactId })).version.content, content);
    await page.getByRole('button', { name: 'Fit view' }).click();
    await page.locator('.cad-canvas').first().waitFor({ state: 'visible' });
    assert.ok(
      await page
        .locator('.cad-view-tools')
        .evaluate((bar) =>
          Array.from(bar.children).every((control) => control.scrollWidth <= control.clientWidth),
        ),
      'Narrow view controls must fit their labels',
    );
    await page.screenshot({
      path: fileURLToPath(new URL('../../../../../work/cad-owner-mobile.png', import.meta.url)),
    });
  }
  await checkNative(t, {
    content: view.preview,
    kernel,
    ...files,
    review,
    browser: sessions.browser,
  });
  const latest = await call(human, 'view', { ticket: editTicket });
  assert.equal(latest.undoVersion, accepted.versionId);
  // Undo targets the same immutable model verified on acceptance, now
  // against a different base. An earlier proof alone cannot authorize it.
  const undo = {
    ticket: editTicket,
    proof: latest.proof,
    versionId: saved.versionId,
    requestId: randomUUID(),
  };
  await assert.rejects(call(human, 'undo', undo), /unverified-result/);
  await observe('undo', undo, view.preview, acceptedDigest);
  // Revoke this session after the matching shape has been verified, just
  // before the guarded D1 batch. Neither the head nor its receipt can advance.
  beforePublish = async (action) => {
    assert.equal(action, 'undo');
    await call(human, 'exit', {});
  };
  const previousHolds = await storage();
  await assert.rejects(call(human, 'undo', undo), /access-or-version-changed/);
  const rollback = (await storage()).filter(
    (row) => !previousHolds.some((h) => h.attempt === row.attempt),
  );
  assert.equal(rollback.length, 1);
  assert.equal(rollback[0].state, 'reserved');
  assert.equal(rollback[0].charged, budget(kind, entries).bytes);
  assert.equal(rollback[0].revision, null);
  beforePublish = undefined;
  await assert.rejects(call(human, 'view', { ticket: editTicket }), { status: 401 });
  assert.equal((await invoke('read', { artifactId })).version.versionId, saved.versionId);
  const fresh = await login();
  const again = await call(fresh, 'view', { ticket: editTicket });
  assert.notEqual(again.proof, undo.proof);
  await assert.rejects(call(fresh, 'undo', undo), /review-required/);
  const retry = { ...undo, proof: again.proof };
  await observe('undo', retry, view.preview, acceptedDigest);
  const restored = await call(fresh, 'undo', retry);
  assert.equal(await recordCount(), 0);
  for (const sql of [
    'SELECT count(*) AS n FROM host_event',
    "SELECT count(*) AS n FROM host_entry WHERE collection='receipt'",
  ])
    assert.equal(await sessions.db.prepare(sql).first('n'), 5);
  const rows = await storage();
  const settled = rows
    .filter((row) => row.state === 'settled')
    .sort((a, b) => a.revision - b.revision);
  assert.deepEqual(
    settled.map((row) => row.action),
    ['create', 'prepare', 'accept', 'save', 'undo'],
  );
  for (const row of settled) {
    assert.equal(row.charged, expectedBytes.get(row.attempt));
    assert.equal(row.bytes, row.charged);
    assert.ok(row.charged > 0 && row.charged < row.ceiling);
  }
  assert.deepEqual(
    rows.find((row) => row.attempt === rollback[0].attempt),
    rollback[0],
  );
  const { attempts } = await slots.inspect();
  assert.deepEqual(
    rows.map((row) => row.attempt).sort(),
    attempts
      .filter((row) => row.action !== 'geometry')
      .map((row) => row.attempt)
      .sort(),
  );
  assert.deepEqual((await invoke('read', { artifactId })).version.content, view.preview);
  assert.deepEqual((await slots.inspect()).active, []);
  assert.deepEqual(
    (await invoke('history', { artifactId })).items.map((v) => v.versionId),
    [restored.versionId, saved.versionId, accepted.versionId, versionId],
  );

  await t.test(
    'owner rejection settles only the signed writes and replays without a new hold',
    async () => {
      const another = await invoke('prepare', proposal(restored.versionId, 120));
      const pending = await invoke('status', { artifactId, proposalId: another.proposalId });
      const ticket = ticketOf(pending.editor);
      const { proof } = await call(fresh, 'view', { ticket });
      const reject = { ticket, proof, versionId: restored.versionId, requestId: randomUUID() };
      const before = await slots.inspect();
      const decision = await call(fresh, 'reject', reject);
      assert.equal(decision.versionId, restored.versionId);
      const after = await slots.inspect();
      assert.deepEqual(after.results, before.results);
      assert.deepEqual(after.active, []);
      assert.equal(after.attempts.length, before.attempts.length + 1);
      const attempt = after.attempts.find((row) => row.requestId === reject.requestId);
      const storageBytes = expectedBytes.get(attempt.attempt);
      assert.deepEqual(attempt.charge, { wallMs: 0, storageBytes });
      const holds = await storage();
      const row = holds.find((h) => h.attempt === attempt.attempt);
      assert.equal(row.state, 'settled');
      assert.equal(row.action, 'reject');
      assert.equal(row.ceiling, storageBytes);
      assert.equal(row.charged, storageBytes);
      assert.deepEqual(await call(fresh, 'reject', reject), decision);
      assert.deepEqual(await storage(), holds);
      assert.deepEqual(await slots.inspect(), after);
    },
  );

  const agent = await sessions.verify({
    resource: 'https://mcp.example/mcp',
    token: sessions.token,
  });
  const read = () => dispatch(agent, 'read', { artifactId });
  await t.test(
    'CAD versions and proposals use signed references and reject changed or missing bodies',
    async () => {
      await checkStoredBodies(sessions, agent.owner, accepted.versionId, restored.versionId, read);
      assert.deepEqual((await read()).version.content, view.preview);
    },
  );
  await t.test(
    'revocation after R2 upload leaves only the unpublished proposal eligible for collection',
    async () => {
      const keys = new Set((await sessions.bucket.list()).objects.map((o) => o.key));
      const pending = proposal(restored.versionId, 115);
      let attempt;
      beforePublish = async (action, id) => {
        assert.equal(action, 'prepare');
        attempt = id;
        await sessions.delegate(false);
      };
      try {
        await assert.rejects(dispatch(agent, 'prepare', pending), /access-or-version-changed/);
      } finally {
        beforePublish = undefined;
        await sessions.delegate(true);
      }
      assert.ok(attempt);
      assert.equal(
        await sessions.db
          .prepare('SELECT revision FROM host_event WHERE request=?')
          .bind(pending.requestId)
          .first(),
        null,
      );
      await checkOrphan(sessions, attempt, keys);
      assert.deepEqual((await read()).version.content, view.preview);
    },
  );
});
