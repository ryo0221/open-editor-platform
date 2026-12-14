// Local owner only. This is not an agent operation or a replacement for a
// prepared record. A batch is conditional on the exact signed source version.
import { documentKind } from '@editor-platform/document/kind';
import { slideKind } from '@editor-platform/slide/kind';
import { scheduleKind } from '@editor-platform/schedule/kind';
import { estimateKind } from '@editor-platform/estimate/kind';
import { ladderKind } from '@editor-platform/ladder/kind';
import { designKind } from '@editor-platform/design/kind';
import { animationKind } from '@editor-platform/animation/kind';
import { factoryIds } from '@editor-platform/factory-core';
import { factoryKind } from '@editor-platform/factory/kind';
// A validated snapshot alone cannot prove continuity with retired IDs.
// A native draft can add then remove an item before it first reaches storage.
function retainsFactoryIds(before, result) {
  const ids = factoryIds(result);
  const retired = new Set(result.retiredIds);
  return (
    [...factoryIds(before)].every((id) => ids.has(id)) &&
    (before.retiredIds ?? []).every((id) => retired.has(id))
  );
}
const contracts = [
  [
    factoryKind,
    [
      'name',
      'products',
      'objects',
      'links',
      'calendars',
      'workerPools',
      'paths',
      'fleets',
      'run',
      'experiment',
      'retiredIds',
    ],
    undefined,
    retainsFactoryIds,
  ],
  [animationKind, ['compositions']],
  [
    designKind,
    ['elements', 'pagination', 'components', 'styles', 'schemaVersion'],
    (before, result, changed) =>
      (before.schemaVersion === 2 &&
        result.schemaVersion === 3 &&
        // Native deletion retains v3 even if the last stroke is gone.
        // A schema-only write is still forbidden. The kind validates all elements.
        changed.has('elements') &&
        JSON.stringify(before.elements) !== JSON.stringify(result.elements)) ||
      ([2, 3].includes(before.schemaVersion) &&
        result.schemaVersion === 4 &&
        changed.has('pagination') &&
        // Detaching a division leaves native panel geometry and the v2 page model.
        result.pagination?.schemaVersion === 2),
  ],
  [documentKind, ['blocks', 'page']],
  // Native motion and export commands promote legacy decks to v3.
  // Never expose a free schema switch or the v4 citation format.
  [
    slideKind,
    ['width', 'height', 'slides', 'exportSettings', 'schemaVersion'],
    (before, result, changed) =>
      [1, 2].includes(before.schemaVersion) &&
      result.schemaVersion === 3 &&
      (changed.has('slides') || changed.has('exportSettings')),
  ],
  [scheduleKind(() => 'UTC'), ['timeZone', 'events']],
  // Native owner controls also edit currency and planning. Never grant the
  // agent those fields, or let either surface replace retained provenance.
  [
    estimateKind,
    [
      'title',
      'description',
      'currency',
      'rounding',
      'quantities',
      'rates',
      'lines',
      'adjustments',
      'scenarios',
      'workRules',
      'workPlan',
    ],
  ],
  [ladderKind, ['name', 'scanMs', 'variables', 'rungs']],
];
export function contract(kind) {
  const entry = contracts.find(([d]) => d.kind === kind);
  if (!entry) throw Error('unsupported-editor');
  return entry;
}
export function serialize(kind, before, after) {
  const ops = [];
  for (const field of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (JSON.stringify(before[field]) === JSON.stringify(after[field])) continue;
    ops.push({
      id: 'owner.field',
      version: '1',
      input: { field, ...(after[field] === undefined ? {} : { value: after[field] }) },
    });
  }
  if (ops.length) applyOwner(kind, before, ops);
  return ops;
}
export function applyOwner(kind, before, ops) {
  const [definition, fields, upgrade, validTransition] = contract(kind);
  const result = { ...before };
  const changed = new Set();
  if (!Array.isArray(ops) || !ops.length || ops.length > fields.length)
    throw Error('invalid-batch');
  for (const { id, version, input } of ops) {
    const { field } = input;
    if (
      id !== 'owner.field' ||
      version !== '1' ||
      !fields.includes(field) ||
      changed.has(field) ||
      Object.keys(input).some((k) => !['field', 'value'].includes(k))
    )
      throw Error('not-writable');
    changed.add(field);
    if (Object.hasOwn(input, 'value')) result[field] = input.value;
    else delete result[field];
  }
  if (changed.has('schemaVersion') && !upgrade?.(before, result, changed))
    throw Error('invalid-upgrade');
  if (!definition.validate(result) || definition.operations?.checkChange?.(before, result)?.length)
    throw Error('invalid-content');
  if (validTransition && !validTransition(before, result)) throw Error('invalid-content');
  return result;
}
