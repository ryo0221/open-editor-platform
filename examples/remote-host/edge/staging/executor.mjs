import { check } from '../../failure.mjs';
import { bytes, budget } from './jobs/limits.mjs';
import { toSlots } from './jobs/transport.mjs';
// One instance per dispatch, never shared across requests.
export function executor(slots, owner) {
  let reservation;
  async function acquire(input) {
    check(slots, 'executor-unavailable', 503);
    const response = await toSlots(slots, { owner, ...input });
    const result = await response.json();
    check(response.ok, result.error, response.status);
    check(result.attempt, 'missing-reservation', 503);
    reservation = {
      request: input.requestId,
      ceiling: budget(input.job?.kind).bytes,
      action: input.job?.task ?? 'reject',
      attempt: result.attempt,
    };
    return result.data;
  }
  return {
    async execute(subject, job, signal, requestId) {
      check(subject === owner && !signal?.aborted, 'cancelled', 409);
      return acquire({ job, actor: job.actor, requestId });
    },
    async authorize(plan) {
      const storageBytes = plan.storedBytes ?? bytes(plan.writes);
      check(
        storageBytes <= (reservation?.ceiling ?? budget().bytes),
        'resource-limit:storage',
        413,
      );
      const actor = plan.user.role + '/' + plan.user.id;
      if (plan.action === 'reject') await acquire({ storageBytes, actor, requestId: plan.request });
      check(
        reservation && reservation.request === plan.request && reservation.action === plan.action,
        'missing-reservation',
        503,
      );
      plan.usage = { attempt: reservation.attempt, storageBytes };
      reservation = undefined;
    },
  };
}
