const reservedKeys = new Set(['__proto__', 'prototype', 'constructor']);
/** Plain JSON data only: no accessors, symbols, prototypes, holes, cycles or non-finite numbers. */
export function jsonProblems(value: unknown, path: string): string[] {
  const problems: string[] = [];
  const seen = new Set<object>();
  function walk(v: unknown, at: string, depth: number) {
    if (problems.length) return;
    if (depth > 24) return void problems.push(`${at}: too deep`);
    if (v === null || typeof v === 'boolean' || typeof v === 'string') return;
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) problems.push(`${at}: not a finite number`);
      return;
    }
    if (!v || typeof v !== 'object' || seen.has(v)) return void problems.push(`${at}: not JSON`);
    const proto = Object.getPrototypeOf(v);
    if (proto !== (Array.isArray(v) ? Array.prototype : Object.prototype) && proto !== null)
      return void problems.push(`${at}: not plain data`);
    if (Object.getOwnPropertySymbols(v).length) return void problems.push(`${at}: not JSON`);
    const descriptors = Object.getOwnPropertyDescriptors(v);
    if (Array.isArray(v))
      for (let i = 0; i < v.length; i++)
        if (!Object.hasOwn(v, i)) return void problems.push(`${at}: sparse array`);
    seen.add(v);
    for (const [key, d] of Object.entries(descriptors)) {
      if (Array.isArray(v) && key === 'length') continue;
      if (!d.enumerable || !('value' in d) || d.value === undefined)
        return void problems.push(`${at}.${key}: not JSON`);
      if (!Array.isArray(v) && reservedKeys.has(key))
        return void problems.push(`${at}: reserved key ${key}`);
      walk(d.value, Array.isArray(v) ? `${at}[${key}]` : `${at}.${key}`, depth + 1);
    }
    seen.delete(v);
  }
  walk(value, path, 0);
  return problems;
}
