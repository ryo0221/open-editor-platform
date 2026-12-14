// Local owner only. This is not an agent operation or a replacement for a
// prepared record. A batch is conditional on the exact signed source version.
import { documentKind } from '@editor-platform/document/kind';
import { slideKind } from '@editor-platform/slide/kind';
import { scheduleKind } from '@editor-platform/schedule/kind';
import { estimateKind } from '@editor-platform/estimate/kind';
import { ladderKind } from '@editor-platform/ladder/kind';
const contracts = [
  [documentKind, ['blocks', 'page']],
  [slideKind, ['width', 'height', 'slides']],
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
  const [definition, fields] = contract(kind);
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
  if (!definition.validate(result) || definition.operations?.checkChange?.(before, result)?.length)
    throw Error('invalid-content');
  return result;
}
