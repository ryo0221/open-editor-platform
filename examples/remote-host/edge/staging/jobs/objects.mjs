import { hold, unused } from './accounting.mjs';
import { DurableObject } from 'cloudflare:workers';
import { createHash, randomUUID } from 'node:crypto';
import { failure, json } from '../common.mjs';
import { check } from '../../../failure.mjs';
import { maintain, inspectJob } from './maintenance.mjs';
import { run } from './run.mjs';
import { containerFor } from './machine.mjs';
import { admission, bytes, reserve, claim, settle } from './limits.mjs';

import { name, send, toSlots } from './transport.mjs';

const fingerprint = (job) => createHash('sha256').update(JSON.stringify(job)).digest('hex');
export class Job extends DurableObject {
  async fetch(request) {
    const { job, attempt, stopOnly } = await request.json();
    check(this.ctx.id.equals(this.env.JOBS.idFromName(attempt)), 'invalid-attempt');
    if (!job)
      return json(await inspectJob(containerFor(this.ctx), this.ctx.storage, attempt, stopOnly));
    const response = await toSlots(this.env.SLOTS, {
      claim: attempt,
      fingerprint: fingerprint(job),
    });
    if (!response.ok) return json({ error: 'not-reserved' }, 409);
    // Keep this synchronous through machine.start() so abandon cannot interleave.
    if (this.ctx.storage.kv.get('launch-blocked')) return json({ error: 'launch-blocked' }, 409);
    const outcome = await run(containerFor(this.ctx), job);
    // Keep only evidence for recovery, even if the response to SLOTS is lost.
    if (outcome.measurement)
      await this.ctx.storage.put('receipt', {
        attempt,
        kind: job.kind,
        measurement: outcome.measurement,
      });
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
          await maintain(storage, input.command, async (attempt, stopOnly) => {
            const response = await send(this.env.JOBS, attempt, { attempt, stopOnly });
            return response.ok ? response.json() : null;
          }),
        );
      if (input.claim)
        return json({}, (await claim(storage, input.claim, input.fingerprint)) ? 200 : 409);
      const { owner, job, requestId, storageBytes, actor } = input;
      const attempt = randomUUID();
      const action = job?.task ?? 'reject';
      const profile = job && admission(job);
      const record = {
        owner,
        attempt,
        actor,
        action,
        requestId,
        at: Date.now(),
        ...(job
          ? {
              inputBytes: bytes(job),
              fingerprint: fingerprint(job),
              kind: job.kind,
              instance: profile.instance,
            }
          : { storageBytes }),
      };
      const space = await reserve(storage, JSON.parse(this.env.JOB_LIMITS || 'null'), record, true);
      try {
        await hold(this.env.DB, record, space);
      } catch (error) {
        if (job)
          await settle(storage, record, undefined).catch((e) => {
            if (e.message !== 'job-not-started') throw e;
          });
        throw error;
      }
      if (!job) return json({ attempt });
      let outcome;
      try {
        const response = await send(this.env.JOBS, attempt, { job, attempt });
        if (response.ok) outcome = await response.json();
      } catch {
        // Only claim state and stop evidence can disambiguate a lost response.
        outcome = undefined;
      }
      try {
        await settle(storage, record, outcome);
      } catch (error) {
        if (error.message === 'job-not-started') await unused(this.env.DB, attempt);
        throw error;
      }
      if (outcome?.error) await unused(this.env.DB, attempt);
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
