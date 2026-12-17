import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { collect } from '../bodies.mjs';

const digest = (data) => createHash('sha256').update(data).digest('hex');
const nameOf = (owner, ref) => 'v1/' + digest(owner) + '/' + ref.hash;

// These plates have no external assets. Count the signed metadata and
// independently read the objects selected by the actual references.
export async function checkBodyPlan({ bucket, sign }, plan) {
  const { owner } = plan.user;
  const names = [];
  let total = Buffer.byteLength(JSON.stringify(plan.writes));
  for (const { collection, id, body, tag } of plan.writes) {
    if (!['version', 'proposal'].includes(collection)) continue;
    assert.equal(tag, sign('entry', owner, collection, id, body));
    const row = JSON.parse(body);
    const field = collection === 'version' ? 'content' : 'prepared';
    assert.ok(!(field in row));
    assert.equal(row.bodyRef.field, field);
    const name = nameOf(owner, row.bodyRef);
    const object = await bucket.get(name);
    const data = Buffer.from(await object.arrayBuffer());
    assert.equal(data.length, row.bodyRef.size);
    assert.equal(digest(data), row.bodyRef.hash);
    if (collection === 'proposal' && plan.action !== 'prepare') {
      const previous = plan.expected.find((w) => w.collection === collection && w.id === id);
      assert.deepEqual(row.bodyRef, JSON.parse(previous.body).bodyRef);
      continue;
    }
    names.push(name);
    total += data.length;
  }
  assert.equal(names.length, plan.action === 'reject' ? 0 : 1);
  assert.deepEqual(plan.objects, names);
  return total;
}

// Use committed rows, not the in-memory upload plan, to locate the object.
export async function checkStoredBodies({ db, bucket, sign }, owner, accepted, restored, read) {
  const { results } = await db
    .prepare(
      "SELECT collection,id,body,tag FROM host_entry WHERE owner=? AND collection IN ('version','proposal')",
    )
    .bind(owner)
    .all();
  const names = new Set();
  const versions = new Map();
  assert.equal(results.length, 6);
  for (const { collection, id, body, tag } of results) {
    assert.equal(tag, sign('entry', owner, collection, id, body));
    const row = JSON.parse(body);
    assert.ok(!('content' in row) && !('prepared' in row));
    const name = nameOf(owner, row.bodyRef);
    names.add(name);
    if (collection === 'version') versions.set(id, name);
  }
  assert.equal(versions.size, 4);
  assert.equal(versions.get(restored), versions.get(accepted));
  assert.deepEqual(new Set((await bucket.list()).objects.map((o) => o.key)), names);
  const live = await db.prepare("SELECT name FROM body_object WHERE state='live'").all();
  assert.deepEqual(new Set(live.results.map((r) => r.name)), names);

  const key = versions.get(restored);
  const original = Buffer.from(await (await bucket.get(key)).arrayBuffer());
  // Equal size, valid JSON, different dimension. Only the digest distinguishes it.
  const envelope = JSON.parse(original.toString());
  const content = JSON.parse(envelope.body);
  assert.equal(content.parameters[0].value, 100);
  content.parameters[0].value = 101;
  envelope.body = JSON.stringify(content);
  const changed = Buffer.from(JSON.stringify(envelope));
  assert.equal(changed.length, original.length);
  try {
    await bucket.put(key, changed);
    await assert.rejects(read(), { message: 'invalid-body-reference', status: 409 });
    await bucket.delete(key);
    await assert.rejects(read(), { message: 'invalid-body-reference', status: 409 });
  } finally {
    await bucket.put(key, original);
  }
}

export async function checkOrphan({ db, bucket }, attempt, originalKeys) {
  const { results } = await db.prepare("SELECT name FROM body_object WHERE state='staged'").all();
  assert.equal(results.length, 1);
  const [{ name }] = results;
  assert.ok(!originalKeys.has(name));
  assert.ok(await bucket.head(name));
  const hold = await db
    .prepare(
      'SELECT state,charged,ceiling,revision FROM storage_hold LEFT JOIN storage_event USING(attempt) WHERE attempt=?',
    )
    .bind(attempt)
    .first();
  assert.equal(hold.state, 'reserved');
  assert.equal(hold.charged, hold.ceiling);
  assert.equal(hold.revision, null);
  await collect(db, bucket);
  assert.ok(await bucket.head(name));
  // Age live rows as well so status, not just age, must protect them.
  await db.prepare('UPDATE body_object SET touched=unixepoch()-604801').run();
  await collect(db, bucket);
  assert.deepEqual(new Set((await bucket.list()).objects.map((o) => o.key)), originalKeys);
  assert.equal(
    await db.prepare('SELECT name FROM body_object WHERE name=?').bind(name).first(),
    null,
  );
}
