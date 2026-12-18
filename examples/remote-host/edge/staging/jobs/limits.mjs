import { catalog, classFor } from '../../../templates.mjs';
import profiles from './profiles.json' with { type: 'json' };
export const budget = (kind, entries = catalog) => {
  const name = classFor(kind, entries);
  const p = profiles[name];
  return { ...p, name, bytes: p.ioMiB * 1024 * 1024 };
};
import { Buffer } from 'node:buffer';
import { check } from '../../../failure.mjs';
export const bytes = (value) => Buffer.byteLength(JSON.stringify(value));
export const { bytes: maxBytes, wallMs: maxWall } = budget();
const groups = ['globalDay', 'globalMonth', 'personDay', 'personMonth'];
const units = ['wallMs', 'storageBytes'];
export function configured(limits) {
  return (
    !!limits &&
    Object.keys(limits).every((k) => groups.includes(k) || k === 'concurrency') &&
    (limits.concurrency === undefined ||
      (Number.isInteger(limits.concurrency) &&
        limits.concurrency >= 1 &&
        limits.concurrency <= 2)) &&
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
export function admission(job, entries = catalog) {
  const profile = budget(job.kind, entries);
  check(
    entries.some((e) => e.kind === job.kind) &&
      ['create', 'prepare', 'save', 'accept', 'undo'].includes(job.task) &&
      (!['save', 'prepare'].includes(job.task) ||
        (Array.isArray(job.proposal?.operations) &&
          job.proposal.operations.length <= profile.operations)) &&
      (job.task !== 'accept' ||
        (Array.isArray(job.prepared?.record?.operations) &&
          job.prepared.record.operations.length <= profile.operations)),
    'resource-limit:class',
    413,
  );
  check(bytes(job) <= profile.bytes, 'resource-limit:input', 413);
  return profile;
}
// Pessimistic UTC buckets. Never release budget after an uncertain outcome.
// Independent attempts consume resources even when a later commit is refused.
export async function reserve(storage, limits, record, externalStorage = false, entries = catalog) {
  check(configured(limits), 'resource-limit:configuration', 503);
  const { owner, attempt, at, action } = record;
  const job = action !== 'reject';
  const profile = budget(record.kind, entries);
  // The separate shape worker returns only digests. It never writes a version.
  const geometry = action === 'geometry' && record.kind === 'cad' && profile.name === 'heavy';
  const charge = {
    wallMs: job ? profile.wallMs : 0,
    storageBytes: geometry ? 0 : job ? profile.bytes : record.storageBytes,
  };
  check(
    geometry ||
      (Number.isSafeInteger(charge.storageBytes) &&
        charge.storageBytes > 0 &&
        charge.storageBytes <= profile.bytes),
    'resource-limit:storage',
    413,
  );
  return storage.transaction(async (tx) => {
    const capacity = {};
    const active = (await tx.get('active')) ?? [];
    check(!(await tx.get('pause')), 'maintenance', 503);
    if (job)
      check(
        active.length < (limits.concurrency ?? 2) && !active.some((x) => x.owner === owner),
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
        // Preserve pre-migration usage; D1 owns new storage reservations.
        if (externalStorage && unit === 'storageBytes') {
          capacity[group] = limits[group].storageBytes - bucket.storageBytes;
          continue;
        }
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
      class: job ? profile.name : 'storage',
    });
    if (job) await tx.put('active', [...active, { owner, attempt, claimed: false }]);
    return { capacity, ceiling: charge.storageBytes };
  });
}
export async function claim(storage, attempt, fingerprint) {
  return storage.transaction(async (tx) => {
    const active = (await tx.get('active')) ?? [];
    const row = active.find((r) => r.attempt === attempt);
    if (!row || row.claimed || (await tx.get('attempt:' + attempt))?.fingerprint !== fingerprint)
      return false;
    row.claimed = true;
    await tx.put('active', active);
    return true;
  });
}
export function overrun({ cpuUs, peakKiB, processingMs, outputBytes }, profile) {
  if (processingMs > profile.wallMs) return 'resource-limit:time';
  if (peakKiB > profile.instance.memoryMib * 1024) return 'resource-limit:memory';
  if (cpuUs > profile.cpuSeconds * 1000000) return 'resource-limit:cpu';
  if (outputBytes > profile.bytes) return 'resource-limit:output';
}
export function measured(m, kind, entries = catalog) {
  return (
    !!m &&
    ['cpuUs', 'peakKiB', 'startupMs', 'processingMs', 'outputBytes', 'runtimeMs'].every(
      (k) => Number.isSafeInteger(m[k]) && m[k] >= 0,
    ) &&
    m.peakKiB > 0 &&
    m.cpuUs > 0 &&
    m.outputBytes <= budget(kind, entries).bytes + 1
  );
}
// Recheck the ledger inside the same transaction that would release the slot.
export async function abandonRefusal(tx, active, pause, { generation, attempt }, proof) {
  if (!pause) return 'not-paused';
  if (pause !== generation) return 'wrong-generation';
  const row = active.find((x) => x.attempt === attempt);
  const record = await tx.get('attempt:' + attempt);
  if (!record || record.attempt !== attempt) return 'unknown-attempt';
  if (await tx.get('recovery:' + attempt)) return 'already-released';
  const prior = await tx.get('result:' + attempt);
  if (!row) return prior ? 'already-released' : 'unknown-attempt';
  if (row.owner !== record.owner) return 'unknown-attempt';
  if (row.claimed !== true || prior?.attempt !== attempt || prior.result !== 'unconfirmed')
    return 'not-unconfirmed';
  if (proof?.attempt !== attempt || proof.stopped !== true || proof.launchBlocked !== true)
    return 'stop-unconfirmed';
}
export async function settle(storage, record, outcome, entries = catalog) {
  const { attempt, at } = record;
  const m = outcome?.measurement;
  const complete =
    outcome?.stopped === true && outcome.dispatched !== false && measured(m, record.kind, entries);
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
