// Save only changes to existing numeric parameters. Replay them through the
// model on both sides. No snapshot, new feature or kernel input crosses here.
import { applyCadOperation } from '@editor-platform/cad-core';

export function applyDimensions(kind, before, operations) {
  if (
    kind !== 'cad' ||
    before.joints.length ||
    !Array.isArray(operations) ||
    !operations.length ||
    operations.length > before.parameters.length
  )
    throw Error('invalid-batch');
  const seen = new Set();
  let result = before;
  for (const { id, version, input } of operations) {
    const { parameterId, value } = input;
    if (
      id !== 'owner.dimension' ||
      version !== '1' ||
      Object.keys(input).length !== 2 ||
      seen.has(parameterId) ||
      !Number.isFinite(value) ||
      !before.parameters.some(
        (p) => p.id === parameterId && Number.isFinite(p.value) && p.value !== value,
      )
    )
      throw Error('not-writable');
    seen.add(parameterId);
    result = applyCadOperation(result, { type: 'setParameter', parameterId, value });
  }
  return result;
}

export function dimensions(before, after) {
  const operations = [];
  for (const { id, value } of after.parameters) {
    if (before.parameters.find((p) => p.id === id)?.value !== value)
      operations.push({ id: 'owner.dimension', version: '1', input: { parameterId: id, value } });
  }
  const replayed = applyDimensions('cad', before, operations);
  if (JSON.stringify(replayed) !== JSON.stringify(after)) throw Error('unsupported-change');
  return operations;
}
