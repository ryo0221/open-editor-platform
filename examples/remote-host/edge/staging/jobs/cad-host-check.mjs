// Offline integration only. The browser driver observes the actual Worker
// independently of the web request. Never accept a client-supplied mesh.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { z } from 'zod';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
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
import { check } from '../../../failure.mjs';
import { hostRuntime } from '../../../host-runtime.mjs';
import { web } from '../../../protocol.mjs';
import { openStore } from '../../../store.mjs';
import { streamEndpoint } from '../../../stream.mjs';
import { catalog } from '../../../templates.mjs';
import { checkNative } from './cad-browser-check.mjs';
import { plateFixture } from './cad-plate-fixture.mjs';
import { cadReview } from './cad-review.mjs';
import { buildShapeEvaluator, meteredCadJobs } from './cad-shape-local.mjs';
import { budget } from './limits.mjs';
import { limits, storage } from './testing.mjs';

const origin = 'https://cad.test';
const kind = 'cad';
const kernel = profileOf(cadCspBuild);
const reviewKey = distributionKey(cadCspBuild);
const ticketOf = (link) => new URL(link).hash.slice(1);

async function connect(t, store, author, call) {
  const resource = origin + '/mcp';
  const token = randomUUID();
  const endpoint = streamEndpoint({
    resource,
    sign: store.sign,
    withWeb: true,
    verify: async (request) =>
      request.token === token ? globalThis.structuredClone(author) : null,
    tools: () => new Set(['catalog', 'create', 'read', 'prepare', 'status', 'history']),
    async dispatch(reader, name, args, signal) {
      const result = await call({ role: 'agent', token: reader.id, signal }, name, args);
      if (name === 'create') author.scope.push(result.artifactId);
      return result;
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
  const store = openStore(':memory:', randomBytes(32));
  t.after(() => store.close());
  const human = { role: 'human', token: randomUUID() };
  const owner = { id: 'owner', owner: 'owner', scope: '*' };
  const author = {
    id: randomUUID(),
    owner: owner.id,
    create: true,
    scope: [],
    expires: Date.now() + 300000,
  };
  let active = true;
  function authorize(role, token) {
    if (role === 'human' && token === human.token) return owner;
    check(active && role === 'agent' && token === author.id, 'forbidden', 403);
    return author;
  }
  authorize.scopedCreate = true;
  authorize.active = (matches) => active && matches(author);
  const observed = new Map();
  const ledger = storage();
  const shape = await buildShapeEvaluator(dir, process.env.CAD_CSP_DIST);
  let cancelOnCompletion;
  const shapeAttempts = [];
  const fixture = {
    ...cadReview({
      observed: (context) => observed.get(store.sign(context)),
      evaluate: (...args) => jobs.evaluate(...args),
    }),
    starter: 'plate',
  };
  const entries = [...catalog, fixture];
  // Even the cancelled acceptance reserves a full model attempt. Provision
  // that extra attempt only for this scenario, retaining the time ceilings.
  const caps = limits();
  for (const cap of Object.values(caps)) cap.storageBytes += budget(kind, entries).bytes;
  const jobs = meteredCadJobs({
    storage: ledger,
    limits: caps,
    entries,
    async shape(document) {
      const [{ attempt }] = ledger.get('active');
      shapeAttempts.push(ledger.get('attempt:' + attempt));
      const report = await shape(document);
      cancelOnCompletion?.abort();
      return report;
    },
  });
  const { isolated } = jobs;
  const options = {
    origin,
    store,
    authorize,
    sdk,
    inputs,
    isolated,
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
  const normal = hostRuntime(options);
  assert.ok(!(await normal(human, 'catalog', {})).kinds.includes(kind));
  const call = hostRuntime({ ...options, entries });
  const invoke = await connect(t, store, author, call);
  assert.equal((await invoke('catalog', { kind })).jobClass, 'heavy');
  const { artifactId, versionId } = await invoke('create', { kind, requestId: randomUUID() });
  const base = { artifactId, versionId };
  const { proposalId } = await invoke('prepare', {
    ...base,
    requestId: randomUUID(),
    summary: 'Width 100 mm',
    operations: [
      {
        id: 'cad.edits',
        version: '1.0.0',
        input: { edits: JSON.stringify([{ type: 'setParameter', parameterId: 'W', value: 100 }]) },
      },
    ],
  });
  const status = await invoke('status', { artifactId, proposalId });
  const ticket = ticketOf(status.editor);
  const view = await call(human, 'view', { ticket });
  assert.equal(view.review.status, 'pending');
  assert.equal(view.content.parameters[0].value, 80);
  assert.equal(view.preview.parameters[0].value, 100);
  const accept = { ticket, proof: view.proof, versionId, requestId: randomUUID() };
  // The same signed ticket can reach a Host where this kind is no longer enabled.
  await assert.rejects(normal(human, 'accept', accept), {
    message: 'unsupported-template',
    status: 400,
  });
  const switched = hostRuntime({
    ...options,
    entries: [{ ...fixture, reviewKey: 'another-build' }],
  });
  await assert.rejects(switched(human, 'accept', accept), /review-required/);
  await assert.rejects(call(human, 'accept', accept), /unverified-result/);
  active = false;
  await assert.rejects(call(human, 'accept', accept), /not-pending/);
  active = true;
  assert.equal((await invoke('read', { artifactId })).version.versionId, versionId);
  let accepted, saved;
  let acceptedDigest;
  const observe = async (action, versionId, content, geometryDigest) => {
    const key = store.sign({
      owner: owner.owner,
      actor: 'human/' + owner.id,
      action,
      artifactId,
      versionId,
      contentHash: await contentHash(content),
      reviewKey,
    });
    observed.set(key, { modelHash: model.cadContentHash(content), geometryDigest });
  };
  const editTicket = ticketOf(status.editEditor);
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
      await observe(action, versionId, content, 'sha256:' + '0'.repeat(64));
      await assert.rejects(call(human, action, accept), /unverified-result/);
      // A late cancellation must discard the worker's reply before the
      // mismatched review can be reported or the commit guard runs.
      cancelOnCompletion = new globalThis.AbortController();
      const cancelled = { ...accept, requestId: randomUUID() };
      await assert.rejects(
        call({ ...human, signal: cancelOnCompletion.signal }, action, cancelled),
        /cancelled/,
      );
      cancelOnCompletion = undefined;
      const last = shapeAttempts.at(-1);
      assert.equal(last.requestId, cancelled.requestId);
      assert.equal(last.action, 'geometry');
      assert.ok(ledger.get('result:' + last.attempt).measurement.cpuUs > 0);
      assert.deepEqual(ledger.get('active'), []);
      assert.equal((await invoke('read', { artifactId })).version.versionId, versionId);
    }
    await observe(
      action,
      action === 'accept' ? versionId : accepted.versionId,
      content,
      result.evaluation.geometryDigest,
    );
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
    const beforeSave = ledger.attempts();
    saved = await submit(save);
    assert.equal(ledger.attempts() - beforeSave, 2);
    assert.equal(shapeAttempts.at(-1).requestId, save.requestId);
    const attempts = ledger.attempts();
    assert.ok(attempts > 0);
    assert.deepEqual(await submit(save), saved);
    assert.equal(ledger.attempts(), attempts);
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
  await checkNative(t, { content: view.preview, kernel, ...files, review });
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
  await observe('undo', saved.versionId, view.preview, acceptedDigest);
  const restored = await call(human, 'undo', undo);
  assert.deepEqual((await invoke('read', { artifactId })).version.content, view.preview);
  assert.deepEqual(ledger.get('active'), []);
  assert.deepEqual(
    (await invoke('history', { artifactId })).items.map((v) => v.versionId),
    [restored.versionId, saved.versionId, accepted.versionId, versionId],
  );
});
