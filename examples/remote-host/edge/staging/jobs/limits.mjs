import { templates } from '../../../host-runtime.mjs';
import { Buffer } from 'node:buffer';
import { check } from '../../../failure.mjs';
export const bytes = (value) => Buffer.byteLength(JSON.stringify(value));
export const maxBytes = 1024 * 1024;
export const maxWall = 10000;
export const memory = 512;
export const instance = { vcpu: 1, memoryMib: memory, diskMb: 2000 };
const groups = ['globalDay', 'globalMonth', 'personDay', 'personMonth'];
const units = ['wallMs', 'storageBytes'];
export function configured(limits) {
  return (
    !!limits &&
    Object.keys(limits).length === 4 &&
    groups.every((k) => {
      const row = limits[k];
      return (
        row &&
        Object.keys(row).length === 2 &&
        units.every((u) => Number.isSafeInteger(row[u]) && row[u] > 0)
      );
    })
  );
}
export function admission(job) {
  check(
    templates.includes(job.kind) &&
      ['create', 'prepare', 'accept', 'undo'].includes(job.task) &&
      (job.task !== 'prepare' ||
        (Array.isArray(job.proposal?.operations) && job.proposal.operations.length <= 10)) &&
      (job.task !== 'accept' ||
        (Array.isArray(job.prepared?.record?.operations) &&
          job.prepared.record.operations.length <= 10)),
    'resource-limit:class',
    413,
  );
  check(bytes(job) <= maxBytes, 'resource-limit:input', 413);
}
// Pessimistic UTC buckets. Never release budget after an uncertain outcome.
// Independent attempts consume resources even when a later commit is refused.
export async function reserve(storage, limits, record) {
  check(configured(limits), 'resource-limit:configuration', 503);
  const { owner, attempt, at, action } = record;
  const job = action !== 'reject';
  const charge = { wallMs: job ? maxWall : 0, storageBytes: job ? maxBytes : record.storageBytes };
  check(
    Number.isSafeInteger(charge.storageBytes) &&
      charge.storageBytes > 0 &&
      charge.storageBytes <= maxBytes,
    'resource-limit:storage',
    413,
  );
  await storage.transaction(async (tx) => {
    const active = (await tx.get('active')) ?? [];
    check(!(await tx.get('pause')), 'maintenance', 503);
    if (job)
      check(
        active.length < 2 && !active.some((x) => x.owner === owner),
        'resource-limit:concurrency',
        429,
      );
    check(!(await tx.get('attempt:' + attempt)), 'attempt-conflict', 409);
    const utc = new Date(at).toISOString();
    for (const group of groups) {
      const key = [
        'budget',
        group,
        group.startsWith('person') ? owner : '*',
        utc.slice(0, group.endsWith('Day') ? 10 : 7),
      ].join(':');
      const bucket = (await tx.get(key)) ?? { wallMs: 0, storageBytes: 0 };
      for (const unit of units) {
        const total = bucket[unit] + charge[unit];
        check(
          Number.isSafeInteger(total) && total <= limits[group][unit],
          'resource-limit:' + group + ':' + unit,
          429,
        );
        bucket[unit] = total;
      }
      await tx.put(key, bucket);
    }
    await tx.put('attempt:' + attempt, {
      ...record,
      charge,
      product: 'oep',
      class: job ? 'normal' : 'storage',
    });
    if (job) await tx.put('active', [...active, { owner, attempt, claimed: false }]);
  });
}
export async function claim(storage, attempt) {
  return storage.transaction(async (tx) => {
    const active = (await tx.get('active')) ?? [];
    const row = active.find((r) => r.attempt === attempt);
    if (!row || row.claimed) return false;
    row.claimed = true;
    await tx.put('active', active);
    return true;
  });
}
export function measured(m) {
  return (
    !!m &&
    ['cpuUs', 'peakKiB', 'startupMs', 'processingMs', 'outputBytes', 'runtimeMs'].every(
      (k) => Number.isSafeInteger(m[k]) && m[k] >= 0,
    ) &&
    m.peakKiB > 0 &&
    m.cpuUs > 0 &&
    m.outputBytes <= maxBytes + 1
  );
}
export async function settle(storage, record, outcome) {
  const { attempt, at } = record;
  const m = outcome?.measurement;
  const complete = outcome?.stopped === true && outcome.dispatched !== false && measured(m);
  const result = complete ? (outcome.error ?? 'completed') : 'unconfirmed';
  await storage
    .transaction(async (tx) => {
      const active = (await tx.get('active')) ?? [];
      const row = active.find((r) => r.attempt === attempt);
      check(row && !(await tx.get('result:' + attempt)), 'attempt-conflict', 409);
      // A failed dispatch can race a delayed claim. Remove an unclaimed row
      // in this same transaction so the delayed claim can never start it.
      // After claim, only the Job itself can attest that it did not dispatch
      // the supervisor. A missing reply or an error string alone proves nothing.
      const neverStarted =
        (row.claimed === false && outcome === undefined) ||
        (row.claimed === true &&
          outcome?.dispatched === false &&
          outcome.stopped === true &&
          outcome.error === 'job-not-started' &&
          outcome.data === null &&
          m === undefined);
      const release = complete && row.claimed;
      await tx.put('result:' + attempt, {
        attempt,
        stopped: outcome?.stopped === true,
        measurement: m ?? null,
        totalMs: Math.max(0, Date.now() - at),
        waitMs: 0,
        result: neverStarted ? 'not-started' : release ? result : 'unconfirmed',
      });
      if (release || neverStarted)
        await tx.put(
          'active',
          active.filter((r) => r !== row),
        );
      return { release, neverStarted };
    })
    .then(({ release, neverStarted }) =>
      check(release, neverStarted ? 'job-not-started' : 'execution-unconfirmed', 503),
    );
}
