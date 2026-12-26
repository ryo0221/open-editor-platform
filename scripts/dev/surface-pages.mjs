import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { clearTimeout, setTimeout } from 'node:timers';

// Local STEP Host only. Retain serialized pages, never the solver or a client path.
export function surfacePages() {
  const cache = new Map();
  const budget = 64 * 1024 * 1024;
  let bytes = 0;
  function drop(id) {
    const entry = cache.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    bytes -= entry.size;
    cache.delete(id);
  }
  function stage(row) {
    const s = row?.surface;
    if (!s || s.owners?.length <= 6000 || !s.owners) return;
    const count = s.owners.length;
    const pages = [];
    const stride = 512;
    for (let first = 0; first < count; first += stride) {
      const part = { first, mesh: row.mesh, sampleMap: s.sampleMap };
      for (const [k, n] of Object.entries({
        nodes: 18,
        displacement: 18,
        mises: 6,
        principal: 6,
        owners: 1,
      }))
        part[k] = s[k].slice(first * n, (first + stride) * n);
      pages.push(JSON.stringify(part));
    }
    const size = pages.reduce((sum, x) => sum + Buffer.byteLength(x), 0);
    if (size > budget) {
      delete row.surface;
      return;
    }
    while (bytes + size > budget) drop(cache.keys().next().value);
    const id = randomUUID();
    const timer = setTimeout(() => drop(id), 600000);
    timer.unref();
    cache.set(id, { pages, timer, size });
    bytes += size;
    // Keep every linear corner, with its own element's recorded value.
    for (const [k, n] of Object.entries({ nodes: 9, displacement: 9, mises: 3, principal: 3 }))
      s[k] = s[k].filter((_, i) => Math.floor(i / n) % 2 === 0);
    s.triangles = Array.from({ length: count * 3 }, (_, i) => i);
    s.preview = { id, count, stride };
  }
  return {
    prepare(stdout) {
      const root = JSON.parse(stdout);
      for (const row of [root, ...(root.trials ?? []), root.balancedTrial]) stage(row);
      return JSON.stringify(root);
    },
    get(id, page) {
      return Number.isInteger(page) && page >= 0 ? cache.get(id)?.pages[page] : undefined;
    },
  };
}
