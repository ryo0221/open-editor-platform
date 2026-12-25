import { StudyArchive } from './study-archive';
import { simulationInputHash } from '@editor-platform/simulation-core';
import { safetyText } from './result-inspection';
import { ResultWorkspace, type StudyFrame } from './result-workspace';
import { WallPanel, type WallSummary } from './wall-panel';
import { InterfaceControl } from './interface-control';
import { AssemblyPanel } from './assembly-panel';
import { CadControl } from './cad-control';
import { fields, debond, type Spec } from './debond';
import { ContactPreview } from './contact-preview';
import { useEffect, useRef, useState } from 'react';
import type { SimulationDocument, SimulationStaticStudy } from '@editor-platform/simulation-core';
import { assemblyBinding, independentAssessment, type Allowables } from './independent';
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
  const reviewButton = useRef<HTMLButtonElement>(null);
  const [wall, updateWall] = useState<WallSummary>();
  const [review, openReview] = useState(false);
  const [values, set] = useState<Allowables>({
    yieldMPa: 0,
    tensileMPa: 0,
    required: 1,
    source: '',
    conditions: '',
    applicable: false,
  });
  const [spring, setSpring] = useState(0);
  const [run, setRun] = useState<StudyRun>();
  const assemblyKey = assemblyBinding(doc, study);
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
  const [specs, update] = useState<Record<string, Spec>>({});
  const base = run && independentAssessment(doc, study, run, values);
  const result = base && {
    ...base,
    interfaces: base.joint?.bonds?.map((bond, i) => ({
      bond,
      ...debond(
        specs[base.input + '-' + i] ?? {},
        base.levels.map((l) => l.boundaryAudit?.joint?.peaks?.[i]),
        !!base.holds.length,
        Math.min(0.02, base.settings.tolerance),
      ),
    })),
  };
  const start = async (
    native = false,
    compare = false,
    refineFixedRim = false,
    sweepX = false,
    collar?: number,
  ) => {
    if (blocked || job.current) return;
    openReview(false);
    setRun(undefined);
    updateWall(undefined);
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
                refineFixedRim,
                sweepX,
                collar,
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
  const frames: StudyFrame[] = [];
  const append = (
    title: string,
    source: StudyRun['displaySource'],
    assessment: Omit<NonNullable<typeof base>, 'comparisons' | 'balanced' | 'balanceError'>,
    trial = false,
  ) => {
    const level = assessment?.levels.at(-1);
    const audit = level?.boundaryAudit;
    if (
      (trial && !frames.length) ||
      !assessment ||
      assessment.display.provenance !== 'solver' ||
      !source ||
      !audit?.principalPoint ||
      !audit.displacementPoint ||
      !level?.trace ||
      !audit.referenceHash
    )
      return;
    const conditions: StudyFrame['conditions'] = [];
    if (!assessment.supportOverride && !assessment.joint) {
      for (const item of [...assessment.loads, ...assessment.constraints]) {
        if (item.kind !== 'force' && item.kind !== 'fixed') continue;
        for (const target of item.targets) {
          if (target.kind !== 'face') continue;
          conditions.push({
            label: item.kind === 'force' ? '荷重' : '固定',
            at: target.ref.hint.centroid,
            body: target.body ?? assessment.source.bodyId,
            face: JSON.stringify(target.ref.name),
            vector: item.kind === 'force' ? item.force : undefined,
          });
        }
      }
    }
    frames.push({
      conditions,
      mass:
        !assessment.joint && audit.volume != null && assessment.material?.density
          ? audit.volume * assessment.material.density * 1e6
          : undefined,
      title,
      details:
        '最大移動 ' +
        audit.deviation.toPrecision(5) +
        ' mm · メッシュ ' +
        audit.referenceHash.slice(0, 12),
      series: trial
        ? undefined
        : '基準形状 · 独立再メッシュ ' +
          run?.builds.kernel.slice(12, 24) +
          ' · メッシュ ' +
          audit.referenceHash.slice(0, 12),
      syntheticStrength: /synthetic|合成/i.test(assessment.values.source),
      source,
      mesh: audit.referenceHash,
      safety: [assessment.yield, assessment.brittle].map((check) =>
        safetyText(
          check,
          assessment.holds.length > 0 || /synthetic|合成/i.test(assessment.values.source),
        ),
      ),
      hold: assessment.holds,
      factors: [assessment.yield, assessment.brittle].map((c) =>
        !assessment.holds.length &&
        !/synthetic|合成/i.test(assessment.values.source) &&
        ['指定基準内', '指定基準未達'].includes(c.result)
          ? (c.factor ?? undefined)
          : undefined,
      ),
      sensitivity: trial,
      heldModes: [
        ...(assessment.yield.result === '判定保留' ? ['降伏'] : []),
        ...(assessment.brittle.result === '判定保留' ? ['脆性引張'] : []),
      ],
      force: level.metrics['reaction-force']!,
      error: trial ? (assessment.boundary?.relative.displacement ?? undefined) : undefined,
      tolerance: assessment.boundary?.tolerance,
      peaks: {
        'von-mises': { at: level.trace.slice(0, 3), value: level.metrics['max-von-mises']! },
        'principal-1': { at: audit.principalPoint, value: level.trace[4]! },
        displacement: { at: audit.displacementPoint, value: level.metrics['max-displacement']! },
      },
    });
  };
  if (run && base) {
    append('基準', run.displaySource, base);
    if (base.balanced)
      append('体積補償 0.3 mm', run.balancedTrial?.displaySource, base.balanced, true);
    for (const row of base.comparisons ?? []) {
      const trial = run.boundaryTrials?.find(
        (t) => t.limit === row.limit && !!t.shear === !!row.shear,
      );
      if (row.assessment)
        append(
          (row.shear ? 'せん断' : '横収縮') + ' ' + row.limit + ' mm',
          trial?.run?.displaySource,
          row.assessment,
          true,
        );
    }
  }
  return (
    <details className="simulation-strength-study">
      <summary>現在の条件で独立再メッシュ・安全率</summary>
      {!job.current && (
        <StudyArchive
          context={{ inputHash: simulationInputHash(doc), studyId: study.id }}
          key={assemblyKey + simulationInputHash(doc)}
          binding={assemblyKey + simulationInputHash(doc)}
          run={frames.length ? run : undefined}
          values={values}
          restore={(entry) => {
            setRun(entry.run);
            set(entry.values);
            updateWall(undefined);
            openReview(false);
            message(entry.run.builds.solver);
          }}
        />
      )}
      {base?.balanceError && <p>{base.balanceError}</p>}
      {base && run?.displayInputHash && frames.length === 0 && (
        <p>
          表面分布は未取得、または解析条件と一致しません。境界11,000面を超える場合は全体値のみ表示します。
        </p>
      )}
      {frames.length > 0 && (
        <button ref={reviewButton} type="button" onClick={() => openReview(true)}>
          解析結果を3Dで確認
        </button>
      )}
      {review && frames.length > 0 && (
        <ResultWorkspace
          name={[doc.name || study.name, material?.name].filter(Boolean).join(' · ')}
          frames={frames}
          wall={
            wall && !doc.bodies?.length && run?.builds.kernel === 'STEP ' + wall.stepHash
              ? wall
              : undefined
          }
          close={() => {
            openReview(false);
            reviewButton.current?.focus({ preventScroll: true });
          }}
        />
      )}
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
      {runner.wallCheck && !job.current && (
        <WallPanel
          key={'wall-' + JSON.stringify([doc.source, doc.bodies])}
          bodies={[doc.source.bodyId, ...(doc.bodies ?? []).map((part) => part.bodyId)]}
          onSummary={updateWall}
          run={runner.wallCheck}
        />
      )}
      {runner.assembly && doc.bodies?.length && !job.current ? (
        <AssemblyPanel
          key={'assembly-' + assemblyKey}
          binding={assemblyKey}
          names={doc.bonds?.map((b) => b.name) ?? []}
          post={(data, signal) => runner.assembly!(study.id, data, signal)}
        />
      ) : null}
      {runner.stepSolve && !job.current && (
        <details>
          <summary>曲面STEPのサーバー解析</summary>
          <p>
            {doc.bodies?.length
              ? '接合する全STEP・各配置・各材料（接合ごとに一致面1組）'
              : '選択したSTEP全体'}
            、材料・面固定・荷重・寸法を同一サイトの解析サービスに送信します。Gmshの全体寸法と最小寸法を使用します。円形拘束縁の細分化では固定面の円周に最小寸法を適用します。
          </p>
          <button type="button" disabled={!!blocked} onClick={() => start(true)}>
            STEPを送信してNGSolveで再解析
          </button>
          {!!doc.bodies?.length && (
            <button
              type="button"
              disabled={!!blocked}
              onClick={() => start(true, false, false, true)}
            >
              X軸に並ぶ一定断面の接合をスイープ分割して再解析
            </button>
          )}
          {!doc.bodies?.length && (
            <details>
              <summary>円筒面の分布ばね支持（完全固定とは別条件）</summary>
              <p>
                局所Z軸に平行な円筒面を指定してください。単一面は一定断面をスイープ分割し、複数面は段差を保持し、二次形状・三次変位の四面体で解析します。各面の固定を全方向のばねに置換します。剛性は端でゼロ、中央で最大の正弦二乗分布。実機の支持剛性を確認してください。単一面の最初の3段の寸法比は1、0.8、0.73です。複数面では要素形状を最適化し、寸法比は1、0.8、0.72、0.64です。
              </p>
              <label>
                中央の支持剛性 N/mm³
                <input
                  type="number"
                  disabled={!!job.current}
                  value={spring || ''}
                  onChange={(e) => {
                    setSpring(Number(e.target.value));
                    openReview(false);
                    setRun(undefined);
                  }}
                />
              </label>
              <button
                type="button"
                disabled={!!blocked || !(spring > 0 && spring < 1e10)}
                onClick={() => start(true, false, true, false, spring)}
              >
                STEPを送信して分布ばね支持で再解析
              </button>
              <button
                type="button"
                disabled={!!blocked || !(spring > 0 && spring < 1e10)}
                onClick={() => start(true, true, true, false, spring)}
              >
                STEPを送信して分布ばね支持の境界誤差を比較
              </button>
              <p>
                複数の円筒面を支持する場合は、指定面の外接箱も保護し、最小外形寸法の1/3の幅で移動量を滑らかに増やします。
              </p>
            </details>
          )}
          {!doc.bodies?.length && (
            <button type="button" disabled={!!blocked} onClick={() => start(true, true, true)}>
              STEPを送信して円形拘束縁を局所細分化・比較
            </button>
          )}
          <p>
            境界感度試験はSTEPのローカルX両端と指定面を保持します。横収縮の上限は0 / 0.1 / 0.3 /
            0.05 mm。別条件として0.3 mmの断面せん断も比較します。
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
          {result.interfaces?.map(({ bond, spec, factor, multiplier, withinTestRange }, i) => {
            const key = result.input + '-' + i;
            const change = (patch: Spec) =>
              update({ ...specs, [key]: { ...spec, confirmed: false, ...patch } });
            return (
              <fieldset key={key} style={{ minWidth: 0 }}>
                <legend>{bond.name} 界面剥離開始</legend>
                <label>
                  強度データの種別
                  <select
                    value={spec.evidence ?? ''}
                    onChange={(e) => change({ evidence: e.target.value as Spec['evidence'] })}
                  >
                    <option value="">未指定</option>
                    <option value="synthetic">合成値</option>
                    <option value="reference">参照解</option>
                    <option value="measured">試験実測値</option>
                  </select>
                </label>
                {Object.entries(fields).map(([k, label]) => (
                  <label key={k} style={{ display: 'block' }}>
                    {label}
                    <input
                      style={{ maxWidth: '100%' }}
                      value={spec[k as keyof typeof fields] ?? ''}
                      onChange={(e) => change({ [k]: e.target.value })}
                    />
                  </label>
                ))}
                <label>
                  <input
                    type="checkbox"
                    checked={!!spec.confirmed}
                    onChange={(e) => change({ confirmed: e.target.checked })}
                  />
                  試験条件と薄層近似の適用を確認済み
                </label>
                <p>
                  比例荷重で開口とせん断の各最大値を二乗和で評価。圧縮寄与なし。層の変形は未考慮。
                </p>
                {withinTestRange === false && (
                  <p>試験上下限の不足または温度・接着層厚が適用範囲外のため保留</p>
                )}
                {spec.evidence !== 'measured' && (
                  <p>比較用開始荷重倍率 {multiplier?.toFixed(3) ?? '保留'} · 実材料の評価対象外</p>
                )}
                <p>標本から推定した開始安全率 {factor?.toFixed(3) ?? '保留'} · 総合判定保留</p>
              </fieldset>
            );
          })}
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
              {result.levels.map(({ boundaryAudit: a }, level) =>
                a?.joint?.peaks?.map(
                  ({ resultant: r }, i) =>
                    r && (
                      <details key={level + '-' + i}>
                        <summary>
                          段 {level + 1}・接合 {i + 1} 両面の積分力の不釣合い{' '}
                          {r.tractionImbalanceN.toExponential(3)} N
                        </summary>
                        <p>
                          面積 {r.areaMm2.toFixed(4)} mm² · {r.quadraturePoints} 積分点 · 最大変位差{' '}
                          {r.displacementJumpMm.toExponential(3)} mm
                        </p>
                        {r.forceN.map((f, k) => (
                          <p key={k}>
                            立体 {r.owners[k]! + 1} の外向き法線での界面力 (X, Y, Z) = (
                            {f.map((n) => n.toPrecision(5)).join(', ')}) N
                          </p>
                        ))}
                      </details>
                    ),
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
          {runner.cadControl && result.joint && (
            <InterfaceControl
              key={'control-' + result.input}
              post={(data, signal) => runner.cadControl!('interface', data, signal)}
            />
          )}
          {runner.cadControl && result.comparisons && !result.joint && (
            <CadControl
              frames={frames}
              doc={doc}
              study={study}
              values={values}
              key={result.input}
              editor={result}
              post={runner.cadControl}
            />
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
