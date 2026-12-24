// Copied to an empty directory. Only the local, packed public entrypoints are visible.
import assert from 'node:assert/strict';
import { createHeadless, contentHash, matchesPrepared } from '@editor-platform/headless';
import catalog from '@editor-platform/headless/catalog.json' with { type: 'json' };

const profile = {
  schemaVersion: 3,
  id: 'notes',
  version: 1,
  graph: { schema: {} },
  nodes: { note: { schema: {} } },
  edges: {},
  sections: {},
};
const template = {
  schemaVersion: 3,
  id: 'g',
  profile: { id: 'notes', version: 1 },
  nodes: [],
  sections: [],
  edges: [],
  attributes: {},
  presentation: { nodes: {}, sections: {} },
};
const starter = {
  schemaVersion: 1,
  domain: 'react-ui',
  environment: {
    schemaVersion: 1,
    ref: {
      id: 'test',
      version: '1.0.0',
      hash: '260c2dc8589b6868093d84d8cd9d5d01b1487a27088fe59bee97bc331b731e49',
    },
    reactVersion: '19.1.1',
    stylePolicy: 'allow-literals',
    tokenVariables: {},
    dependencies: [],
    providerOrder: [],
  },
  components: [],
  inputs: {},
  callbacks: {},
  fixture: {},
  breakpoints: [],
  roots: [],
  nodes: [],
};
const kernel = { id: 'test', buildHash: 'sha256:' + 'a'.repeat(64) };
const inputs = { timeZone: 'Asia/Tokyo', kernel, graph: { template, profile }, starter };
const pending = createHeadless(inputs);
inputs.timeZone = 'UTC';
const sdk = await pending;
assert.deepEqual(sdk.unavailable, []);
assert.equal(sdk.kinds().length, 32);
assert.deepEqual(sdk.kinds().sort(), catalog.kinds.map((row) => row.kind).sort());
let supported = 0;
for (const row of catalog.kinds) {
  const declarations = sdk.operationsOf(row.kind);
  if (row.status === 'without-operations') {
    assert.deepEqual(declarations, []);
    continue;
  }
  assert.equal(row.status, 'declared');
  const patchWritable = sdk.writableOf(row.kind);
  assert.deepEqual(patchWritable, row.contentPatch?.writable ?? []);
  assert.deepEqual(
    declarations.filter((d) => d.id !== 'content.patch'),
    row.operations,
  );
  assert.equal(
    await contentHash({ declarations, patchWritable }),
    row.operationsContract,
    row.kind,
  );
  supported++;
}
assert.equal(supported, 29);
const absent = await createHeadless();
const invalid = await createHeadless({
  timeZone: '?',
  kernel: { ...kernel, buildHash: 'missing' },
  graph: { template, profile: { ...profile, version: 2 } },
  starter: {},
});
for (const host of [absent, invalid]) {
  assert.deepEqual(host.unavailable.map((x) => x.kind).sort(), [
    'cad',
    'react-ui',
    'schedule',
    'structured-graph',
  ]);
  for (const { kind, reason } of host.unavailable) {
    assert.match(reason, host === absent ? /^missing / : /^invalid /);
    assert.throws(() => host.create(kind, 1));
    assert.deepEqual(host.operationsOf(kind), []);
  }
  assert.ok(host.operationsOf('geo').length);
}
async function current(kind) {
  const { content } = sdk.create(kind, 1);
  return {
    content,
    base: { artifactId: 'a', versionId: 'v1', contentHash: await contentHash(content) },
  };
}
const schedule = await current('schedule');
assert.equal(schedule.content.timeZone, 'Asia/Tokyo');
const event = {
  id: 'add',
  summary: 'Review the release',
  operations: [
    {
      id: 'event.add',
      version: '1.0.0',
      input: {
        id: 'review',
        title: 'Review',
        start: '2026-12-15',
        end: '2026-12-16',
        allDay: true,
      },
    },
  ],
};
const proposed = await sdk.prepare('schedule', schedule, event);
assert.equal(proposed.status, 'ready', proposed.message);
assert.equal(proposed.record.contract, catalog.contract);
assert.ok(proposed.diff.changes.length);
assert.equal(schedule.content.events.length, 0);
assert.equal(proposed.result.events.length, 1);
assert.equal('command' in proposed, false);
const record = JSON.parse(JSON.stringify(proposed.record));
const again = await createHeadless({ timeZone: 'Asia/Tokyo' });
const checked = await again.recheck('schedule', record, schedule);
assert.equal(checked.ok, true);
assert.equal(await matchesPrepared(record, checked.result), true);
assert.equal(await matchesPrepared(record, schedule.content), false);
assert.equal((await absent.prepare('schedule', schedule, event)).reason, 'unknown-kind');
assert.equal((await absent.recheck('schedule', record, schedule)).reason, 'contract-changed');
assert.equal(
  (await (await createHeadless(inputs)).recheck('schedule', record, schedule)).reason,
  'contract-changed',
);
assert.equal(
  (await sdk.recheck('schedule', { ...record, resultHash: 'changed' }, schedule)).reason,
  'tampered',
);
assert.equal(
  (
    await sdk.recheck('schedule', record, {
      ...schedule,
      base: { ...schedule.base, versionId: 'v2' },
    })
  ).reason,
  'stale-source',
);
assert.equal(
  (await sdk.prepare('schedule', { ...schedule, base: { ...schedule.base, versionId: '' } }, event))
    .reason,
  'invalid-input',
);
assert.equal(
  (
    await sdk.prepare('schedule', schedule, {
      ...event,
      operations: [{ ...event.operations[0], version: '99.0.0' }],
    })
  ).status,
  'refused',
);
const graph = await current('structured-graph');
const edit = await sdk.prepare('structured-graph', graph, {
  id: 'node',
  summary: 'Add node',
  operations: [
    {
      id: 'graph.intents',
      version: '1.0.0',
      input: {
        intents: JSON.stringify([
          {
            type: 'add-node',
            node: { id: 'n', type: 'note', attributes: {} },
            position: { x: 0, y: 0 },
          },
        ]),
      },
    },
  ],
});
assert.equal(edit.status, 'ready', edit.message);
assert.equal((await sdk.recheck('structured-graph', edit.record, graph)).ok, true);
// Same profile ID and version, different content. The operation itself still works.
profile.nodes.extra = { schema: {} };
const changed = await createHeadless(inputs);
assert.equal(
  (await changed.recheck('structured-graph', edit.record, graph)).reason,
  'contract-changed',
);
assert.equal((await sdk.recheck('structured-graph', edit.record, graph)).ok, true);
const cad = await current('cad');
const other = await createHeadless({
  kernel: { ...kernel, buildHash: 'sha256:' + 'b'.repeat(64) },
});
assert.equal(other.validate('cad', cad.content), false);
assert.equal((await other.prepare('cad', cad, event)).reason, 'invalid-content');
assert.deepEqual(
  (await createHeadless({ starter: () => {}, timeZone: 'UTC' })).unavailable
    .map((x) => x.kind)
    .sort(),
  ['cad', 'react-ui', 'structured-graph'],
);
// Model an earlier trusted build: its record is internally consistent but
// the installed build or declarations no longer match.
for (const change of [{ operationsContract: '0'.repeat(64) }, { platform: 'older-build' }]) {
  const unsigned = { ...record, ...change };
  delete unsigned.digest;
  assert.equal(
    (await sdk.recheck('schedule', { ...unsigned, digest: await contentHash(unsigned) }, schedule))
      .reason,
    'contract-changed',
  );
}
