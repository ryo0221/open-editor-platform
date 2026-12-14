// End-to-end check against a loopback HTTPS endpoint, with a fresh database and CA.
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { setDefaultCACertificates } from 'node:tls';
import { DatabaseSync } from 'node:sqlite';
import { URL } from 'node:url';
import process from 'node:process';
import test from 'node:test';
import { start, fileAccess } from './server.mjs';
import { isolated } from './isolation.mjs';

const { fetch } = globalThis;
const random = () => randomBytes(32).toString('hex');
const agent = random(),
  human = random(),
  other = random(),
  outsider = random(),
  restricted = random();
const dir = mkdtempSync(join(tmpdir(), 'o5c-'));
const keys = dir + '/access.json';
const grant = (key, id, role, owner = 'owner', scope = '*') => ({
  id,
  role,
  owner,
  scope,
  create: true,
  expires: Date.now() + 600000,
  sha256: createHash('sha256').update(key).digest('hex'),
});
const users = [
  grant(agent, 'agent', 'agent'),
  grant(human, 'member', 'human'),
  grant(other, 'agent2', 'agent', 'other'),
  grant(outsider, 'other', 'human', 'other'),
  grant(restricted, 'limited', 'agent', 'owner', []),
];
const setAccess = (list) => writeFileSync(keys, JSON.stringify(list));
let instance,
  clock = Date.now();
