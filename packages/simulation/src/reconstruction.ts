import {
  fitFacets,
  facetRegions,
  facetVolume,
  simplifyFacets,
  inspectThickness,
  type inspectCadWall,
  facetProblem,
  type FacetShell,
  type Vec3,
} from '@editor-platform/cad-core';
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
function extract(
  mesh: FemMesh,
  density: ArrayLike<number>,
  threshold: number,
  protectedCells: ReadonlySet<number> = new Set(),
  simplify = false,
  deviation = 1e-7,
  volumeTolerance = 1e-5,
  minimumWall = 0,
) {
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
  const origins: number[] = [],
    locked = new Set<number>();
  function emit(loop: number[], tag = -1, lock = false) {
    if (lock) for (const j of loop) locked.add(j);
    for (let i = 2; i < loop.length; i++) origins.push(tag);
    for (let i = 2; i < loop.length; i++) triangles.push([loop[0], loop[i - 1], loop[i]]);
    if (triangles.length > (simplify ? 65536 : 8192))
      throw Error(
        'facet-count: ≥' +
          triangles.length +
          ' faces / ' +
          vertices.length +
          ' vertices; limit 8192. メッシュを粗くしてください',
      );
  }
  const boundary = new Map<number, number>();
  mesh.boundary.elements.forEach((e, i) =>
    boundary.set(4 * e + mesh.boundary.localFaces[i], mesh.boundary.tags[i]),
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
      if (exposed) emit(loop, boundary.get(e * 4 + f), protectedCells.has(e));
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
  if (!triangles.length) throw Error('facet-empty: しきい値を下げてください');
  const shell: FacetShell = { vertices, triangles };
  if (simplify && (triangles.length > 8192 || vertices.length > 8192)) {
    const {
      shell: small,
      kept,
      ...reduction
    } = simplifyFacets(shell, locked, 8192, deviation, volumeTolerance, minimumWall);
    return {
      shell: small,
      origins: kept.map((i) => origins[i]),
      lockedFaces: kept.map((i) => triangles[i].every((j) => locked.has(j))),
      reduction,
      wallBefore: minimumWall ? inspectThickness(shell, minimumWall, 2) : undefined,
    };
  }
  const issue = facetProblem(shell);
  if (issue) throw Error(issue);
  return {
    shell,
    origins,
    lockedFaces: triangles.map((t) => t.every((j) => locked.has(j))),
    reduction: undefined,
    wallBefore: undefined,
  };
}

export function materialShell(
  mesh: FemMesh,
  density: ArrayLike<number>,
  threshold: number,
  protectedCells?: ReadonlySet<number>,
): FacetShell {
  return extract(mesh, density, threshold, protectedCells).shell;
}
export interface TopologyOptions {
  fraction: number;
  iterations: number;
  threshold: number;
  automatic?: boolean;
  tolerance?: number;
  filterRadius?: number;
  minimumWall?: number;
  simplify?: boolean;
  fit?: boolean;
  deviation?: number;
  volumeTolerance?: number;
}
export function selectShell(
  mesh: FemMesh,
  density: ArrayLike<number>,
  preserve: Set<number>,
  total: number,
  options: TopologyOptions,
) {
  const tolerance = options.tolerance ?? 0.01;
  if (
    !(
      tolerance >= 0 &&
      tolerance <= 1 &&
      total > 0 &&
      options.threshold > 0 &&
      options.threshold < 1
    )
  )
    throw Error('volume-settings');
  let low = 0,
    high = 1,
    reason = 'volume-unreachable';
  let best:
    | (ReturnType<typeof extract> & {
        threshold: number;
        fraction: number;
        error: number;
      })
    | undefined;
  for (let i = 0; i < (options.automatic ? 24 : 1); i++) {
    const threshold = i === 0 ? options.threshold : i < 16 ? (low + high) / 2 : (i - 15) / 9;
    try {
      const candidate = extract(
        mesh,
        density,
        threshold,
        preserve,
        options.simplify,
        options.deviation,
        options.volumeTolerance,
        options.minimumWall,
      );
      const fraction = facetVolume(candidate.shell) / total,
        error = Math.abs(fraction - options.fraction);
      if (!best || error < best.error) best = { ...candidate, threshold, fraction, error };
      if (error <= tolerance) break;
      if (fraction > options.fraction) low = threshold;
      else high = threshold;
    } catch (e) {
      reason = (e as Error).message;
      if (reason.startsWith('facet-empty')) high = threshold;
      else if (reason === 'threshold-on-vertex') low = threshold + 1e-9;
      else if (i < 16) high = threshold;
    }
  }
  if (!best) throw Error(reason);
  return {
    ...best,
    diagnostic:
      best.error > tolerance ? '目標許容差外（保護領域・有効な外皮の制約） ' + reason : undefined,
  };
}
export type TopologyResult = ReturnType<typeof topologyResult>;
export function topologyResult(input: ElasticInput, options: TopologyOptions) {
  if (
    ![options.minimumWall ?? 0, options.volumeTolerance ?? 0, options.deviation ?? 0].every(
      (x) => Number.isFinite(x) && x >= 0,
    )
  )
    throw Error('topology-tolerance');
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
  // Retain actual isosurfaces only. Preview extraction failure cannot invalidate a solve.
  const stride = Math.max(1, Math.ceil(options.iterations / 12));
  const snapshots: { step: number; shell?: FacetShell }[] = [];
  let remaining = 48000;
  const out = optimizeMaterial(input, {
    ...options,
    preserve: [...preserve],
    snapshots: {
      stride,
      receive(step, density) {
        const sample: { step: number; shell?: FacetShell } = { step };
        snapshots.push(sample);
        if (remaining <= 0 || density.length > 50000) return;
        try {
          const shell = materialShell(mesh, density, options.threshold, preserve);
          const size = shell.vertices.length + shell.triangles.length;
          if (size <= remaining) {
            sample.shell = shell;
            remaining -= size;
          }
        } catch {
          /* No valid shell at the fixed preview threshold. Leave an explicit gap. */
        }
      },
    },
  });
  const metadata = {
    meshHash,
    cadWall: undefined as ReturnType<typeof inspectCadWall>[] | undefined,
    recheck: undefined as import('@editor-platform/simulation-core').SimulationDocument | undefined,
    transferError: undefined as string | undefined,
    preserve: [...preserve],
    options,
    converged: out.converged,
    history: out.history,
    snapshots,
    stride,
    volume: out.volume,
    designVolume: out.total,
    continuousFraction: out.volume / out.total,
    cadVolume: undefined as number | undefined,
    cadFraction: undefined as number | undefined,
    cadDelta: undefined as number | undefined,
    density: Array.from(out.density),
  };
  if (!out.converged)
    return {
      ...metadata,
      diagnostic: 'topology-not-converged',
      shell: undefined,
    };
  try {
    const selected = selectShell(mesh, out.density, preserve, out.total, options);
    const regions = facetRegions(selected.shell);
    let fit: ReturnType<typeof fitFacets> | undefined, fitError: string | undefined;
    if (options.fit)
      try {
        if (regions.length !== 1 || regions[0].length !== 1) throw Error('fit-multiple-shells');
        const limits: [number, number] = [options.deviation ?? 0.1, options.volumeTolerance ?? 1];
        const candidate = fitFacets(selected.shell, ...limits);
        // A changed analytic or curved patch must not replace a preserved load/support facet.
        if (
          candidate.deviation > 1e-9 &&
          selected.shell.triangles.some((_, i) => {
            if (!selected.lockedFaces[i]) return false;
            const face = candidate.faces[i];
            if (candidate.kind === 'spline') return face === 'top';
            if (candidate.kind === 'cylinder') return face === 'side';
            if (!face.startsWith('patch:')) return false;
            const net = candidate.patches![Number(face.slice(6))];
            return (
              Math.hypot(
                ...net[0][0].map((q, k) => q + net[3][3][k] - net[0][3][k] - net[3][0][k]),
              ) > 1e-9
            );
          })
        )
          throw Error('fit-protected-face');
        fit = candidate;
        if (
          selected.error <= (options.tolerance ?? 0.01) &&
          Math.abs(fit.volume / out.total - options.fraction) > (options.tolerance ?? 0.01)
        ) {
          fit = undefined;
          throw Error('fit-volume-fraction');
        }
        selected.shell.fit = limits;
      } catch (e) {
        fitError = (e as Error).message;
      }
    return {
      ...metadata,
      ...selected,
      protectedFaces: selected.origins.flatMap((tag, i) =>
        tags.has(tag) || (nodes.size > 0 && selected.lockedFaces[i]) ? [i] : [],
      ),
      fit,
      fitError,
      bodyId: 'topo-' + meshHash.slice(7, 19) + '-' + Math.round(selected.threshold * 1e8),
      bodies: regions.length,
      cavities: regions.reduce((n, r) => n + r.length - 1, 0),
      thickness: options.minimumWall
        ? inspectThickness(selected.shell, options.minimumWall, 2)
        : undefined,
    };
  } catch (e) {
    return { ...metadata, diagnostic: (e as Error).message, shell: undefined };
  }
}
