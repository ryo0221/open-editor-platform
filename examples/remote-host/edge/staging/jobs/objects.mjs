import { DurableObject } from 'cloudflare:workers';
import { randomUUID } from 'node:crypto';
import { failure, json } from '../common.mjs';
import { check } from '../../../failure.mjs';
import { run } from './run.mjs';
import { containerFor } from './machine.mjs';
import { admission, bytes, reserve, claim, settle, instance } from './limits.mjs';

const name = 'oep-jobs-v1';
const send = (ns, key, data) =>
  ns.get(ns.idFromName(key)).fetch('https://internal.invalid/', {
    method: 'POST',
    body: JSON.stringify(data),
  });
export const toSlots = (ns, data) => send(ns, name, data);
export class Job extends DurableObject {
  async fetch(request) {
    const { job, attempt } = await request.json();
    check(this.ctx.id.equals(this.env.JOBS.idFromName(attempt)), 'invalid-attempt');
    const response = await toSlots(this.env.SLOTS, { claim: attempt });
    if (!response.ok) return json({ error: 'not-reserved' }, 409);
    return json(await run(containerFor(this.ctx), job));
  }
}
export class Slots extends DurableObject {
  async fetch(request) {
    try {
      const storage = this.ctx.storage;
      check(this.ctx.id.equals(this.env.SLOTS.idFromName(name)), 'invalid-scheduler');
      const input = await request.json();
      if (input.claim) return json({}, (await claim(storage, input.claim)) ? 200 : 409);
      const { owner, job, requestId, storageBytes, actor } = input;
      const attempt = randomUUID();
      const action = job?.task ?? 'reject';
      if (job) admission(job);
      const record = {
        owner,
        attempt,
        actor,
        action,
        requestId,
        at: Date.now(),
        ...(job ? { inputBytes: bytes(job), instance } : { storageBytes }),
      };
      await reserve(storage, JSON.parse(this.env.JOB_LIMITS || 'null'), record);
      if (!job) return json({ attempt });
      let outcome;
      try {
        const response = await send(this.env.JOBS, attempt, { job, attempt });
        if (response.ok) outcome = await response.json();
      } finally {
        await settle(storage, record, outcome);
      }
      if (outcome.error)
        return json(
          { error: outcome.error },
          outcome.error.startsWith('resource-limit:') ? 503 : 400,
        );
      return json({ attempt, data: outcome.data });
    } catch (e) {
      return failure(e);
    }
  }
}
