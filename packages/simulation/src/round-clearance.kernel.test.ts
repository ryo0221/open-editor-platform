import { expect, it } from 'vitest';
import { simplifyFacets, type Vec3 } from '@editor-platform/cad-core';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.env.CAD_CLEARANCE_DIR;
it.skipIf(!dir)(
  'retains the 0.24 mm wall of a dense closed cavity before STEP rounding',
  () => {
    const job = JSON.parse(readFileSync(join(dir!, 'thin.input.json'), 'utf8'));
    const source = job.shell as { vertices: Vec3[]; triangles: Vec3[] };
    const vertices: Vec3[] = [],
      triangles: Vec3[] = [];
    const lookup = new Map<string, number>();
    const n = 19;
    for (const tri of source.triangles) {
      const [a, b, c] = tri.map((i) => source.vertices[i]!);
      const at = (i: number, j: number) => {
        const v = a!.map((x, k) => x + ((b![k]! - x) * i) / n + ((c![k]! - x) * j) / n) as Vec3;
        const key = v.map((x) => Math.round(x * 1e9)).join();
        if (!lookup.has(key)) lookup.set(key, vertices.push(v) - 1);
        return lookup.get(key)!;
      };
      for (let i = 0; i < n; i++)
        for (let j = 0; i + j < n; j++) {
          triangles.push([at(i, j), at(i + 1, j), at(i, j + 1)]);
          if (i + j + 1 < n) triangles.push([at(i + 1, j), at(i + 1, j + 1), at(i, j + 1)]);
        }
    }
    const locked = new Set(vertices.flatMap(([x], i) => (x === -15 ? [i] : [])));
    const reduced = simplifyFacets({ vertices, triangles }, locked, 8192, 1e-8, 1e-7);
    expect(reduced.before).toBe(8664);
    expect(reduced.topology).toEqual({ shells: 2, handles: 0 });
    expect(reduced.originalTopology).toEqual(reduced.topology);
    expect(reduced.protectedFaces).toBe(722);
    const shell = reduced.shell;
    const protectedFaces = shell.triangles.flatMap((t, i) =>
      t.every((k) => shell.vertices[k]![0] === -15) ? [i] : [],
    );
    expect(protectedFaces.length).toBe(722);
    writeFileSync(
      join(dir!, 'dense.input.json'),
      JSON.stringify({ shell, protected: protectedFaces, radius: 0.4 }),
    );
  },
  300000,
);
