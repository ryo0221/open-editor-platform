import type { ResultSource } from './results';
/** Keep element-side samples distinct even at a shared node. */
export function stepSurface(data: unknown, mesh: string): ResultSource | undefined {
  if (!mesh || !data || typeof data !== 'object') return;
  const { nodes, triangles, displacement, mises, principal } = data as Record<string, number[]>;
  if (
    ![nodes, triangles, displacement, mises, principal].every(
      (a) => Array.isArray(a) && a.length > 0 && a.length <= 108000 && a.every(Number.isFinite),
    )
  )
    return;
  const n = nodes.length / 3;
  const { preview, owners } = data as {
    preview?: { id: string; count: number; stride: number };
    owners?: number[];
  };
  if (
    owners &&
    (!Array.isArray(owners) ||
      owners.length * (preview ? 3 : 6) !== n ||
      !owners.every((i) => Number.isSafeInteger(i) && i >= 0))
  )
    return;
  if (
    preview &&
    (!owners ||
      preview.count !== owners.length ||
      preview.stride !== 512 ||
      typeof preview.id !== 'string')
  )
    return;
  if (
    n !== mises.length ||
    n !== principal.length ||
    displacement.length !== nodes.length ||
    triangles.length % 3 ||
    triangles.some((i) => !Number.isInteger(i) || i < 0 || i >= n)
  )
    return;
  const u = Float64Array.from(displacement);
  return {
    sampling: {
      owners,
      preview,
      frameId: mesh,
      location: 'element-side-p2',
    },
    origin: 'NGSolve · ' + mesh,
    nodes: Float64Array.from(nodes),
    triangles: Uint32Array.from(triangles),
    tets: new Uint32Array(),
    displacement: u,
    scalars: [
      { id: 'von-mises', label: 'ミーゼス応力', unit: 'MPa', values: Float64Array.from(mises) },
      { id: 'principal-1', label: '最大主応力', unit: 'MPa', values: Float64Array.from(principal) },
      {
        id: 'displacement',
        label: '変位量',
        unit: 'mm',
        values: Float64Array.from({ length: n }, (_, i) =>
          Math.hypot(u[i * 3], u[i * 3 + 1], u[i * 3 + 2]),
        ),
      },
    ],
  };
}

/** Verify the same P2 sample layout after typed buffers have been restored. */
export function validStepSurface(f: ResultSource, mesh: string) {
  const s = f?.sampling;
  const n = f?.nodes?.length / 3;
  if (
    !mesh ||
    s?.frameId !== mesh ||
    s.location !== 'element-side-p2' ||
    !Number.isInteger(n) ||
    n <= 0 ||
    n > 36000
  )
    return false;
  const field = (a: unknown, length: number) =>
    a instanceof Float64Array && a.length === length && a.every(Number.isFinite);
  if (
    !field(f.nodes, 3 * n) ||
    !field(f.displacement, 3 * n) ||
    !(f.triangles instanceof Uint32Array) ||
    !f.triangles.length ||
    f.triangles.length > 108000 ||
    f.triangles.length % 3 ||
    !f.triangles.every((i) => i < n) ||
    !(f.tets instanceof Uint32Array) ||
    f.tets.length !== 0
  )
    return false;
  const { owners, preview } = s;
  if (
    !Array.isArray(owners) ||
    owners.length * (preview ? 3 : 6) !== n ||
    !owners.every((i) => Number.isSafeInteger(i) && i >= 0)
  )
    return false;
  if (
    preview &&
    (preview.first !== undefined ||
      preview.stride !== 512 ||
      preview.count !== owners.length ||
      !preview.id)
  )
    return false;
  if (
    f.triangles.length !== owners.length * (preview ? 3 : 12) ||
    !Array.isArray(f.scalars) ||
    f.scalars.length !== 3
  )
    return false;
  return ['von-mises', 'principal-1', 'displacement'].every((id, i) => {
    const a = f.scalars[i];
    return a?.id === id && a.unit === (i === 2 ? 'mm' : 'MPa') && field(a.values, n);
  });
}
