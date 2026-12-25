import { stepSurface } from './step-surface';
import { ResultWorkspace, type StudyFrame } from './result-workspace';
import { useRef, useEffect, useState } from 'react';
import type { SimulationDocument, SimulationStaticStudy } from '@editor-platform/simulation-core';
import type { Allowables, independentAssessment } from './independent';
import { StepSeriesPanel } from './step-series-panel';
type Editor = ReturnType<typeof independentAssessment>;
type Row = {
  trials?: (Row & { limit: number; shear: boolean; balanced?: boolean; error?: string })[];
  principalPoint: number[];
  displacementPoint: number[];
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
const controlActions = [
  { id: 'support', kind: 'fixed', faces: [[0, 10, 10, 400]] },
  { id: 'pull', kind: 'force', faces: [[60, 10, 10, 400]], value: [620, 0, 0] },
];
const variants = {
  reference: '基準',
  shrink05: '収縮 0.05',
  shrink10: '収縮 0.1',
  shrink30: '収縮 0.3',
  balanced: '体積補償 0.3',
  shear: 'せん断 0.3',
};
function metrics(r: Row) {
  const data = {
    volume: r.volume,
    stiffness: Math.abs(r.reaction[0]!) / r.disp,
    vm: r.vm,
    principal: r.trace[4]!,
    displacement: r.disp,
    vmPoint: r.trace.slice(0, 3),
    principalPoint: r.principalPoint,
    displacementPoint: r.displacementPoint,
  };
  if (
    ![data.vmPoint, data.principalPoint, data.displacementPoint].every((p) => p.length === 3) ||
    !Object.values(data).flat().every(Number.isFinite)
  )
    throw Error();
  return data;
}
function describe(r: ReturnType<typeof metrics>) {
  const point = (p: number[]) => '(' + p.map((x) => x.toFixed(3)).join(', ') + ')';
  return (
    <>
      体積 {r.volume.toFixed(4)} mm³ · 反力/最大変位 {r.stiffness.toFixed(3)} N/mm · ミーゼス{' '}
      {r.vm.toPrecision(6)} MPa {point(r.vmPoint)} · 最大主応力 {r.principal.toPrecision(6)} MPa{' '}
      {point(r.principalPoint)} · 最大変位 {r.displacement.toPrecision(6)} mm{' '}
      {point(r.displacementPoint)}
    </>
  );
}
export function CadControl({
  frames,
  editor,
  post,
  doc,
  study,
  values: strength,
}: {
  doc: SimulationDocument;
  study: SimulationStaticStudy;
  values: Allowables;
  frames: StudyFrame[];
  editor: Editor;
  post: (path: 'variant' | 'audit', data: unknown, signal: AbortSignal) => Promise<unknown>;
}) {
  const [report, saveReport] = useState<string>();
  const [independent, show] = useState<StudyFrame>();
  const [variant, pick] = useState<'shrink30' | 'balanced'>('shrink30');
  const compareStep = async () => {
    if (active.current) return;
    const job = new AbortController();
    active.current = job;
    saveReport(undefined);
    set('変更STEPの独立再解析中');
    try {
      const { builds, material, loads, constraints, levels } = editor;
      const input = {
        builds,
        material,
        loads,
        constraints,
        levels: levels.map(({ settings }) => ({ settings })),
      };
      const v = (await post('variant', { editor: input, variant }, job.signal)) as {
        hash: string;
        bytes: string;
        correspondence: Correspondence;
        boundMm: number;
        maxControlMm: number;
      };
      if (
        !v.correspondence.within ||
        !(v.correspondence.upperMm <= v.boundMm && v.maxControlMm <= v.boundMm + 1e-9)
      )
        throw Error();
      const { size, minSize } = levels.at(-1)!.settings;
      const row = (await post(
        'audit',
        {
          bytes: v.bytes,
          hash: v.hash,
          material,
          size,
          minSize,
          displaySurface: true,
          displacementOrder: 2,
          tolerance: 1e-9,
          iterations: 10000,
          actions: controlActions,
        },
        job.signal,
      )) as Row & { surface: unknown; solver: string; mesher: string; applied: number[] };
      const m = metrics(row),
        source = stepSurface(row.surface, row.mesh);
      if (
        !source ||
        row.hash !== v.hash ||
        row.quality.bad !== 0 ||
        row.displacementOrder !== 2 ||
        !(row.residual <= 1e-8 && Math.abs(row.reaction[0] + 620) < 1e-4)
      )
        throw Error();
      if (active.current !== job || job.signal.aborted) return;
      const shapeOnly =
        builds.solver !== 'NGSolve ' + row.solver ||
        builds.mesher !== 'Gmsh ' + row.mesher ||
        row.applied?.length !== 3 ||
        row.applied.some((x, i) => !Number.isFinite(x) || Math.abs(x - (i ? 0 : 620)) > 1e-4);
      if (!shapeOnly)
        saveReport(
          JSON.stringify({
            input,
            variant,
            correspondence: v.correspondence,
            maxControlMm: v.maxControlMm,
            hash: v.hash,
            mesh: row.mesh,
            solver: row.solver,
            mesher: row.mesher,
            metrics: m,
            massG: material?.density ? m.volume * material.density * 1e6 : undefined,
            safety: '判定保留',
            reason: '最終分割条件の単段検査 · 収束未確認',
          }),
        );
      show({
        shapeOnly,
        source,
        title: '独立STEP ' + variants[variant],
        mesh: row.mesh,
        series:
          '独立STEP ' +
          v.hash.slice(7, 19) +
          ' · メッシュ ' +
          row.mesh.slice(0, 12) +
          ' · 制御点最大移動 ' +
          v.maxControlMm.toPrecision(5) +
          ' mm · 対応距離 ' +
          v.correspondence.correspondenceLowerMm.toPrecision(5) +
          '〜' +
          v.correspondence.upperMm.toPrecision(5) +
          ' mm',
        force: 620,
        conditions: [],
        mass: material?.density ? m.volume * material.density * 1e6 : undefined,
        sensitivity: false,
        safety: ['判定保留', '判定保留'],
        hold: ['最終分割条件の単段検査 · 収束未確認'],
        heldModes: ['降伏', '脆性引張'],
        peaks: {
          'von-mises': { at: m.vmPoint, value: m.vm },
          'principal-1': { at: m.principalPoint, value: m.principal },
          displacement: { at: m.displacementPoint, value: m.displacement },
        },
      });
      set('変更STEPの独立再解析完了');
    } catch {
      if (active.current === job)
        set(job.signal.aborted ? '中止' : '独立解析の条件・品質・表面データを確認してください');
    } finally {
      if (active.current === job) active.current = undefined;
    }
  };
  const [cubic, chooseCubic] = useState(false);
  const [status, set] = useState('');
  const [rows, save] = useState<
    {
      name: string;
      pairs: { step: ReturnType<typeof metrics>; nodes: ReturnType<typeof metrics> }[];
      rows: Row[];
      hash: string;
      boundMm: number;
      correspondence: Correspondence;
    }[]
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
              compare: variant === 'reference',
              bytes,
              hash,
              material,
              size,
              minSize,
              tolerance: 1e-9,
              iterations: 10000,
              displacementOrder: cubic ? 3 : 2,
              actions: controlActions,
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
        const pairs =
          variant === 'reference'
            ? []
            : series.map((r, i) => {
                const base = results[0]!.rows[i]!;
                const limit = variant === 'shrink05' ? 0.05 : variant === 'shrink10' ? 0.1 : 0.3;
                const matches = base.trials?.filter(
                  (t) =>
                    t.limit === limit &&
                    t.shear === (variant === 'shear') &&
                    !!t.balanced === (variant === 'balanced'),
                );
                const t = matches?.[0];
                if (
                  matches?.length !== 1 ||
                  !t ||
                  t.error ||
                  t.quality.bad !== 0 ||
                  t.displacementOrder !== r.displacementOrder ||
                  !(t.residual <= 1e-8 && Math.abs(t.reaction[0]! + 620) < 1e-4) ||
                  (variant === 'balanced' && !(Math.abs(t.volume / base.volume - 1) < 1e-7))
                )
                  throw Error();
                return { step: metrics(r), nodes: metrics(t) };
              });
        results.push({ name, pairs, hash, boundMm, correspondence, rows: series });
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
      <StepSeriesPanel
        doc={doc}
        study={study}
        values={strength}
        editor={editor}
        post={post}
        actions={controlActions}
      />
      {!!frames.length && !active.current && (
        <>
          <select
            aria-label="独立STEP案"
            value={variant}
            onChange={(e) => pick(e.target.value as typeof variant)}
          >
            <option value="shrink30">収縮 0.3</option>
            <option value="balanced">体積補償 0.3</option>
          </select>
          <button type="button" onClick={() => void compareStep()}>
            変更STEPを独立再解析して3D比較（二次・最終分割のみ）
          </button>
        </>
      )}
      {report && (
        <button
          type="button"
          onClick={() => {
            const a = document.createElement('a');
            a.href = 'data:application/json;charset=utf-8,' + encodeURIComponent(report);
            a.download = 'independent-step.json';
            a.click();
          }}
        >
          独立STEP比較JSON
        </button>
      )}
      {independent && frames.length > 0 && (
        <ResultWorkspace
          name="独立STEP比較 · 620 N"
          frames={independent.shapeOnly ? [frames[0], independent] : [...frames, independent]}
          close={() => show(undefined)}
        />
      )}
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
      {rows
        .filter((r) => r.pairs.length)
        .map(({ name, pairs }) => (
          <details key={name}>
            <summary>各段の比較 · {name}（座標 mm）</summary>
            {pairs.map(({ nodes, step }, i) => (
              <div key={i}>
                <strong>第{i + 1}段</strong>
                <p>節点移動 · {describe(nodes)}</p>
                <p>STEP再生成 · {describe(step)}</p>
              </div>
            ))}
          </details>
        ))}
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
