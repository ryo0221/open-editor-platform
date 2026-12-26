/**
 * The skin of one solved shape with the values of every load case (docs/cad-step-series.md).
 *
 * Every load shares the mesh, so the faces are kept once and each load adds only its values. The
 * corners of all faces are one part, read to draw; the midpoints are cut into pages, read where
 * the detail is asked for. Nothing is kept twice.
 */
type Values = 'displacement' | 'mises' | 'principal';
type CaseValues = Record<Values, number[]>;
interface Samples {
  nodes: number[];
  cases: Record<string, CaseValues>;
}
/** As the solver answers it: six samples per face, its corners first, then its edge midpoints. */
interface CaseSkin extends Samples {
  owners: number[];
  sampleMap: string;
}
/** The corners of every face, which is what a view starts with. */
export interface SkinCorners extends CaseSkin {
  /** Names the pages that belong to these corners. */
  id: string;
}

export const skinStride = 512;
const width = { nodes: 3, displacement: 3, mises: 1, principal: 1 } as const;
const values: readonly Values[] = ['displacement', 'mises', 'principal'];
const newId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');

const mapSamples = (s: Samples, cut: (a: number[], each: number) => number[]): Samples => ({
  nodes: cut(s.nodes, width.nodes),
  cases: Object.fromEntries(
    Object.entries(s.cases).map(([id, c]) => [
      id,
      Object.fromEntries(values.map((k) => [k, cut(c[k], width[k])])) as CaseValues,
    ]),
  ),
});

function complete(skin: unknown): skin is CaseSkin {
  const { nodes, owners, sampleMap, cases } = (skin ?? {}) as Partial<CaseSkin>;
  const holds = (a: unknown, each: number) =>
    Array.isArray(a) && a.length === owners!.length * 6 * each && a.every(Number.isFinite);
  return (
    Array.isArray(owners) &&
    owners.length > 0 &&
    typeof sampleMap === 'string' &&
    holds(nodes, width.nodes) &&
    !!cases &&
    Object.values(cases).every((c) => values.every((k) => holds(c?.[k], width[k])))
  );
}

/** Cuts an answer into the parts that are kept, or nothing when it is no whole skin. */
export function splitSkin(skin: unknown): { corners: SkinCorners; pages: Samples[] } | undefined {
  if (!complete(skin)) return;
  const { owners, sampleMap } = skin;
  const half = (which: 0 | 1, from = 0, to = owners.length) =>
    mapSamples(skin, (a, each) =>
      a
        .slice(from * 6 * each, to * 6 * each)
        .filter((_, i) => Math.floor(i / (3 * each)) % 2 === which),
    );
  return {
    corners: { id: newId(), owners, sampleMap, ...half(0) },
    pages: Array.from({ length: Math.ceil(owners.length / skinStride) }, (_, n) =>
      half(1, n * skinStride, (n + 1) * skinStride),
    ),
  };
}

/** The corners under one load, in the form of a previewed surface of the STEP host. */
export function skinPreview({ id, owners, sampleMap, nodes, cases }: SkinCorners, load: string) {
  const count = owners.length;
  return (
    cases[load] && {
      sampleMap,
      owners,
      nodes,
      ...cases[load],
      triangles: Array.from({ length: count * 3 }, (_, i) => i),
      preview: { id, count, stride: skinStride },
    }
  );
}

/** One page of the detail under one load: its corners from the preview, its midpoints from `page`. */
export function skinDetail(
  corners: SkinCorners,
  page: Samples,
  n: number,
  load: string,
  mesh: string,
) {
  const first = n * skinStride;
  const owners = corners.owners.slice(first, first + skinStride);
  const join = (coarse: number[], fine: number[], each: number) =>
    owners.flatMap((_, i) => [
      ...coarse.slice((first + i) * 3 * each, (first + i + 1) * 3 * each),
      ...fine.slice(i * 3 * each, (i + 1) * 3 * each),
    ]);
  const [a, b] = [corners.cases[load], page.cases[load]];
  if (!a || !b) return;
  return {
    first,
    mesh,
    sampleMap: corners.sampleMap,
    owners,
    nodes: join(corners.nodes, page.nodes, width.nodes),
    ...(Object.fromEntries(values.map((k) => [k, join(a[k], b[k], width[k])])) as CaseValues),
  };
}
