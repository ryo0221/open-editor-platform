import { isDeepStrictEqual } from 'node:util';

// Compare the catalog from a trusted earlier build. Semantic changes in adapters
// still need review. Neither schema hashes nor version numbers can detect those.
function declarations(catalog) {
  if (catalog.format !== 'oep.agent-operations-catalog@1')
    throw Error('Unsupported catalog format');
  const list = new Map();
  for (const row of catalog.kinds) {
    const ops = [...(row.operations ?? [])];
    if (row.contentPatch) {
      const shared = catalog.sharedOperations.find((x) => x.id === 'content.patch');
      if (!shared) throw Error('Missing content.patch');
      ops.push({ ...shared, writable: row.contentPatch.writable });
    }
    for (const op of ops) {
      const key = row.kind + '/' + op.id;
      if (list.has(key)) throw Error('Duplicate ' + key);
      if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(op.version))
        throw Error('Invalid version for ' + key);
      list.set(key, op);
    }
  }
  return list;
}
// Only widen an existing schema in a minor release. Check nested fields and
// arrays too. Adding an optional object property leaves existing requests valid.
function narrows(before, after) {
  if (!before || !after) return before !== after;
  if (before.type !== after.type) return true;
  if (after.enum && (!before.enum || before.enum.some((value) => !after.enum.includes(value))))
    return true;
  for (const key of ['minimum', 'minItems', 'minLength'])
    if ((after[key] ?? -Infinity) > (before[key] ?? -Infinity)) return true;
  for (const key of ['maximum', 'maxItems', 'maxLength'])
    if ((after[key] ?? Infinity) < (before[key] ?? Infinity)) return true;
  if (after.required?.some((p) => !before.required?.includes(p))) return true;
  return (
    narrows(before.items, after.items) ||
    Object.entries(before.properties ?? {}).some(
      ([name, schema]) =>
        !Object.hasOwn(after.properties ?? {}, name) || narrows(schema, after.properties[name]),
    )
  );
}
export function checkVersions(previous, current) {
  const next = declarations(current);
  if (!previous) return;
  for (const [key, before] of declarations(previous)) {
    const after = next.get(key);
    if (!after) throw Error('Removed operation requires migration review: ' + key);
    const [a, b, c] = before.version.split('.').map(BigInt);
    const [x, y, z] = after.version.split('.').map(BigInt);
    if (x < a || (x === a && (y < b || (y === b && z < c))))
      throw Error('Version went backwards: ' + key);
    if (x !== a) continue;
    const lost = before.writable?.some((p) => !after.writable?.includes(p));
    if (lost || narrows(before.inputSchema, after.inputSchema))
      throw Error('Breaking change requires major: ' + key);
    if (
      y === b &&
      (!isDeepStrictEqual(before.inputSchema, after.inputSchema) ||
        !isDeepStrictEqual(before.writable, after.writable))
    )
      throw Error('Contract change requires minor or major: ' + key);
  }
}
