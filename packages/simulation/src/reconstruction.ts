import { facetProblem, type FacetShell, type Vec3 } from '@editor-platform/cad-core';
import {
  checkFemMesh,
  optimizeMaterial,
  encodeFem,
  femSha256,
  type ElasticInput,
  nodesPerElement,
  localFaces,
  type FemMesh,
} from '@editor-platform/geometry-fem';

/** Piecewise linear isosurface of the corner-averaged element field.
 * Clip exterior faces as well, so material reaching the design boundary closes.
 * Each intersection is shared by mesh edge identity, never by proximity. */
export function materialShell(
  mesh: FemMesh,
  density: ArrayLike<number>,
  threshold: number,
  protectedCells: ReadonlySet<number> = new Set(),
): FacetShell {
  checkFemMesh(mesh);
  const stride = nodesPerElement(mesh.type),
    n = mesh.elements.length / stride;
  if (!(threshold > 0 && threshold < 1) || density.length !== n) throw Error('topology-field');
  const values = new Float64Array(mesh.nodes.length / 3),
    counts = new Uint32Array(values.length);
  for (let e = 0; e < n; e++) {
    const x = density[e];
    if (!(x >= 0 && x <= 1)) throw Error('topology-field');
    for (let k = 0; k < 4; k++) {
      const p = mesh.elements[e * stride + k];
      values[p] += x;
      counts[p]++;
    }
  }
  for (let p = 0; p < values.length; p++)
    if (counts[p]) {
      values[p] = values[p] / counts[p] - threshold;
      if (Math.abs(values[p]) < 1e-10) throw Error('threshold-on-vertex');
    }
  // A protected element may share its corners with many low-density neighbours.
  for (const e of protectedCells)
    for (let k = 0; k < 4; k++) values[mesh.elements[e * stride + k]] = 1 - threshold;
  const vertices: Vec3[] = [],
    triangles: Vec3[] = [];
  const ids = new Map<string, number>();
  function vertex(i: number, j = i) {
    const key = i < j ? i + ':' + j : j + ':' + i;
    const existing = ids.get(key);
    if (existing !== undefined) return existing;
    const t = i === j ? 0 : values[i] / (values[i] - values[j]);
    const p = [0, 1, 2].map(
      (k) => mesh.nodes[i * 3 + k] * (1 - t) + mesh.nodes[j * 3 + k] * t,
    ) as Vec3;
    ids.set(key, vertices.length);
    return vertices.push(p) - 1;
  }
  function emit(loop: number[]) {
    for (let i = 2; i < loop.length; i++) triangles.push([loop[0], loop[i - 1], loop[i]]);
    if (triangles.length > 8192) throw Error('facet-count');
  }
  const boundary = new Set(
    Array.from(mesh.boundary.elements, (e, i) => 4 * e + mesh.boundary.localFaces[i]),
  );
  for (let e = 0; e < n; e++) {
    const cut = new Map<number, number>();
    for (let f = 0; f < 4; f++) {
      const face = localFaces[f].map((k) => mesh.elements[stride * e + k]);
      const exposed = boundary.has(e * 4 + f);
      const loop: number[] = [];
      let start: number | undefined, end: number | undefined;
      for (let k = 0; k < 3; k++) {
        const i = face[k],
          j = face[(k + 1) % 3];
        if (values[i] > 0 && exposed) loop.push(vertex(i));
        if (values[i] > 0 !== values[j] > 0) {
          const p = vertex(i, j);
          if (values[i] > 0) end = p;
          else start = p;
          loop.push(p);
        }
      }
      // Reverse the clipped face's new edge on the cap.
      if (start !== undefined && end !== undefined) cut.set(start, end);
      if (exposed) emit(loop);
    }
    if (cut.size) {
      const loop: number[] = [];
      let p = cut.keys().next().value!;
      while (cut.has(p)) {
        loop.push(p);
        const next = cut.get(p)!;
        cut.delete(p);
        p = next;
      }
      if (p !== loop[0] || cut.size) throw Error('facet-open');
      emit(loop);
    }
  }
  const shell = { vertices, triangles };
  const issue = facetProblem(shell);
  if (issue) throw Error(issue);
  return shell;
}

export type TopologyResult = ReturnType<typeof topologyResult>;
export function topologyResult(
  input: ElasticInput,
  options: { fraction: number; iterations: number; threshold: number },
) {
  const { mesh } = input;
  const tags = new Set([
    ...input.constraints.flatMap((c) => c.faces),
    ...input.loads.flatMap((l) => ('faces' in l ? l.faces : [])),
  ]);
  const edges = [
    ...input.constraints.flatMap((c) => c.edges),
    ...input.loads.flatMap((l) => ('edges' in l ? l.edges : [])),
  ];
  const nodes = new Set(
    edges.flatMap((i) =>
      Array.from(mesh.edges.nodes.subarray(mesh.edges.offsets[i], mesh.edges.offsets[i + 1])),
    ),
  );
  const preserve = new Set<number>();
  mesh.boundary.tags.forEach((tag, i) => {
    if (tags.has(tag)) preserve.add(mesh.boundary.elements[i]);
  });
  if (nodes.size)
    mesh.elements.forEach((p, i) => {
      if (nodes.has(p)) preserve.add(Math.floor(i / nodesPerElement(mesh.type)));
    });
  const meshHash = femSha256(encodeFem(mesh));
  const out = optimizeMaterial(input, { ...options, preserve: [...preserve] });
  const metadata = {
    meshHash,
    options,
    converged: out.converged,
    history: out.history,
    volume: out.volume,
    density: Array.from(out.density),
  };
  if (!out.converged)
    return { ...metadata, diagnostic: 'topology-not-converged', shell: undefined };
  try {
    return {
      ...metadata,
      shell: materialShell(mesh, out.density, options.threshold, preserve),
      diagnostic: undefined,
    };
  } catch (e) {
    return { ...metadata, diagnostic: (e as Error).message, shell: undefined };
  }
}
