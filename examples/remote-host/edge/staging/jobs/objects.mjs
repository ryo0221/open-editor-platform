import { DurableObject } from 'cloudflare:workers';
import { randomUUID } from 'node:crypto';
import { failure, json } from '../common.mjs';
import { check } from '../../../failure.mjs';
import { maintain, inspectJob } from './maintenance.mjs';
import { run } from './run.mjs';
import { containerFor } from './machine.mjs';
import { admission, bytes, reserve, claim, settle, instance } from './limits.mjs';

import { name, send, toSlots } from './transport.mjs';

export class Job extends DurableObject {
  async fetch(request) {
    const { job, attempt } = await request.json();
    check(this.ctx.id.equals(this.env.JOBS.idFromName(attempt)), 'invalid-attempt');
    if (!job) return json(await inspectJob(containerFor(this.ctx), this.ctx.storage, attempt));
    const response = await toSlots(this.env.SLOTS, { claim: attempt });
    if (!response.ok) return json({ error: 'not-reserved' }, 409);
    const outcome = await run(containerFor(this.ctx), job);
    // Keep only evidence for recovery, even if the response to SLOTS is lost.
    if (outcome.measurement)
      await this.ctx.storage.put('receipt', { attempt, measurement: outcome.measurement });
    return json(outcome);
  }
}
export class Slots extends DurableObject {
  async fetch(request) {
    try {
      const storage = this.ctx.storage;
      check(this.ctx.id.equals(this.env.SLOTS.idFromName(name)), 'invalid-scheduler');
      const input = await request.json();
      if (input.command)
        return json(
          await maintain(storage, input.command, async (attempt) => {
            const response = await send(this.env.JOBS, attempt, { attempt });
            return response.ok ? response.json() : null;
          }),
        );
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
