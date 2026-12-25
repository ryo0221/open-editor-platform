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
