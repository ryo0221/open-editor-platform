import { useRef, useEffect, useState } from 'react';
import type { independentAssessment } from './independent';
type Editor = ReturnType<typeof independentAssessment>;
type Row = {
  vm: number;
  displacementOrder: number;
  trace: number[];
  disp: number;
  cadVolume: number;
  volume: number;
  hash: string;
  mesh: string;
  quality: { bad: number; elements: number };
  residual: number;
  reaction: number[];
  cadSamples: unknown[];
};
type Correspondence = {
  within: boolean;
  upperMm: number;
  correspondenceLowerMm: number;
  trimAllowanceMm: number;
};
const variants = {
  reference: '基準',
  shrink05: '収縮 0.05',
  shrink10: '収縮 0.1',
  shrink30: '収縮 0.3',
  balanced: '体積補償 0.3',
  shear: 'せん断 0.3',
};
export function CadControl({
  editor,
  post,
}: {
  editor: Editor;
  post: (path: 'variant' | 'audit', data: unknown, signal: AbortSignal) => Promise<unknown>;
}) {
  const [cubic, chooseCubic] = useState(false);
  const [status, set] = useState('');
  const [rows, save] = useState<
    { name: string; rows: Row[]; hash: string; boundMm: number; correspondence: Correspondence }[]
  >([]);
  const active = useRef<AbortController | undefined>(undefined);
  useEffect(
    () => () => {
      active.current?.abort();
      active.current = undefined;
    },
    [],
  );
  const run = async () => {
    const job = new AbortController();
    active.current = job;
    save([]);
    const results: typeof rows = [];
    try {
      const { builds, material, loads, constraints, levels } = editor;
      const input = {
        builds,
        material,
        loads,
        constraints,
        levels: levels.map(({ settings }) => ({ settings })),
      };
      const grid = cubic
        ? [2.5, 2.25, 2].map((size) => [size, size * 0.6] as const)
        : ([
            ...input.levels.map(({ settings: s }) => [s.size, s.minSize] as const),
            [1.45, 0.87],
            [1.25, 0.75],
            [1.1, 0.66],
          ] as const);
      if (input.levels.length !== 3) throw Error();
      for (const [variant, name] of Object.entries(variants)) {
        set(name + ' STEP生成中');
        const { bytes, hash, boundMm, correspondence } = (await post(
          'variant',
          { editor: input, variant },
          job.signal,
        )) as { bytes: string; hash: string; boundMm: number; correspondence: Correspondence };
        if (
          !correspondence.within ||
          !(
            0 <= correspondence.correspondenceLowerMm &&
            correspondence.correspondenceLowerMm <= correspondence.upperMm &&
            correspondence.upperMm <= boundMm
          )
        )
          throw Error();
        const series: Row[] = [];
        for (const [i, [size, minSize]] of grid.entries()) {
          if (job.signal.aborted) throw Error();
          set(name + ' ' + (i + 1) + ' / ' + grid.length);
          const row = (await post(
            'audit',
            {
              bytes,
              hash,
              material,
              size,
              minSize,
              tolerance: 1e-9,
              iterations: 10000,
              displacementOrder: cubic ? 3 : 2,
              actions: [
                { id: 'support', kind: 'fixed', faces: [[0, 10, 10, 400]] },
                { id: 'pull', kind: 'force', faces: [[60, 10, 10, 400]], value: [620, 0, 0] },
              ],
            },
            job.signal,
          )) as Row;
          if (
            row.hash !== hash ||
            row.quality.bad !== 0 ||
            row.displacementOrder !== (cubic ? 3 : 2) ||
            !(row.quality.elements > (series.at(-1)?.quality.elements ?? 0)) ||
            !(row.residual <= 1e-8) ||
            !(Math.abs(row.reaction[0]! + 620) < 1e-4) ||
            row.cadSamples.length !== 6 ||
            series.some((r) => r.mesh === row.mesh) ||
            ![row.vm, row.trace[4], row.disp, row.volume].every(Number.isFinite)
          )
            throw Error();
          series.push(row);
        }
        results.push({ name, hash, boundMm, correspondence, rows: series });
      }
      if (active.current === job) {
        save(results);
        set('独立CAD比較完了');
      }
    } catch {
      if (active.current === job)
        set(
          job.signal.aborted
            ? '中止'
            : '対象形状・条件・サービス・メッシュを確認してください。判定保留',
        );
    } finally {
      if (active.current === job) active.current = undefined;
    }
  };
  const values = (r: Row) => [r.vm, r.trace[4]!, r.disp];
  return (
    <details>
      <summary>79.60% 独立CAD比較</summary>
      <p>
        専用サービスに材料・荷重・拘束・分割条件を送信します。196000 MPa、ν 0.3、620 N
        の基準形状専用。各STEPの双方向対応を確認します。移動量は同一パラメータ点の距離で、有限要素面との差は標本値です。強度判定は保留。
      </p>
      <label>
        変位要素と分割
        <select
          value={cubic ? '3' : '2'}
          disabled={!!active.current}
          onChange={(e) => {
            chooseCubic(e.target.value === '3');
            save([]);
            set('');
          }}
        >
          <option value="2">二次・6段</option>
          <option value="3">三次・2.5 / 2.25 / 2 mm</option>
        </select>
      </label>
      {active.current ? (
        <button type="button" onClick={() => active.current?.abort()}>
          比較を中止
        </button>
      ) : (
        <button type="button" onClick={() => void run()}>
          変更STEP生成と再メッシュ
        </button>
      )}
      <p>{status}</p>
      {rows.map(({ name, rows: series, correspondence }) => {
        const final = values(series.at(-1)!);
        const steps = (r: Row[]) =>
          [-2, -1].map((idx) =>
            values(r.at(idx)!).map((fine, i) => Math.abs(values(r.at(idx - 1)!)[i]! / fine - 1)),
          );
        const changes = steps(series);
        const diff = final.map((x, i) => Math.abs(x / values(rows[0]!.rows.at(-1)!)[i]! - 1));
        const pct = (v: number[]) => v.map((x) => (100 * x).toFixed(3) + '%').join(' / ');
        const passed = [...steps(rows[0]!.rows), ...changes, diff].flat().every((x) => x <= 0.02);
        return (
          <p key={name}>
            {name} mm · 対応点の最大移動 {correspondence.correspondenceLowerMm.toFixed(6)} 〜{' '}
            {correspondence.upperMm.toFixed(6)} mm
            <br />
            ミーゼス・最大主応力・変位の変化
            <br />
            {pct(changes[0]!)} → {pct(changes[1]!)}
            <br />
            基準差 {pct(diff)} · {passed ? '連続2段と基準差が2%以内' : '2%超過・判定保留'}
          </p>
        );
      })}
      {!!rows.length && (
        <a
          download="cad-control.json"
          href={
            'data:application/json;charset=utf-8,' +
            encodeURIComponent(JSON.stringify({ editor, rows }))
          }
        >
          独立CADと節点移動の全段を保存
        </a>
      )}
    </details>
  );
}