const clients = [];
async function connect(token) {
  const client = new Client({ name: 'oep-smoke', version: '1.0.0' });
  clients.push(client);
  await client.connect(
    new StreamableHTTPClientTransport(new URL(instance.origin + '/mcp'), {
      requestInit: { headers: { Authorization: 'Bearer ' + token } },
    }),
  );
  return async (name, args = {}, fail) => {
    const result = await client.callTool({ name, arguments: args });
    const value = JSON.parse(result.content[0].text);
    assert.equal(value.error, fail, name + ': ' + JSON.stringify(value).slice(0, 220));
    assert.equal(!!result.isError, !!fail);
    return value;
  };
}
async function post(path, body, token = human, status = 200, headers = {}) {
  const res = await fetch(instance.origin + path, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  if (status === 'race') return res.status;
  assert.equal(res.status, status, JSON.stringify(json).slice(0, 130));
  return json;
}
const ticketOf = (data) => new URL(data.editor).hash.slice(1);
const view = (ticket) => post('/human/view', { ticket });
const decide = (ticket, data) => ({
  ticket,
  requestId: randomUUID(),
  versionId: data.head.versionId,
  proof: data.proof,
});
const op = (id, input) => ({ id, version: '1.0.0', input });
const cases = {
  factory: () =>
    op('factory.edits', {
      edits: JSON.stringify([{ type: 'renameDocument', name: 'Production line' }]),
    }),
  animation: (c) =>
    op('animation.edits', {
      edits: JSON.stringify([
        {
          type: 'layer.patch',
          compositionId: c.rootCompositionId,
          id: c.compositions[0].layers[0].id,
          patch: { name: 'Square' },
        },
      ]),
    }),
  design: (c) =>
    op('design.dialogue-add', {
      id: 'greeting',
      parentId: c.pagination.pages[0].frameId,
      text: '漫画の台詞',
      x: 50,
      y: 50,
      width: 200,
      height: 60,
    }),
  document: (c) =>
    op('text.replace', {
      segment: c.blocks[0].id,
      start: 0,
      end: 8,
      expected: 'Untitled',
      text: 'Reviewed',
    }),
  slide: (c) => op('slide.set-title', { slide: c.slides[0].id, title: 'Review' }),
  schedule: () =>
    op('event.add', {
      id: 'meeting',
      title: 'Review',
      start: '2026-12-15',
      end: '2026-12-16',
      allDay: true,
    }),
  estimate: (c) =>
    op('content.patch', {
      ops: [
        { op: 'test', path: '/title', value: JSON.stringify(c.title) },
        { op: 'replace', path: '/title', value: '"Review"' },
      ],
    }),
  ladder: () => op('ladder.edits', { edits: JSON.stringify([{ type: 'setProgram', scanMs: 20 }]) }),
};
test('O5c HTTPS reference Host', async (t) => {
  t.after(async () => {
    for (const client of clients) await client.close();
    await instance?.close();
    rmSync(dir, { recursive: true, force: true });
  });
  setAccess(users);
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-nodes',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:prime256v1',
      '-days',
      '1',
      '-subj',
      '/CN=127.0.0.1',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
      '-keyout',
      dir + '/key',
      '-out',
      dir + '/cert',
    ],
    { stdio: 'ignore' },
  );
  const cert = readFileSync(dir + '/cert', 'utf8');
  setDefaultCACertificates([cert]);
  const config = {
    dbPath: dir + '/test.sqlite',
    secret: randomBytes(32),
    authorize: fileAccess(keys),
    key: readFileSync(dir + '/key'),
    cert,
    now: () => clock,
  };
  instance = await start(config);
  let rpc = await connect(agent);
  const foreign = await connect(other),
    limited = await connect(restricted);
  assert.deepEqual((await clients[0].listTools()).tools.map((x) => x.name).sort(), [
    'catalog',
    'create',
    'history',
    'list',
    'prepare',
    'read',
    'status',
  ]);
  assert.deepEqual((await rpc('catalog')).kinds.sort(), Object.keys(cases).sort());
  await rpc('create', { requestId: 'a', kind: 'simulation' }, 'unsupported-template');
  await limited('create', { requestId: 'a', kind: 'document' }, 'forbidden');
  assert.equal((await rpc('list')).items.length, 0);
  for (const [kind, operation] of Object.entries(cases)) {
    await t.test(kind + ' create, propose, review, save, re-read and Undo', async () => {
      const req = { kind, requestId: randomUUID() };
      const base = await rpc('create', req);
      const { artifactId, versionId } = base;
      assert.deepEqual(await rpc('create', req), base);
      await rpc(
        'create',
        { ...req, kind: kind === 'slide' ? 'document' : 'slide' },
        'request-conflict',
      );
      const read = await rpc('read', { artifactId });
      const first = read.version;
      const args = {
        artifactId,
        versionId,
        requestId: randomUUID(),
        summary: 'Review',
        operations: [operation(first.content)],
      };
      const proposed = await rpc('prepare', args);
      assert.deepEqual(await rpc('prepare', args), proposed);
      const ref = { artifactId, proposalId: proposed.proposalId };
      const info = await rpc('status', ref);
      const ticket = ticketOf(info);
      const shown = await view(ticket);
      assert.equal(info.status, 'pending');
      assert.deepEqual(info.diff, shown.review.diff);
      assert.deepEqual(shown.content, first.content);
      assert.notDeepEqual(shown.preview, first.content);
      const approval = decide(ticket, shown);
      if (kind === 'document') {
        await foreign('read', { artifactId }, 'not-found');
        await limited('read', { artifactId }, 'not-found');
        await foreign('status', ref, 'not-found');
        await post('/human/view', { ticket }, outsider, 403);
        await post('/human/accept', approval, agent, 401);
        await post('/human/accept', { ...approval, proof: 'wrong' }, human, 409);
        await post('/human/accept', approval, human, 403, { Origin: 'https://invalid.example' });
        setAccess(users.filter((u) => u.role !== 'agent'));
        assert.equal((await view(ticket)).review.status, 'revoked');
        await post('/human/accept', approval, human, 409);
        setAccess(users.filter((u) => u.role !== 'human'));
        await post('/human/accept', approval, human, 401);
        setAccess(users);
        assert.equal((await rpc('history', { artifactId })).items.length, 1);
      }
      const saved = await post('/human/accept', approval);
      assert.deepEqual(await post('/human/accept', approval), saved);
      await post('/human/accept', { ...approval, requestId: randomUUID() }, human, 409);
      assert.equal((await rpc('status', ref)).status, 'accepted');
      assert.deepEqual((await rpc('read', { artifactId, versionId })).version, first);
      const after = await rpc('read', { artifactId });
      assert.deepEqual(after.version.content, shown.preview);
      assert.equal(saved.versionId, after.version.versionId);
      await rpc('prepare', { ...args, requestId: randomUUID() }, 'stale-source');
      const link = ticketOf(after);
      const undo = decide(link, await view(link));
      assert.equal((await rpc('status', ref)).atHead, true);
      const undone = await post('/human/undo', undo);
      const status = await rpc('status', ref);
      assert.equal(status.status, 'accepted');
      assert.match(status.label, /採用済み → 版 2・取り消し/);
      assert.equal((await rpc('read', { artifactId })).display.label, '版 3・取り消し');
      assert.equal(status.atHead, false);
      assert.equal(status.currentVersionId, undone.versionId);
      assert.equal(status.decision.versionId, saved.versionId);
      assert.deepEqual((await rpc('read', { artifactId })).version.content, first.content);
      assert.equal((await rpc('history', { artifactId })).items.length, 3);
      await post('/human/undo', { ...undo, requestId: randomUUID() }, human, 409);
    });
  }
  const { artifactId, versionId } = await rpc('create', {
    kind: 'schedule',
    requestId: randomUUID(),
  });
  setAccess(users.map((g) => (g.id === 'limited' ? { ...g, scope: [artifactId] } : g)));
  assert.deepEqual(
    (await limited('list')).items.map((h) => h.artifactId),
    [artifactId],
  );
  setAccess(users);
  assert.deepEqual(await limited('list'), { items: [], next: null });
  const args = () => ({
    artifactId,
    versionId,
    requestId: randomUUID(),
    summary: 'Meeting',
    operations: [cases.schedule()],
  });
  const propose = async () => {
    const { proposalId } = await rpc('prepare', args());
    const ticket = ticketOf(await rpc('status', { artifactId, proposalId }));
    return { proposalId, ticket, approval: decide(ticket, await view(ticket)) };
  };
  await t.test('no partial writes, rejection, expiration and concurrent changes', async () => {
    await rpc(
      'prepare',
      { ...args(), operations: [cases.schedule(), op('unknown', {})] },
      'invalid-input',
    );
    const declined = await propose();
    await post('/human/reject', declined.approval);
    assert.match(
      (await rpc('status', { artifactId, proposalId: declined.proposalId })).label,
      /拒否/,
    );
    assert.equal(
      (await rpc('status', { artifactId, proposalId: declined.proposalId })).status,
      'rejected',
    );
    await post('/human/accept', { ...declined.approval, requestId: randomUUID() }, human, 409);
    const old = await propose();
    clock += 901000;
    await post('/human/accept', old.approval, human, 403);
    const expired = await rpc('status', { artifactId, proposalId: old.proposalId });
    assert.equal(expired.status, 'expired');
    assert.match(expired.label, /期限切れ/);
    const ticket = ticketOf(expired);
    await post('/human/accept', decide(ticket, await view(ticket)), human, 409);
    assert.equal((await rpc('history', { artifactId })).items.length, 1);
    const a = await propose(),
      b = await propose();
    const both = [a, b];
    const results = await Promise.all(
      both.map((x) => post('/human/accept', x.approval, human, 'race')),
    );
    assert.equal(results.filter((s) => s === 200).length, 1);
    const loser = both[results.findIndex((s) => s === 429 || s === 409)];
    assert.ok(loser);
    await post('/human/accept', loser.approval, human, 409);
    const stale = await view(loser.ticket);
    assert.equal(stale.undoVersion, undefined);
    await post('/human/undo', decide(loser.ticket, stale), human, 409);
    assert.equal((await rpc('history', { artifactId })).items.length, 2);
  });
  await t.test('persistent ownership, history and tampering after restart', async () => {
    for (const c of clients.splice(0)) await c.close();
    await instance.close();
    instance = await start(config);
    rpc = await connect(agent);
    assert.equal((await rpc('history', { artifactId })).items.length, 2);
    const db = new DatabaseSync(config.dbPath);
    db.prepare("UPDATE entries SET body='{}' WHERE collection='head' AND id=?").run(artifactId);
    db.close();
    await rpc('read', { artifactId }, 'invalid-record');
  });
  await t.test('input budget and cancellation release the execution slot', async () => {
    await post('/mcp', { padding: 'a'.repeat(100000) }, agent, 413);
    const ac = new globalThis.AbortController();
    const job = { kind: 'schedule', task: 'create', inputs: { timeZone: 'UTC' }, actor: 'a' };
    const interrupted = isolated('owner', job, ac.signal);
    ac.abort();
    await assert.rejects(interrupted, /cancelled/);
    assert.ok((await isolated('owner', job)).version);
  });
  if (process.env.OEP_BROWSER)
    await t.test('browser', async () => {
      const { browserCheck } = await import('./browser-check.mjs');
      await browserCheck(rpc, human);
    });
});
