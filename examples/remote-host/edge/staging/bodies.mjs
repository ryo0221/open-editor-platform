import { createHash } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { check } from '../../failure.mjs';
import { bytes } from './jobs/limits.mjs';

const digest = (data) => createHash('sha256').update(data).digest('hex');
const fields = new Map([
  ['version', 'content'],
  ['proposal', 'prepared'],
]);
const maxBody = 6 * 1024 * 1024;
const fail = (ok) => check(ok, 'invalid-body-reference', 409);

// The occurrence index is part of the hashed envelope, not a reserved
// property in user JSON. Literal objects/strings cannot alias an asset.
function pack(value, objects, prefix) {
  const assets = [];
  let i = 0;
  const body = JSON.stringify(value, (_, v) => {
    if (typeof v !== 'string') return v;
    const index = i++;
    if (!v.startsWith('data:')) return v;
    const header = /^data:[\w.+/-]+;base64,/.exec(v)?.[0];
    if (!header) return v;
    const data = Buffer.from(v.slice(header.length), 'base64');
    // Paragraphs may include literal examples or incomplete data URLs.
    if (!data.length || header + data.toString('base64') !== v) return v;
    const hash = digest(data);
    objects.set(prefix + hash, data);
    assets.push([index, header, hash, data.length]);
    return '';
  });
  const data = Buffer.from(JSON.stringify({ body, assets }));
  const hash = digest(data);
  objects.set(prefix + hash, data);
  return { hash, size: data.length };
}

export function bodies(env, owner, sign) {
  const { DB: db, BODIES: bucket } = env;
  const prefix = 'v1/' + digest(owner) + '/';
  async function get(hash, size) {
    fail(/^[a-f0-9]{64}$/.test(hash) && Number.isSafeInteger(size) && size > 0 && size <= maxBody);
    const obj = await bucket.get(prefix + hash);
    fail(obj?.size === size);
    const data = Buffer.from(await obj.arrayBuffer());
    fail(digest(data) === hash);
    return data;
  }
  return {
    async load(row) {
      if (!row.bodyRef) return row; // pre-migration signed entries
      const {
        bodyRef: { hash, size, field },
        ...meta
      } = row;
      fail(field === 'prepared' || field === 'content');
      const { body, assets } = JSON.parse((await get(hash, size)).toString());
      const inserts = new Map();
      const cache = new Map();
      let total = 0;
      for (const [index, header, key, length] of assets) {
        total += length;
        fail(total <= maxBody && !inserts.has(index));
        if (!cache.has(key)) cache.set(key, (await get(key, length)).toString('base64'));
        inserts.set(index, header + cache.get(key));
      }
      let i = 0;
      const content = JSON.parse(
        JSON.stringify(JSON.parse(body), (_, v) => {
          if (typeof v !== 'string') return v;
          const index = i++;
          if (!inserts.has(index)) return v;
          fail(v === '');
          const data = inserts.get(index);
          inserts.delete(index);
          return data;
        }),
      );
      fail(!inserts.size);
      return { ...meta, [field]: content };
    },
    // Compute the exact serialized logical writes before touching R2. An
    // unchanged prepared record on acceptance/rejection is already immutable.
    plan(plan) {
      const objects = new Map();
      for (const write of plan.writes) {
        const field = fields.get(write.collection);
        if (!field) continue;
        const row = JSON.parse(write.body);
        const prior = plan.expected.find(
          (e) => e.collection === write.collection && e.id === write.id,
        );
        const existing = prior && JSON.parse(prior.body).bodyRef;
        if (existing) {
          const ref = pack(row[field], new Map(), prefix);
          fail(existing.field === field && ref.hash === existing.hash);
        }
        row.bodyRef = existing ?? { field, ...pack(row[field], objects, prefix) };
        delete row[field];
        write.body = JSON.stringify(row);
        write.tag = sign('entry', owner, write.collection, write.id, write.body);
      }
      check(objects.size <= 32, 'resource-limit:assets', 413);
      plan.objects = [...objects.keys()];
      plan.storedBytes =
        bytes(plan.writes) + [...objects.values()].reduce((sum, v) => sum + v.length, 0);
      return async () => {
        check(bucket, 'body-store-unavailable', 503);
        for (const [name, data] of objects) {
          // Reservation precedes upload. An orphan collector cannot claim a
          // refreshed row; publication checks all names again in its batch.
          const row = await db
            .prepare(
              `INSERT INTO body_object VALUES (?,unixepoch(),'staged')
          ON CONFLICT(name) DO UPDATE SET touched=unixepoch() WHERE state!='deleting'
          RETURNING state`,
            )
            .bind(name)
            .first();
          fail(row);
          if (row.state !== 'live') {
            const stored = await bucket.put(name, data, { sha256: digest(data) });
            fail(stored?.size === data.length);
          } else await get(digest(data), data.length);
        }
      };
    },
  };
}

// Only failed/unpublished uploads become eligible. Never list/delete live
// versions by age. A lost delete acknowledgement leaves a closed tombstone.
export async function collect(db, bucket) {
  const rows = await db
    .prepare(
      `UPDATE body_object SET state='deleting'
 WHERE name IN (SELECT name FROM body_object WHERE state='staged' AND touched<=unixepoch()-604800 LIMIT 16)
 RETURNING name`,
    )
    .all();
  for (const { name } of rows.results) {
    await bucket.delete(name);
    await db.prepare("DELETE FROM body_object WHERE name=? AND state='deleting'").bind(name).run();
  }
}
