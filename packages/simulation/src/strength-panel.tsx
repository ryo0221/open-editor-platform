import { useState } from 'react';
import { simulationInputHash, type SimulationDocument } from '@editor-platform/simulation-core';
import { assess, stable, trend, compareBoundaries, type Strength } from './assessment';
import type { StudyRun } from './run';

type Trial = { run: StudyRun; limit: number };
export function StrengthPanel({
  doc,
  run,
  id,
  tolerance,
}: {
  doc: SimulationDocument;
  run?: StudyRun;
  id: string;
  tolerance: number;
}) {
  const [saved, setSaved] = useState<Trial[]>([]);
  const [s, set] = useState<Strength>({
    mode: 'yield',
    unit: 'MPa',
    source: '',
    conditions: '',
    applicable: false,
    required: 1,
    strength: 0,
    widthMm: 0,
    depthMm: 0,
    halfCrackMm: 0,
    forceN: 0,
  });
  const limit = doc.mesh.facetToleranceMm ?? 0;
  const rows = run ? [...saved.filter((x) => x.limit !== limit), { run, limit }] : saved;
  if (!rows.length) return null;
  const comparison = compareBoundaries(
    rows.map((x) => x.run),
    tolerance,
  );
  const last = run?.levels.at(-1);
  const trace = last?.trace;
  const growth = trend(run?.levels ?? []);
  const reliable = !!run && stable(run, tolerance) && !doc.overrides?.length && !!doc.materialId;
  const adjusted = !!last?.boundaryAudit?.deviation;
  const boundary = comparison.at(-1);
  const boundaryReady =
    !adjusted ||
    (boundary?.relativeToReference.vonMises != null &&
      boundary.relativeToReference.vonMises <= tolerance &&
      boundary.relativeToReference.displacement != null &&
      boundary.relativeToReference.displacement <= tolerance &&
      (s.mode !== 'brittle' ||
        (boundary.relativeToReference.principal != null &&
          boundary.relativeToReference.principal <= tolerance)));
  const reconstructed = doc.mesh.facetToleranceMm !== undefined;
  const holds = [
    ...(growth.suspect ? ['suspected-singularity'] : []),
    ...(!reliable ? ['unverified-analysis'] : []),
    ...(growth.unresolved ? ['unresolved-peak'] : []),
    ...(!boundaryReady ? ['boundary-unverified'] : []),
    ...(s.mode === 'brittle' && !boundary?.principalReady ? ['principal-unverified'] : []),
    ...(s.mode === 'crack' && reconstructed ? ['unsupported-crack-geometry'] : []),
    ...(!s.applicable ||
    !s.source.trim() ||
    !s.conditions.trim() ||
    !(s.strength > 0 && s.required > 0)
      ? ['material-unconfirmed']
      : []),
  ];
  const result = trace
    ? assess(s, last!.metrics['max-von-mises']!, trace[4], trace[5], holds.length === 0)
    : undefined;
  const snapshot = {
    id,
    input: simulationInputHash(doc),
    material: doc.materials.find((m) => m.id === doc.materialId),
    source: doc.source,
    s,
    result,
    builds: run?.builds,
    holds,
    tolerance,
    relativeDenominator: 'absolute unadjusted reference; 0/0 = 0, nonzero/0 = unavailable',
    comparison: comparison.map((c, i) => ({ ...c, limit: rows[i].limit })),
    growth,
  };
  const numeric = (
    field: 'strength' | 'required' | 'halfCrackMm' | 'depthMm' | 'forceN' | 'widthMm',
    label: string,
  ) => (
    <label className="simulation-field">
      {label}
      <input
        type="number"
        min="0"
        step="any"
        value={s[field] || ''}
        onChange={(e) => set({ ...s, applicable: false, [field]: Number(e.target.value) })}
      />
    </label>
  );
  return (
    <details className="simulation-strength">
      <summary>応力履歴・境界誤差・材料評価</summary>
      {run?.levels.map(
        ({ jointAudit: a }, i) =>
          a && (
            <div key={i} style={{ overflowWrap: 'anywhere' }}>
              段階 {i + 1} · 接合の最大変位差成分 {a.maxJump.toExponential(4)} mm
              {a.forces.map((f, k) => (
                <p key={k}>
                  {a.bodies[k]} · 界面合力 N ({f.map((v) => v.toPrecision(6)).join(', ')})
                </p>
              ))}
            </div>
          ),
      )}
      {run?.levels.map(
        (l, i) =>
          l.trace && (
            <details key={i}>
              <summary>
                段階 {i + 1} · 局所半径 {l.trace[3].toPrecision(4)} mm · ピーク (
                {l.trace
                  .slice(0, 3)
                  .map((x) => x.toPrecision(4))
                  .join(', ')}
                ) mm
              </summary>
              <p>
                移動 {growth.drift[i - 1] ?? 0} mm · 最大 {l.metrics['max-von-mises']} MPa ·
                ピーク位置の変位 {l.trace[6]} mm
              </p>
              <p>
                最大主応力 {l.trace[4]} MPa{' '}
                {l.boundaryAudit?.principalPoint &&
                  '位置 (' +
                    l.boundaryAudit.principalPoint.map((x) => x.toPrecision(5)).join(', ') +
                    ') mm'}
              </p>
              {[l.boundaryAudit?.misesEdge, l.boundaryAudit?.principalEdge].map(
                (edge, k) =>
                  edge && (
                    <p key={k}>
                      {k ? '最大主応力' : 'ミーゼス応力'}のピークから入り隅（
                      {edge.vertices && `辺 ${edge.vertices.join('–')}、`}内角{' '}
                      {edge.angleDeg.toFixed(2)}°）まで {edge.distanceMm.toPrecision(4)} mm
                    </p>
                  ),
              )}
              <p>近傍 (x,y,z mm, σvM MPa)</p>
              {l.trace.slice(7).map(
                (_, k) =>
                  k % 4 === 0 && (
                    <div key={k}>
                      {l
                        .trace!.slice(7 + k, 11 + k)
                        .map((x) => x.toPrecision(4))
                        .join(', ')}
                    </div>
                  ),
              )}
            </details>
          ),
      )}
      <p>
        {growth.suspect
          ? '特異点の疑い。判定保留'
          : growth.unresolved
            ? '局所細分化の停滞・ピーク移動または段階不足のため判定保留'
            : reliable
              ? '応力・変位は指定許容差内'
              : '判定保留。細分化不足と特異点を区別できない場合があります。'}
      </p>
      <p>
        上限0 mmの収束解を基準に比較します。各実行後に比較に追加してから上限を変更してください。
      </p>
      {growth.nearCorner && (
        <p>
          ミーゼス応力のピーク近傍に入り隅があります。応力特異性の有無は形状と細分化履歴から検討してください。
        </p>
      )}
      {growth.principalNearCorner && <p>最大主応力のピーク近傍に入り隅があります。</p>}
      {(growth.nearCorner || growth.principalNearCorner) && !growth.cornerConfirmed && (
        <p>
          入り隅の応力が連続2回の細分化で2%以内に安定したことを確認できません。ピーク位置とメッシュを確認してください。
        </p>
      )}
      {growth.steps.map((step, i) => (
        <p key={i}>
          段階 {i + 2} ·{' '}
          {
            {
              moved: 'ピーク移動',
              stalled: '局所寸法が停滞',
              refined: '局所寸法が縮小',
            }[step]
          }{' '}
          · 移動 {growth.drift[i].toPrecision(4)} mm
        </p>
      ))}
      {comparison.map((c, i) => (
        <p key={i}>
          {(c.stressDeltaMPa !== null || c.displacementDeltaMm !== null) && (
            <>
              基準値に対する差（基準0で差がある場合は未評価）
              {Object.entries(c.relativeToReference).map(([key, value]) => (
                <span key={key}>
                  {' '}
                  {
                    {
                      vonMises: 'ミーゼス応力',
                      displacement: '変位',
                      principal: '最大主応力',
                    }[key]
                  }{' '}
                  {value === null
                    ? '未評価'
                    : (value * 100).toFixed(3) +
                      '% ' +
                      (value <= tolerance ? '範囲内' : '許容差外')}
                </span>
              ))}{' '}
              · ピーク移動{' '}
              {c.peakShiftMm === null ? '未評価' : c.peakShiftMm.toPrecision(4) + ' mm'} ·{' '}
            </>
          )}
          上限 {rows[i].limit} mm · {c.status.status} ·{' '}
          {c.reason?.detail ?? c.levels.at(-1)?.checks.find((x) => x.name === 'quality')?.detail} ·{' '}
          {c.stressDeltaMPa === null
            ? c.displacementDeltaMm === null
              ? '境界の影響未評価'
              : `応力の境界影響は未評価、変位差 ${c.displacementDeltaMm} mm`
            : `ミーゼス応力差 ${c.stressDeltaMPa} MPa / 変位差 ${c.displacementDeltaMm} mm / 最大主応力差 ${c.principalDeltaMPa === null ? '未評価' : c.principalDeltaMPa + ' MPa'}`}
        </p>
      ))}
      {run && (
        <button
          type="button"
          onClick={() =>
            setSaved(rows.slice(-8).map((x) => ({ ...x, run: { ...x.run, fields: undefined } })))
          }
        >
          比較に追加
        </button>
      )}
      {trace && (
        <>
          {!boundaryReady && (
            <p>近似境界の影響が未評価または許容差外のため材料判定を保留します。</p>
          )}
          {s.mode === 'brittle' && !boundary?.principalReady && (
            <p>最大主応力の収束または境界差が未確認、もしくは許容差外のため判定を保留します。</p>
          )}
          <p>
            材料 {doc.materialId} ·
            静的な単一材料の個別評価。総合安全性、疲労、混合モード、降伏後は対象外。
          </p>
          <select
            aria-label="評価基準"
            value={s.mode}
            onChange={(e) =>
              set({
                ...s,
                mode: e.target.value as Strength['mode'],
                strength: 0,
                applicable: false,
                unit: e.target.value === 'crack' ? 'MPa√m' : 'MPa',
              })
            }
          >
            <option value="yield">等方性延性材・初降伏（ミーゼス）</option>
            <option value="brittle">未き裂脆性材・最大主応力（引張）</option>
            <option value="crack" disabled={reconstructed}>
              中央貫通き裂板・モードI
            </option>
          </select>
          {numeric(
            'strength',
            s.mode === 'yield'
              ? '降伏強さ・耐力'
              : s.mode === 'crack'
                ? '破壊靱性 KIC'
                : '引張強さ',
          )}
          {reconstructed && <p>再構成立体には中央貫通き裂板の式を適用できません。</p>}
          {s.mode === 'crack' ? (
            <>
              <p>
                MPa√m · 一様遠方引張、線形弾性、2a/W ≤ 0.5。Y = √sec(πa/W)、KI = Y F/(W t)
                √(πa)（aはmに換算）。別入力の公称荷重を使用。
              </p>
              {numeric('halfCrackMm', '半長 a mm')}
              {numeric('widthMm', '全幅 W mm')}
              {numeric('depthMm', '板厚 t mm')}
              {numeric('forceN', '引張力 F N')}
            </>
          ) : (
            <select
              aria-label="強度単位"
              value={s.unit}
              onChange={(e) =>
                set({
                  ...s,
                  applicable: false,
                  unit: e.target.value as Strength['unit'],
                })
              }
            >
              <option>MPa</option>
              <option>GPa</option>
            </select>
          )}
          {numeric('required', '必要安全率')}
          <label className="simulation-field">
            材料値・形状係数の出典
            <input value={s.source} onChange={(e) => set({ ...s, source: e.target.value })} />
          </label>
          <label className="simulation-field">
            適用条件
            <input
              value={s.conditions}
              onChange={(e) => set({ ...s, conditions: e.target.value })}
            />
          </label>
          <label className="strength-confirm">
            <input
              type="checkbox"
              checked={s.applicable}
              onChange={(e) => set({ ...s, applicable: e.target.checked })}
            />
            材料・形状・荷重と評価法の適用条件を確認済み
          </label>
          {s.mode === 'yield' && <p>支配位置 ({trace.slice(0, 3).join(', ')}) mm</p>}
          <p className="strength-result">
            <strong>{result?.result}</strong>{' '}
            {result?.factor !== undefined && (
              <>
                <br />
                強度 {result.resistance?.toPrecision(5)} ÷ 作用値 {result.demand?.toPrecision(5)}{' '}
                {s.mode === 'crack' ? 'MPa√m' : 'MPa'}
                <br />
                安全率 {result.factor.toPrecision(5)} · 余裕率 {result.margin?.toPrecision(4)}
              </>
            )}
          </p>
        </>
      )}
      <a
        download="assessment.json"
        href={
          'data:application/json;charset=utf-8,' +
          encodeURIComponent(JSON.stringify(snapshot, null, 2))
        }
      >
        履歴・条件・判定をJSON保存
      </a>
    </details>
  );
}
