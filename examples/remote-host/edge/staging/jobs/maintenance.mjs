import { check } from '../../../failure.mjs';
import { abandonRefusal, measured } from './limits.mjs';
import { confirmStop } from './run.mjs';

// Only the scheduled handler calls this. Never accept a command from an HTTP
// request. Retrying after a lost D1 acknowledgement must not repeat a transition.
export async function poll(db, submit) {
  const command = await db
    .prepare('SELECT seq,op,attempt,generation FROM slot_command WHERE reply IS NULL LIMIT 1')
    .first();
  if (!command) return;
  const response = await submit({ command });
  check(response.ok, 'maintenance-unavailable', 503);
  const reply = await response.json();
  check(reply.seq === command.seq, 'maintenance-conflict', 409);
  await db
    .prepare(
      'UPDATE slot_command SET reply=? WHERE seq=? AND reply IS NULL AND op=? AND attempt IS ? AND generation IS ?',
    )
    .bind(JSON.stringify(reply), command.seq, command.op, command.attempt, command.generation)
    .run();
}

// Read the terminal receipt from this attempt's own Job. No caller-supplied
// measurements, identifiers of other jobs, executable input or result content.
export async function inspectJob(machine, storage, attempt, stopOnly = false) {
  if (stopOnly) {
    // A successful claim reply may still be in flight. Block that launch on
    // this attempt's Job before inspecting, even if the inspection later fails.
    storage.kv.put('launch-blocked', true);
    await confirmStop(machine);
    return { attempt, stopped: true, launchBlocked: true };
  }
  const receipt = await storage.get('receipt');
  if (
    receipt?.attempt !== attempt ||
    !measured(receipt.measurement, receipt.kind) ||
    machine?.running !== false ||
    (await machine.inspect()) !== null ||
    machine.running !== false
  )
    return null;
  return receipt;
}

export async function maintain(storage, command, inspect) {
  const { seq, op, attempt, generation } = command;
  check(Number.isSafeInteger(seq) && seq > 0, 'invalid-command');
  let receipt;
  // Never perform a network call inside a retryable storage transaction.
  if (
    (op === 'reconcile' || op === 'abandon') &&
    generation &&
    (await storage.get('pause')) === generation &&
    (await storage.get('active'))?.some((x) => x.attempt === attempt && x.claimed === true) &&
    (op !== 'abandon' || (await storage.get('result:' + attempt))?.result === 'unconfirmed')
  ) {
    try {
      receipt = await inspect(attempt, op === 'abandon');
    } catch {
      receipt = null;
    }
  }
  return storage.transaction(async (tx) => {
    const last = await tx.get('last-command');
    if (last?.seq === seq) {
      check(
        last.op === op && last.attempt === attempt && last.generation === generation,
        'maintenance-conflict',
        409,
      );
      return last.reply;
    }
    check(!last || last.seq < seq, 'maintenance-conflict', 409);
    let pause = (await tx.get('pause')) ?? null;
    let active = (await tx.get('active')) ?? [];
    let result = 'refused',
      reason;
    if (op === 'pause') {
      pause = pause ?? seq;
      await tx.put('pause', pause);
      result = 'paused';
    } else if (op === 'status') result = 'status';
    else if (op === 'abandon') {
      reason = await abandonRefusal(tx, active, pause, command, receipt);
      if (!reason) {
        await tx.put('recovery:' + attempt, {
          by: 'operator',
          reason: 'abandoned-unmeasured',
          at: Date.now(),
          generation,
        });
        active = active.filter((x) => x.attempt !== attempt);
        await tx.put('active', active);
        result = 'abandoned';
      }
    } else if (pause && pause === generation) {
      if (op === 'resume') {
        pause = null;
        await tx.put('pause', null);
        result = 'resumed';
      } else if (op === 'reconcile') {
        const row = active.find((x) => x.attempt === attempt);
        const record = await tx.get('attempt:' + attempt);
        const prior = await tx.get('result:' + attempt);
        const recovery = await tx.get('recovery:' + attempt);
        if (!row && recovery?.reason === 'abandoned-unmeasured') result = 'released';
        else if (
          row &&
          record?.attempt === attempt &&
          record.owner === row.owner &&
          (!prior || prior.result === 'unconfirmed') &&
          !recovery
        ) {
          const unstarted = row.claimed === false && !prior;
          const confirmed =
            row.claimed === true &&
            receipt?.attempt === attempt &&
            measured(receipt.measurement, record.kind);
          if (unstarted || confirmed) {
            result = unstarted ? 'not-started' : 'stopped';
            await tx.put('recovery:' + attempt, {
              seq,
              attempt,
              at: Date.now(),
              result,
              measurement: confirmed ? receipt.measurement : null,
            });
            active = active.filter((x) => x !== row);
            await tx.put('active', active);
          } else result = 'unconfirmed';
        }
      }
    }
    const reply = {
      seq,
      result,
      ...(reason && { reason }),
      pause,
      active: active.map(({ attempt, claimed }) => ({ attempt, claimed })),
      at: Date.now(),
    };
    await tx.put('last-command', { seq, op, attempt, generation, reply });
    return reply;
  });
}
