// Per-subject AUTH alarm. Persist the validated operation, never a bearer.
// A retried alarm may report uncertainty but must never relaunch a claimed job.
import { Buffer } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import { check, Failure } from '../../../failure.mjs';
const pending = 'execution:pending';
const key = (id) => 'execution:status:' + id;
const part = (i) => 'execution:data:' + i;
const hash = (x) => createHash('sha256').update(JSON.stringify(x)).digest('hex');
const same = (a, b) =>
  a.owner === b.owner &&
  a.id === b.id &&
  a.identityEpoch === b.identityEpoch &&
  a.productEpoch === b.productEpoch;
function report(row, user) {
  check(row && same(row.principal, user), 'not-found', 404);
  const { jobId, status, result, error } = row;
  const id = result?.artifactId ?? row.artifactId;
  if (id) check(user.scope.includes(id), 'not-found', 404);
  return { jobId, status, result, error };
}
export async function jobStatus(storage, user, id) {
  return report(await storage.get(key(id)), user);
}
export async function submit(storage, user, action, args) {
  const token = 'execution:request:' + hash([user.id, args.requestId]);
  const fingerprint = hash([action, args]);
  const jobId = randomUUID();
  const { scope, ...principal } = user;
  if (action === 'prepare') check(scope.includes(args.artifactId), 'not-found', 404);
  const payload = Buffer.from(JSON.stringify(args));
  check(payload.length <= 2 * 1024 * 1024, 'resource-limit:input', 413);
  return storage.transaction(async (tx) => {
    const previous = await tx.get(token);
    if (previous) {
      const old = await tx.get(key(previous));
      check(old?.fingerprint === fingerprint, 'request-conflict', 409);
      return report(old, user);
    }
    check(!(await tx.get(pending)), 'resource-limit:concurrency', 429);
    const row = {
      principal,
      jobId,
      action,
      fingerprint,
      artifactId: args.artifactId,
      status: 'accepted',
    };
    let count = 0;
    for (let i = 0; i < payload.length; i += 65536)
      await tx.put(part(count++), payload.subarray(i, i + 65536));
    await tx.put(token, jobId);
    await tx.put(key(jobId), row);
    await tx.put(pending, { jobId, count });
    await tx.setAlarm(Date.now() + 1);
    return report(row, user);
  });
}

export async function executePending(storage, execute) {
  const claim = await storage.transaction(async (tx) => {
    const current = await tx.get(pending);
    if (!current) return;
    const row = await tx.get(key(current.jobId));
    // A second alarm is a watchdog, never a retry of the container.
    if (row.status === 'running' && Date.now() < row.until) {
      await tx.setAlarm(row.until);
      return;
    }
    if (row.status === 'accepted') {
      await tx.put(key(row.jobId), { ...row, status: 'running', until: Date.now() + 150000 });
      await tx.setAlarm(Date.now() + 150000);
    }
    return { row, count: current.count };
  });
  if (!claim) return;
  const { row, count } = claim;
  const final = { ...row, status: 'unconfirmed' };
  if (row.status === 'accepted') {
    try {
      const chunks = [];
      for (let i = 0; i < count; i++) chunks.push(Buffer.from(await storage.get(part(i))));
      const args = JSON.parse(Buffer.concat(chunks).toString());
      check(hash([row.action, args]) === row.fingerprint, 'invalid-record');
      check(Date.now() < row.principal.expires, 'unauthorized', 401);
      final.result = await execute(
        { ...row.principal, scope: row.artifactId ? [row.artifactId] : [] },
        row.action,
        args,
      );
      final.status = 'completed';
    } catch (e) {
      if (e instanceof Failure && e.status < 500) {
        final.status = 'failed';
        final.error = e.message;
      }
    }
  }
  await storage.transaction(async (tx) => {
    if ((await tx.get(pending))?.jobId !== row.jobId) return;
    await tx.put(key(row.jobId), final);
    for (let i = 0; i < count; i++) await tx.delete(part(i));
    await tx.delete(pending);
    await tx.deleteAlarm();
  });
}
