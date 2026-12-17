// Miniflare-only binding for the trusted CAD test driver. No public worker
// route. The isolated supervisors stay on the host, outside workerd.
import { DurableObject } from 'cloudflare:workers';
import { check } from '../../../failure.mjs';
import { failure, json } from '../common.mjs';
import { budget, claim, reserve, settle } from './limits.mjs';
import { name } from './transport.mjs';

const entries = [{ kind: 'cad', jobClass: 'heavy' }];
const profile = budget('cad', entries);
export class TestCadSlots extends DurableObject {
  async fetch(request) {
    try {
      check(this.ctx.id.equals(this.env.SLOTS.idFromName(name)), 'invalid-scheduler');
      const storage = this.ctx.storage;
      const { op, record, attempt, fingerprint, outcome } = await request.json();
      if (op === 'reserve') {
        check(
          record.kind === 'cad' &&
            ['create', 'prepare', 'accept', 'save', 'undo', 'geometry'].includes(record.action),
          'resource-limit:class',
          413,
        );
        check(
          Number.isSafeInteger(record.inputBytes) &&
            record.inputBytes > 0 &&
            record.inputBytes <= profile.bytes,
          'resource-limit:input',
          413,
        );
        // The scheduler owns the UTC bucket and the execution profile.
        await reserve(
          storage,
          JSON.parse(this.env.JOB_LIMITS),
          {
            owner: record.owner,
            actor: record.actor,
            requestId: record.requestId,
            kind: record.kind,
            action: record.action,
            attempt: record.attempt,
            fingerprint: record.fingerprint,
            inputBytes: record.inputBytes,
            at: this.env.TEST_NOW ?? Date.now(),
            instance: profile.instance,
          },
          false,
          entries,
        );
        return json({});
      }
      if (op === 'claim') return json(await claim(storage, attempt, fingerprint));
      if (op === 'settle') {
        const saved = await storage.get('attempt:' + attempt);
        check(saved, 'not-reserved', 409);
        await settle(storage, saved, outcome, entries);
        return json({});
      }
      // Inspection is private to this local fixture.
      if (op === 'inspect') {
        const rows = await storage.list();
        return json({
          active: rows.get('active') ?? [],
          attempts: [...rows].filter(([k]) => k.startsWith('attempt:')).map(([, v]) => v),
          results: [...rows].filter(([k]) => k.startsWith('result:')).map(([, v]) => v),
        });
      }
      return json({ error: 'unknown-operation' }, 400);
    } catch (error) {
      return failure(error);
    }
  }
}
