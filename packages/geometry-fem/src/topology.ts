import { nodesPerElement } from './fem';
import {
  gaussPoints,
  assembleStiffness,
  prepareElastic,
  shapeGradients,
  type ElasticInput,
} from './elastic';
import { pcg } from './sparse';

/**
 * Small-strain compliance minimisation on tet4 and tet10 meshes. The continuous field guides
 * reconstruction only. The reconstructed CAD needs its own verified analysis.
 */
export function optimizeMaterial(
  input: ElasticInput,
  options: {
    fraction: number;
    iterations: number;
    preserve?: number[];
    /** Optional output observer. A copy is supplied only for sampled, solved states. */
    snapshots?: { stride: number; receive(step: number, density: Float64Array): void };
    filterRadius?: number;
  },
) {
  const { mesh, material, solver } = input;
  const { fraction, iterations, preserve = [] } = options;
  const npe = nodesPerElement(mesh.type);
  const n = mesh.elements.length / npe;
  if (
    !Number.isInteger(n) ||
    !n ||
    input.thermal ||
    input.masses?.length ||
    input.loads.some((l) => l.kind === 'gravity') ||
    !(fraction > 0 && fraction < 1) ||
    !Number.isInteger(iterations) ||
    iterations < 1 ||
    iterations > 500
  )
    throw Error('unsupported-topology');
  const { force, prescribed } = prepareElastic(input);
  const free = new Uint8Array(force.length).fill(1);
  for (const [d, v] of prescribed) {
    if (v !== 0) throw Error('prescribed-motion');
    free[d] = 0;
  }
  const fixed = new Set(preserve);
  for (const e of fixed)
    if (!Number.isInteger(e) || e < 0 || e >= n) throw Error('unknown-element');
  const gradients = Array.from({ length: n }, (_, e) =>
    mesh.type === 'tet4'
      ? [shapeGradients(mesh, e, npe, [0.25, 0.25, 0.25])]
      : gaussPoints.map((p) => shapeGradients(mesh, e, npe, p)),
  );
  const volume = gradients.map((gs) => gs.reduce((sum, g) => sum + g.det, 0) / (6 * gs.length));
  if (volume.some((v) => !(v > 0))) throw Error('mesh-quality');
  const total = volume.reduce((a, b) => a + b, 0);
  const radius = options.filterRadius ?? 0;
  if (!Number.isFinite(radius) || radius < 0) throw Error('filter-radius');
  // Volume-weighted sensitivity filter in physical mm. Restrict the sweep by centroid x.
  const centers = volume.map((_, i) =>
    [0, 1, 2].map((k) =>
      [0, 1, 2, 3].reduce((s, j) => s + mesh.nodes[mesh.elements[npe * i + j] * 3 + k] / 4, 0),
    ),
  );
  const order = volume.map((_, i) => i).sort((a, b) => centers[a][0] - centers[b][0]);
  let left = 0,
    entries = 0;
  const weights = volume.map(() => [] as [number, number][]);
  if (radius)
    for (const i of order) {
      const p = centers[i];
      while (centers[order[left]][0] < p[0] - radius) left++;
      for (let k = left; k < n; k++) {
        const j = order[k],
          q = centers[j];
        if (q[0] > p[0] + radius) break;
        const w = radius - Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
        if (w > 0) {
          if (++entries > 2000000) throw Error('filter-size');
          weights[i].push([j, w * volume[j]]);
        }
      }
    }
  const target = total * fraction;
  const retained = volume.reduce((sum, v, e) => (fixed.has(e) ? sum + v : sum), 0);
  const minimum = 0.01;
  const initial = (target - retained) / (total - retained);
  if (!(initial >= minimum)) throw Error('insufficient-volume');
  let density = Float64Array.from(volume, (_, e) => (fixed.has(e) ? 1 : initial));
  const E = material.youngsModulus,
    nu = material.poissonsRatio;
  const mu = E / (2 * (1 + nu)),
    lambda = (2 * mu * nu) / (1 - 2 * nu);
  const history: number[] = [];
  let change = Infinity;
  for (let step = 0; step <= iterations; step++) {
    const K = assembleStiffness(
      mesh,
      material,
      density.map((x) => x ** 3),
    );
    const result = pcg(K, force, free, solver.tolerance, solver.maxIterations);
    if (!result.converged) throw Error('topology-solver');
    const u = result.x;
    const compliance = force.reduce((s, f, i) => s + f * u[i], 0);
    if (!(compliance > 0 && Number.isFinite(compliance))) throw Error('topology-load');
    history.push(compliance);
    if (
      options.snapshots &&
      (step % options.snapshots.stride === 0 || step === iterations || change < 1e-3)
    )
      options.snapshots.receive(step, density.slice());
    if (step === iterations || change < 1e-3) break;
    // -dC/d(rho_e) per unit volume = 3 rho_e² (epsilon : D : epsilon).
    const raw = gradients.map(
      (gs, e) =>
        gs.reduce((sum, { dN, det }) => {
          const grad = (i: number, j: number) =>
            dN.reduce((sum, d, a) => sum + d[j] * u[3 * mesh.elements[npe * e + a] + i], 0);
          let trace = 0,
            norm = 0;
          for (let i = 0; i < 3; i++) {
            trace += grad(i, i);
            for (let j = 0; j < 3; j++) norm += ((grad(i, j) + grad(j, i)) / 2) ** 2;
          }
          return sum + det * 3 * density[e] ** 2 * (lambda * trace ** 2 + 2 * mu * norm);
        }, 0) /
        (6 * gs.length * volume[e]),
    );
    // Optimality criteria with a move limit. Bisect the volume multiplier in log space.
    const sensitivity = radius
      ? weights.map((row, i) => {
          let sum = 0,
            weight = 0;
          for (const [j, w] of row) {
            sum += w * density[j] * raw[j];
            weight += w;
          }
          return sum / (density[i] * weight);
        })
      : raw;
    const peak = sensitivity.reduce((a, b) => Math.max(a, b), 0);
    if (!(peak > 0 && Number.isFinite(peak))) throw Error('topology-energy');
    let low = -60,
      high = 60;
    const next = new Float64Array(n);
    for (let k = 0; k < 80; k++) {
      const mid = (low + high) / 2;
      let used = 0;
      for (let e = 0; e < n; e++) {
        const x = density[e];
        const trial = x * Math.sqrt(Math.max(1e-16, sensitivity[e] / peak) / Math.exp(mid));
        next[e] = fixed.has(e) ? 1 : Math.max(minimum, x - 0.15, Math.min(1, x + 0.15, trial));
        used += next[e] * volume[e];
      }
      if (used > target) low = mid;
      else high = mid;
    }
    change = next.reduce((m, x, i) => Math.max(m, Math.abs(x - density[i])), 0);
    density = next;
  }
  return {
    density,
    total,
    history,
    converged: change < 1e-3,
    volume: volume.reduce((s, v, e) => s + v * density[e], 0),
  };
}
