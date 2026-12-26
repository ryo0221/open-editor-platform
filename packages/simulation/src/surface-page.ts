import { useEffect, useRef, useState } from 'react';
import type { ResultSource } from './results';
import { stepSurface } from './step-surface';
export function ownerIndex(source: ResultSource, id: number) {
  const p = source.sampling?.preview;
  return p
    ? id < 3 * p.count
      ? Math.floor(id / 3)
      : (p.first ?? 0) + Math.floor((id - 3 * p.count) / 3)
    : Math.floor(id / 6);
}
export function refine(source: ResultSource, part: ResultSource, first: number) {
  const p = source.sampling?.preview;
  if (
    !p ||
    part.sampling?.frameId !== source.sampling?.frameId ||
    !part.sampling?.owners?.every((o, i) => o === source.sampling?.owners?.[first + i])
  )
    throw Error();
  const n = part.nodes.length / 18;
  const join = (coarse: Float64Array, fine: Float64Array, stride: number) => {
    const out = new Float64Array(coarse.length + fine.length / 2);
    out.set(coarse);
    for (let i = 0; i < n; i++) {
      const start = i * 6 * stride;
      for (let j = 0; j < 3 * stride; j++)
        if (coarse[(first + i) * 3 * stride + j] !== fine[start + j]) throw Error();
      out.set(
        fine.subarray(start + 3 * stride, start + 6 * stride),
        coarse.length + i * 3 * stride,
      );
    }
    return out;
  };
  const faces = [];
  for (let i = 0; i < p.count; i++) {
    const a = i * 3,
      b = p.count * 3 + (i - first) * 3;
    if (i < first || i >= first + n) faces.push(a, a + 1, a + 2);
    else faces.push(a, b, b + 2, b, a + 1, b + 1, b + 2, b + 1, a + 2, b, b + 1, b + 2);
  }
  return {
    ...source,
    sampling: { ...source.sampling!, preview: { ...p, first } },
    nodes: join(source.nodes, part.nodes, 3),
    triangles: Uint32Array.from(faces),
    displacement: join(source.displacement!, part.displacement!, 3),
    scalars: source.scalars.map((s, i) => ({
      ...s,
      values: join(s.values, part.scalars[i].values, 1),
    })),
  };
}
/** One page of a result's detail, as the STEP host serializes it. */
export type SurfacePageReader = (page: number, signal: AbortSignal) => Promise<unknown>;
/** Detail pages the STEP host still holds for a surface it answered with a preview. */
export const hostSurfacePage =
  (id: string): SurfacePageReader =>
  async (page, signal) => {
    const response = await fetch('/__step-study', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ surfacePage: id, page }),
      signal,
    });
    if (!response.ok) throw Error();
    return response.json();
  };
/** `read` gives the detail from elsewhere than the host, for a result kept in the browser. */
export function useSurfacePage(source: ResultSource, read?: SurfacePageReader) {
  const job = useRef<AbortController | null>(null);
  const [data, set] = useState<{ base: ResultSource; source: ResultSource }>();
  const [status, message] = useState('');
  function cancel() {
    job.current?.abort();
    job.current = null;
    message('');
  }
  useEffect(() => {
    set(undefined);
    message('');
    return () => {
      job.current?.abort();
      job.current = null;
    };
  }, [source]);
  const p = source.sampling?.preview;
  async function load(id: number) {
    if (!p) return;
    cancel();
    const task = (job.current = new AbortController());
    const page = Math.floor(
      ownerIndex(data?.base === source ? data.source : source, id) / p.stride,
    );
    message('読込中');
    try {
      const raw = (await (read ?? hostSurfacePage(p.id))(page, task.signal)) as {
        owners: number[];
        first: number;
        nodes: number[];
        mesh: string;
        triangles?: number[];
      };
      if (task.signal.aborted) return;
      const n = raw.owners.length;
      if (
        raw.first !== page * p.stride ||
        n !== Math.min(p.stride, p.count - raw.first) ||
        raw.nodes.length !== n * 18
      )
        throw Error();
      raw.triangles = Array.from({ length: n * 6 }, (_, i) => i);
      const part = stepSurface(raw, raw.mesh);
      if (task.signal.aborted) return;
      if (!part) throw Error();
      const next = refine(source, part, raw.first);
      set({ base: source, source: next });
      message('詳細 ' + (raw.first + 1) + '–' + (raw.first + n) + ' 面');
    } catch {
      if (!task.signal.aborted) message('詳細期限切れまたは対応不一致 · 再解析が必要');
    } finally {
      if (job.current === task) job.current = null;
    }
  }
  return { source: data?.base === source ? data.source : source, load, cancel, status };
}

// A detail page reuses the same buffer slots. Bind the sample to the original
// oriented face and its element, including the local P2 corner or midpoint.
export function surfaceIdentity(source: ResultSource, id: number) {
  const face = ownerIndex(source, id);
  const p = source.sampling?.preview;
  const local = p ? (id % 3) + (id >= 3 * p.count ? 3 : 0) : id % 6;
  return JSON.stringify([source.sampling?.frameId, face, source.sampling?.owners?.[face], local]);
}
