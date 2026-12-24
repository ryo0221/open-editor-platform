import { ContactPreview } from './contact-preview';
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
    (!material || (doc.bodies?.length && !runner.stepSolve)
      ? '単一材料の単一立体を選択してください'
      : undefined);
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
      <label className="simulation-field">
        き裂条件
        <select
          value={values.cracked ? 'cracked' : 'intact'}
          onChange={(e) =>
            set({ ...values, cracked: e.target.value === 'cracked', applicable: false })
          }
        >
          <option value="intact">未き裂材</option>
          <option value="cracked">き裂あり（静的安全率を保留）</option>
        </select>
      </label>
      <label>
        <input
          type="checkbox"
          checked={values.applicable}
          onChange={(e) => set({ ...values, applicable: e.target.checked })}
        />
        材料強度と静的評価の適用条件を確認
      </label>
      {doc.materials
        .filter((m) => m.id !== doc.materialId && doc.bodies?.some((b) => b.materialId === m.id))
        .map((m) => {
          const spec = values.others?.[m.id] ?? {
            yieldMPa: 0,
            tensileMPa: 0,
            source: '',
            conditions: '',
            applicable: false,
            cracked: false,
          };
          const update = (patch: Partial<typeof spec>) =>
            set({
              ...values,
              others: { ...values.others, [m.id]: { ...spec, applicable: false, ...patch } },
            });
          return (
            <fieldset key={m.id}>
              <legend>
                {m.name} · E {m.youngsModulus} MPa
              </legend>
              {(['yieldMPa', 'tensileMPa', 'source', 'conditions'] as const).map((k, i) => (
                <label key={k} className="simulation-field">
                  {m.name} {['降伏耐力 MPa', '脆性引張強度 MPa', '強度の出典', '温度・使用条件'][i]}
                  <input
                    type={i < 2 ? 'number' : 'text'}
                    step={i < 2 ? 'any' : undefined}
                    value={spec[k] || ''}
                    onChange={(e) =>
                      update({ [k]: i < 2 ? Number(e.target.value) : e.target.value })
                    }
                  />
                </label>
              ))}
              <label>
                <input
                  type="checkbox"
                  checked={!!spec.cracked}
                  onChange={(e) => update({ cracked: e.target.checked })}
                />
                {m.name} き裂あり
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={spec.applicable}
                  onChange={(e) => update({ applicable: e.target.checked })}
                />
                {m.name} 強度と適用条件を確認
              </label>
            </fieldset>
          );
        })}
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
          <button
            type="button"
            disabled={!!blocked || !!doc.bodies?.length}
            onClick={() => start()}
          >
            現在のスタディを再解析
          </button>
        )}
      </div>
      {runner.stepSolve && !job.current && (
        <details>
          <summary>曲面STEPのサーバー解析</summary>
          <p>
            {doc.bodies?.length
              ? '接合する全STEP・各配置・各材料（接合ごとに一致面1組）'
              : '選択したSTEP全体'}
            、材料・面固定・荷重・寸法を同一サイトの解析サービスに送信します。Gmshの全体寸法と最小寸法を使用します。局所指定・形状処理には対応しません。
          </p>
          <button type="button" disabled={!!blocked} onClick={() => start(true)}>
            STEPを送信してNGSolveで再解析
          </button>
          <p>
            境界感度試験はSTEPのローカルX両端と指定面を保持します。横収縮の上限は0 / 0.1 / 0.3 /
            0.05 mm。別条件として0.3 mmの断面せん断も比較します。
          </p>
          <button
            type="button"
            disabled={!!blocked || !!doc.bodies?.length}
            onClick={() => start(true, true)}
          >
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
          {result.byMaterial.map((m) => (
            <section key={m.id}>
              <strong>{m.name}</strong>
              {(['bulk', 'seam'] as const).map((k) => (
                <p key={k}>
                  {k === 'bulk' ? '全体' : '接合面'} · 降伏安全率{' '}
                  {m[k].yield.factor?.toFixed(3) ?? m[k].yield.result} · 脆性引張安全率{' '}
                  {m[k].brittle.factor?.toFixed(3) ?? m[k].brittle.result}
                </p>
              ))}
            </section>
          ))}
          {result.joint?.perBond?.map((row, i) => (
            <p key={i}>
              {result.joint?.bonds?.[i]?.name} · 接合応力変化率{' '}
              {row.map((x) => (x === null ? '—' : (x * 100).toFixed(3) + '%')).join(' / ')}
            </p>
          ))}
          {result.joint && (
            <>
              <p>接合面 · ミーゼス応力 / 最大主応力 (MPa)</p>
              {result.levels.map(
                ({ boundaryAudit: a }, i) =>
                  a?.joint && (
                    <p key={i}>
                      {a.joint.nodes}共有節点 · {a.joint.vm.toFixed(5)} /{' '}
                      {a.joint.principal.toFixed(5)}
                    </p>
                  ),
              )}
              <p>
                接合面の最終変化率{' '}
                {result.joint.changes?.map((x) => (100 * x).toFixed(3) + '%').join(' / ')}
              </p>
              <p>
                接合面安全率 · 降伏 {result.joint.yield.factor?.toFixed(3) ?? '保留'} · 脆性引張{' '}
                {result.joint.brittle.factor?.toFixed(3) ?? '保留'}
              </p>
              <p>立体全体</p>
            </>
          )}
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
              <p>
                同じメッシュの節点を移動した感度試験です。変更後のCADの独立再解析は別途必要です。
              </p>
              {result.comparisons.map((row) => {
                const trial = row.assessment;
                const d = trial?.boundary;
                const last = trial?.levels.at(-1);
                const clearance = (last ?? row.levels?.at(-1))?.boundaryAudit?.clearance;
                const gap = clearance && (
                  <>
                    {clearance.wall?.map((w, i) => (
                      <span key={i} style={{ display: 'block' }}>
                        {i ? '変更後' : '変更前'} 肉厚標本最小{' '}
                        {w.sampleMm?.toPrecision(5) ?? '未評価'} mm · 面 {w.faces?.join(' / ')} ·
                        法線 {w.samples}本 · 未解決 {w.unresolved} · 斜交除外 {w.oblique}
                        （全域保証なし）
                      </span>
                    ))}
                    {clearance.before && clearance.after && (
                      <span style={{ display: 'block' }}>
                        殻間距離 mm（下限〜上限） 変更前 {clearance.before.lowerMm.toFixed(5)}〜
                        {clearance.before.upperMm.toFixed(5)} 変更後{' '}
                        {clearance.after.lowerMm.toFixed(5)}〜{clearance.after.upperMm.toFixed(5)}{' '}
                        上限の三角形 {clearance.after.triangles.join(' / ')}
                      </span>
                    )}
                  </>
                );
                if (!trial || !d || !last)
                  return (
                    <p key={String(row.limit) + String(row.shear)}>
                      {row.limit} mm {row.shear ? '断面せん断補正' : '横収縮'} · {row.error}
                      {gap}
                      {row.contact && <ContactPreview patch={row.contact} />}
                      {row.levels?.length ? (
                        <span>
                          {' '}
                          安全率保留。再メッシュして基準を再確認してください。
                          {row.levels.map((level, i) => (
                            <span key={i} style={{ display: 'block' }}>
                              {i + 1}段目 · 反力 {level.metrics['reaction-force']?.toFixed(4)} N ·
                              ミーゼス {level.metrics['max-von-mises']?.toFixed(4)} MPa · 最大主{' '}
                              {level.trace?.[4].toFixed(4)} MPa · 変位{' '}
                              {level.metrics['max-displacement']?.toPrecision(5)} mm
                            </span>
                          ))}
                        </span>
                      ) : null}
                    </p>
                  );
                return (
                  <div key={String(row.limit) + String(row.shear)}>
                    <b>
                      上限 {row.limit} mm {row.shear ? '断面せん断補正' : '横収縮'} · 節点最大{' '}
                      {last.boundaryAudit?.deviation.toFixed(5)} mm
                    </b>
                    {gap}
                    {trial.holds.length > 0 && (
                      <p>条件と境界形状を確認し、0 mm 基準から再解析してください。</p>
                    )}
                    {last.boundaryAudit?.displacementPoint && (
                      <p>
                        最大変位位置 mm (
                        {last.boundaryAudit.displacementPoint.map((v) => v.toFixed(3)).join(', ')})
                      </p>
                    )}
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
