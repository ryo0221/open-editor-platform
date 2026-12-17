// Offline CAD Host only. Use the staging publication triggers in the same
// database as the owner session, receipt and immutable versions.
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { URL } from 'node:url';
import { check } from '../../../failure.mjs';
import { bodies } from '../bodies.mjs';
import { budget } from './limits.mjs';

export async function installCadStorage(db) {
  for (const id of ['0001', '0002', '0003', '0004']) {
    const sql = await readFile(new URL('../migrations/' + id + '.sql', import.meta.url), 'utf8');
    await db.batch(
      sql
        .trim()
        .split(/;\n\n/)
        .map((s) => db.prepare(s)),
    );
  }
}

// One instance per dispatch. Only a successful model invocation can supply
// the publication attempt. Independent geometry checks never replace it.
export function cadPublication({ owner, jobs, slots, db, bucket, sign }) {
  const bodyStore = bodies({ DB: db, BODIES: bucket }, owner, sign);
  let reservation;
  let started = false;
  return {
    loadBody: bodyStore.load,
    async isolated(subject, job, signal, requestId) {
      check(subject === owner && !started, 'invalid-reservation', 409);
      started = true;
      const { record, data } = await jobs.runModel(subject, job, signal, requestId);
      reservation = record;
      return data;
    },
    async authorize(plan) {
      const actor = plan.user.role + '/' + plan.user.id;
      check(plan.user.owner === owner, 'invalid-reservation', 409);
      // As in staging, compute the signed references and object lengths
      // locally. No object may be uploaded until the full plan fits.
      const upload = bodyStore.plan(plan);
      const storageBytes = plan.storedBytes;
      if (plan.action === 'reject' && !started) {
        check(storageBytes <= budget().bytes, 'resource-limit:storage', 413);
        started = true;
        const record = {
          owner,
          actor,
          action: 'reject',
          kind: 'cad',
          requestId: plan.request,
          attempt: randomUUID(),
          storageBytes,
        };
        const { ceiling } = await slots.reserve(record);
        reservation = { ...record, ceiling };
      }
      check(
        reservation &&
          reservation.actor === actor &&
          reservation.requestId === plan.request &&
          reservation.action === plan.action,
        'missing-reservation',
        503,
      );
      check(storageBytes <= reservation.ceiling, 'resource-limit:storage', 413);
      plan.usage = { attempt: reservation.attempt, storageBytes };
      reservation = undefined;
      await upload();
    },
  };
}
