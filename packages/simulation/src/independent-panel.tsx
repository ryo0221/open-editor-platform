import { useEffect, useRef, useState } from 'react';
import type { SimulationDocument, SimulationStaticStudy } from '@editor-platform/simulation-core';
import { independentAssessment, type Allowables } from './independent';
import type { StudyRun } from './run';
import type { SimulationRunner } from './run-panel';

export function IndependentPanel({
  runner,
  doc,
  study,
}: {
  runner: SimulationRunner;
  doc: SimulationDocument;
  study: SimulationStaticStudy;
}) {
  const [values, set] = useState<Allowables>({
    yieldMPa: 0,
    tensileMPa: 0,
    required: 1,
    source: '',
    conditions: '',
    applicable: false,
  });
  const [run, setRun] = useState<StudyRun>();
  const [status, message] = useState('');
  const job = useRef<ReturnType<SimulationRunner['run']> | undefined>(undefined);
  useEffect(
    () => () => {
      const j = job.current;
      job.current = undefined;
      j?.cancel();
    },
    [],
  );
  const material = doc.materials.find((m) => m.id === doc.materialId);
  const blocked =
    runner.unavailable ??
    (!material || doc.bodies?.length ? '単一材料の単一立体を選択してください' : undefined);
  const result = run && independentAssessment(doc, study, run, values);
  const start = async (native = false, compare = false) => {
    if (blocked || job.current) return;
    setRun(undefined);
    message('解析中');
    let current: typeof job.current | ReturnType<SimulationRunner['run']>;
    try {
      const abort = new AbortController();
      const j =
        native && runner.stepSolve
          ? {
              result: runner.stepSolve(
                study.id,
                (p) => message('NGSolve ' + (p.level + 1) + ' / ' + p.levels),
                abort.signal,
                compare,
              ),
              cancel: () => abort.abort(),
            }
          : runner.run(
              study.id,
              (p) => message('解析中 ' + (p.level + 1) + ' / ' + p.levels + ' · ' + p.step),
              { independent: true },
            );
      current = job.current = j;
      const done = await j.result;
      if (job.current !== j) return;
      job.current = undefined;
      setRun(done);
      message(done.failure ? '解析停止' : '解析完了');
    } catch (e) {
      if (job.current === current) {
        job.current = undefined;
        message(e instanceof Error ? e.message : '解析失敗');
      }
    }
  };
  const numeric = (key: 'yieldMPa' | 'tensileMPa' | 'required', text: string) => (
    <label className="simulation-field">
      {text}
      <input
        type="number"
        step="any"
        min="0"
        value={values[key] || ''}
        onChange={(e) => set({ ...values, [key]: Number(e.target.value), applicable: false })}
      />
    </label>
  );
  return (
    <details className="simulation-strength-study">
      <summary>現在の条件で独立再メッシュ・安全率</summary>
      <p>
        {study.name} · {material?.name} · E {material?.youngsModulus} MPa · ν{' '}
        {material?.poissonsRatio}
      </p>
      <p>
        選択中の荷重 {study.loadIds.length}件、拘束 {study.constraintIds.length}
        件。形状から毎段階分割し直し、{Math.max(3, study.convergence.levels)}段階、許容差{' '}
        {Math.min(2, 100 * study.convergence.tolerance)}% で検査します。
      </p>
      {numeric('yieldMPa', '降伏耐力 MPa')}
      {numeric('tensileMPa', '脆性引張強度 MPa')}
      {numeric('required', '要求安全率')}
      <label className="simulation-field">
        強度の出典
        <input
          value={values.source}
          onChange={(e) => set({ ...values, source: e.target.value, applicable: false })}
        />
      </label>
      <label className="simulation-field">
        温度・使用条件
        <input
          value={values.conditions}
          onChange={(e) => set({ ...values, conditions: e.target.value, applicable: false })}
        />
      </label>
      <label>
        <input
          type="checkbox"
          checked={values.applicable}
          onChange={(e) => set({ ...values, applicable: e.target.checked })}
        />
        材料強度と静的評価の適用条件を確認
      </label>
      <div className="simulation-actions">
        {job.current ? (
          <button
            type="button"
            onClick={() => {
              const j = job.current;
              job.current = undefined;
              j?.cancel();
              message('中止');
            }}
          >
            再解析を中止
          </button>
        ) : (
          <button type="button" disabled={!!blocked} onClick={() => start()}>
            現在のスタディを再解析
          </button>
        )}
      </div>
      {runner.stepSolve && !job.current && (
        <details>
          <summary>曲面STEPのサーバー解析</summary>
          <p>
            選択したSTEP全体、材料・面固定・荷重・寸法を同一サイトの解析サービスに送信します。Gmshの全体寸法と最小寸法を使用します。局所指定・形状処理には対応しません。
          </p>
          <button type="button" disabled={!!blocked} onClick={() => start(true)}>
            STEPを送信してNGSolveで再解析
          </button>
          <p>
            境界感度試験はX両端面を保持し、中央部を横断面方向に縮小します。上限0 / 0.1 / 0.3 / 0.05
            mm。端面以外の指定には対応しません。
          </p>
          <button type="button" disabled={!!blocked} onClick={() => start(true, true)}>
            STEPを送信して境界誤差を比較
          </button>
        </details>
      )}
      <p role="status">{blocked ?? status}</p>
      {result && (
        <>
          <p>
            {result.failure?.detail} {result.holds.join('・')}
          </p>
          <p>
            {result.builds.mesher.startsWith('Gmsh')
              ? result.builds.mesher + ' · ' + result.builds.solver
              : 'Netgen · ' + result.builds.solver}
          </p>
          <p>ミーゼス応力 / 最大主応力 (MPa) / 最大変位 (mm)</p>
          {result.levels.map((l, i) => (
            <p key={i}>
              {l.elements}要素 · {l.metrics['max-von-mises']?.toPrecision(5)} /{' '}
              {l.trace?.[4]?.toPrecision(5)} / {l.metrics['max-displacement']?.toPrecision(5)}
            </p>
          ))}
          <p>
            最終変化率{' '}
            {result.changes.map((x) => (x === null ? '—' : (100 * x).toFixed(3) + '%')).join(' / ')}
          </p>
          {(['yield', 'brittle'] as const).map((k) => (
            <p key={k}>
              {k === 'yield' ? '降伏' : '脆性引張'} · {result[k].result}{' '}
              {result[k].factor != null &&
                '安全率 ' +
                  result[k].factor.toFixed(3) +
                  ' · 余裕率 ' +
                  result[k].margin!.toFixed(3)}
            </p>
          ))}
          {result.comparisons && (
            <section aria-label="境界比較">
              <strong>0 mm基準 · ミーゼス / 最大主 / 変位</strong>
              {result.comparisons.map((row) => {
                const trial = row.assessment;
                const d = trial?.boundary;
                const last = trial?.levels.at(-1);
                if (!trial || !d || !last)
                  return (
                    <p key={row.limit}>
                      {row.limit} mm · {row.error}
                    </p>
                  );
                return (
                  <div key={row.limit}>
                    <b>
                      上限 {row.limit} mm · 節点最大 {last.boundaryAudit?.deviation.toFixed(5)} mm
                    </b>
                    <p>体積差 {d.volumeDeltaMm3.at(-1)?.toFixed(3)} mm³</p>
                    <p>
                      差 (MPa / MPa / mm) {d.delta.map((x) => x?.toPrecision(4) ?? '—').join(' / ')}
                    </p>
                    <p>
                      {(['vonMises', 'principal', 'displacement'] as const)
                        .map((k) => {
                          const x = d.relative[k];
                          return x === null
                            ? '比較不能'
                            : (100 * x).toFixed(3) + '% ' + (d.pass[k] ? '適合' : '超過');
                        })
                        .join(' / ')}
                    </p>
                    <p>
                      ピーク移動 mm {d.peakShiftMm?.toFixed(4) ?? '—'} /{' '}
                      {d.principalShiftMm?.toFixed(4) ?? '—'}
                    </p>
                    <p>
                      {trial.holds.join('・')} 降伏 {trial.yield.factor?.toFixed(3) ?? '保留'} ·
                      脆性引張 {trial.brittle.factor?.toFixed(3) ?? '保留'}
                    </p>
                  </div>
                );
              })}
            </section>
          )}
          <a
            download="independent.json"
            href={
              'data:application/json;charset=utf-8,' +
              encodeURIComponent(JSON.stringify(result, null, 2))
            }
          >
            再解析の根拠をJSON保存
          </a>
        </>
      )}
    </details>
  );
}
