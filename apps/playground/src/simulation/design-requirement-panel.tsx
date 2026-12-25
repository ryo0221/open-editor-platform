import { useEffect, useRef, useState, useMemo } from 'react';
import {
  confirmDesignRequirement,
  draftFromRequirement,
  emptyRequirementDraft,
  isDesignRequirementConfirmed,
  parseRequirementDraft,
  requirementConditionsOpen,
  requirementDraftOpen,
  mergeExtractedDraft,
  removeDraftItem,
  requirementFromDraft,
  requirementHash,
  ruleRequirementExtractor,
  updateDesignRequirement,
  type DesignRecord,
  type OptimizationBase,
  type RequirementDraft,
  type RequirementExtractor,
  type RequirementOpen,
  type SimulationStaticStudy,
} from '@editor-platform/simulation-core';
import {
  baseOf,
  designFaces,
  designVariableChoices,
  faceLabel,
  recordWithRequirement,
  sameDesignRequirement,
  type DesignRecordUpdate,
} from './design-requirement';

/** U3: synthetic test values in the likeness of A6061-T6. Not a real stock's guaranteed values. */
export const syntheticA6061 = Object.freeze({
  name: 'A6061-T6（合成試験値）',
  youngsModulusMPa: 68_900,
  poissonsRatio: 0.33,
  densityKgM3: 2_700,
  yieldMPa: 275,
  strengthSource: '合成試験値（例題用。実材の保証値ではない）',
  conditions: '室温・静的荷重',
});
const kinds = { missing: '不足', conflict: '矛盾', ambiguous: '曖昧' } as const;
const metrics = { 'max-displacement': '最大変位', 'yield-safety-factor': '降伏安全率' } as const;
/** The extractors this Host offers. Each one's output goes through `parseRequirementDraft`. */
export type RequirementExtractorOptions = Record<
  string,
  {
    label: string;
    extract: RequirementExtractor;
    /** Why it cannot be used here. It is shown; no other reader takes its place. */
    unavailable?: string;
  }
>;
export const defaultExtractors: RequirementExtractorOptions = {
  rule: { label: '規則（AIを使わない）', extract: ruleRequirementExtractor() },
};

function Num({
  label,
  value,
  onChange,
  unit,
}: {
  label: string;
  value: number | null;
  onChange(value: number | null): void;
  unit?: string;
}) {
  return (
    <label className="simulation-field">
      <span>
        {label}
        {unit ? ` (${unit})` : ''}
      </span>
      <input
        type="number"
        step="any"
        aria-label={label}
        value={value ?? ''}
        onChange={(e) => {
          const v = e.target.value.trim() === '' ? null : Number(e.target.value);
          onChange(v !== null && Number.isFinite(v) ? v : null);
        }}
      />
    </label>
  );
}

/** The user's text with the places the items were read from marked; `active` is the chosen one. */
function SourceText({
  text,
  spans,
  active,
}: {
  text: string;
  spans: { key: string; span: [number, number] }[];
  active?: string;
}) {
  const points = [...text];
  const sorted = [...spans].sort((a, b) => a.span[0] - b.span[0]);
  const parts: React.ReactNode[] = [];
  let at = 0;
  for (const { key, span } of sorted) {
    if (span[0] < at || span[1] > points.length) continue;
    parts.push(points.slice(at, span[0]).join(''));
    parts.push(
      <mark key={key} data-item={key} className={key === active ? 'design-active' : undefined}>
        {points.slice(span[0], span[1]).join('')}
      </mark>,
    );
    at = span[1];
  }
  parts.push(points.slice(at).join(''));
  return (
    <p className="design-source" aria-label="原文">
      {parts}
    </p>
  );
}

/**
 * #304: the requirement of the autonomous design, read from the user's text, shown beside it,
 * edited, and confirmed before anything runs. A confirmation is saved as a version of the design
 * record; any edit after it removes the confirmation at once.
 */
export function DesignRequirementPanel({
  base,
  study,
  stored,
  load,
  save,
  update,
  extractors = defaultExtractors,
}: {
  base: OptimizationBase;
  study: SimulationStaticStudy;
  /** The saved design record of this analysis, if any. */
  stored: DesignRecord | undefined;
  /** Keeps `record` as the next version of the design record. False when it was not saved. */
  /** The saved record as it is now, whatever this panel was last drawn with. */
  load(): DesignRecord | undefined;
  /** Saves `record` when the stored record is still `from` (the Host's one save). */
  save(record: DesignRecord, from: DesignRecord | undefined): Promise<boolean>;
  /** Changes the record as it is at the write (the Host's one update). */
  update(
    change: (latest: DesignRecord | undefined) => DesignRecord | undefined,
  ): Promise<DesignRecordUpdate>;
  extractors?: RequirementExtractorOptions;
}) {
  const [draft, setDraft] = useState<RequirementDraft>(() =>
    stored ? draftFromRequirement(stored.requirement) : emptyRequirementDraft(''),
  );
  const [variables, setVariables] = useState(() => designVariableChoices(base, stored?.variables));
  const [origin, setOrigin] = useState(Object.keys(extractors)[0]!);
  const [active, setActive] = useState<string>();
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const protectedRefs = useMemo(
    () => designFaces(base, study.id, stored?.protectedRefs),
    [base, study.id, stored?.protectedRefs],
  );
  const roles = protectedRefs.map((p) => p.role);
  const chosen = variables.filter((v) => v.enabled).map(({ enabled: _, ...v }) => v);
  const context = {
    roles,
    variables: chosen,
    parameters: base.cad.parameters.flatMap((p) =>
      p.type === 'length' && p.value !== undefined ? [{ id: p.id, valueMm: p.value }] : [],
    ),
  };
  const fixedVariables =
    !!stored?.generations.length &&
    chosen.map((v) => v.parameterId).join('\n') !==
      stored.variables.map((v) => v.parameterId).join('\n');
  const requirement = requirementFromDraft(draft, context, stored?.requirement);
  const candidate =
    requirement && !fixedVariables
      ? recordWithRequirement(stored, requirement, chosen, protectedRefs, baseOf(base, study.id))
      : undefined;
  const open: RequirementOpen[] = [
    ...requirementDraftOpen(draft, context),
    ...(base.analysisVersion
      ? []
      : [{ field: 'base', kind: 'missing' as const, detail: '解析をバージョン保存してください' }]),
    ...(fixedVariables
      ? [
          {
            field: 'variables',
            kind: 'conflict' as const,
            detail: '世代がある記録では設計変数の構成を変えられません',
          },
        ]
      : []),
    ...(candidate && base.analysisVersion ? requirementConditionsOpen(candidate, base) : []),
  ];
  const confirmed =
    !!stored &&
    isDesignRequirementConfirmed(stored) &&
    (!touched ||
      (!!candidate &&
        requirementHash(candidate) === stored.requirement.confirmation?.requirementHash));

  // An answer may come after this panel was replaced (an import): it is then nobody's.
  const alive = useRef(true);
  useEffect(
    () => () => {
      alive.current = false;
    },
    [],
  );
  // Every edit goes through here: a confirmed requirement stops being one before the edit shows.
  // The confirmation is taken off the record as it is at the write (the Host's `update`), so what
  // other tabs added meanwhile (generations, evaluations, decisions) stays.
  const edit = (change: () => void) => {
    change();
    setTouched(true);
    setMessage('');
    const now = load();
    if (now && isDesignRequirementConfirmed(now) && !busy) {
      setBusy(true);
      void update((latest) =>
        latest && isDesignRequirementConfirmed(latest)
          ? updateDesignRequirement(latest, {})
          : undefined,
      )
        .then((done) =>
          setMessage(
            done === 'saved'
              ? '編集したので確認を外しました。'
              : done === 'not-saved'
                ? '確認を外せませんでした。'
                : '',
          ),
        )
        .finally(() => setBusy(false));
    }
  };
  const patch = (change: (d: RequirementDraft) => void) =>
    edit(() =>
      setDraft((d) => {
        const next = structuredClone(d);
        change(next);
        return next;
      }),
    );
  async function read() {
    setBusy(true);
    setMessage('');
    const text = draft.sourceText;
    // What the reading was asked for. An answer is taken only into the same requirement: one
    // that was edited, confirmed again or imported meanwhile keeps what it has.
    const asked = load();
    const stale = () => !alive.current || !sameDesignRequirement(load(), asked);
    const dropped = () =>
      setMessage('読み取っている間に設計要求が変わったので、結果は取り込みませんでした。');
    try {
      const raw = await extractors[origin]!.extract(text);
      if (stale()) return dropped();
      const { draft: parsed, issues } = parseRequirementDraft(text, raw);
      if (parsed) {
        edit(() => setDraft(mergeExtractedDraft(draft, parsed)));
        setMessage('要求文から項目を読み取りました。原文と見比べて確かめてください。');
      } else {
        edit(() => setDraft({ ...emptyRequirementDraft(text), material: draft.material }));
        setMessage(
          `抽出結果を読めませんでした（${issues
            .slice(0, 3)
            .map((i) => `${i.path}: ${i.code}`)
            .join('、')}）。項目を手で入力してください。`,
        );
      }
    } catch {
      if (stale()) return dropped();
      edit(() => setDraft({ ...emptyRequirementDraft(text), material: draft.material }));
      setMessage('抽出に失敗しました。項目を手で入力してください。');
    } finally {
      setBusy(false);
    }
  }
  async function confirm() {
    if (!candidate || open.length) return;
    setBusy(true);
    try {
      // Confirmed over the record the candidate was made from: one that moved since is not.
      const ok = await save(
        confirmDesignRequirement(candidate, null, new Date().toISOString()),
        stored,
      );
      setMessage(ok ? '確認して保存しました。' : '保存できませんでした。');
      if (ok) setTouched(false);
    } finally {
      setBusy(false);
    }
  }
  const spans = [
    ...draft.constraints.flatMap((c, i) =>
      c.span ? [{ key: `constraints[${i}]`, span: c.span }] : [],
    ),
    ...draft.loads.flatMap((l, i) => (l.span ? [{ key: `loads[${i}]`, span: l.span }] : [])),
    ...draft.fixtures.flatMap((f, i) => (f.span ? [{ key: `fixtures[${i}]`, span: f.span }] : [])),
  ];
  const from = (span?: [number, number]) => (span ? '原文' : '手入力');
  const analysed = base.analysis.materials.find((m) => m.id === base.analysis.materialId);
  const m = draft.material;
  const text = (label: string, key: 'name' | 'strengthSource' | 'conditions') => (
    <label className="simulation-field">
      {label}
      <input
        aria-label={label}
        value={m[key] ?? ''}
        onChange={(e) =>
          patch((d) => {
            d.material[key] = (e.target.value || (key === 'conditions' ? '' : null)) as never;
          })
        }
      />
    </label>
  );
  const face = (label: string, value: string | null, onChange: (role: string | null) => void) => (
    <label className="simulation-field">
      {label}
      <select
        aria-label={label}
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value || null)}
      >
        <option value="">（未選択）</option>
        {[...new Set([...roles, ...(value ? [value] : [])])].map((role) => (
          <option key={role} value={role}>
            {faceLabel(role)}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <div className="design-requirement">
      <p className="simulation-note" role="status" aria-label="設計要求の状態">
        {confirmed
          ? `確認済み（要求 ${stored.requirement.id}・第 ${stored.requirement.revision} 版）`
          : stored
            ? '未確認（保存済みの要求は確認が外れています）'
            : '未確認（まだ保存していません）'}
      </p>
      <div className="design-columns">
        <fieldset className="simulation-group" disabled={busy}>
          <legend>要求文</legend>
          <label className="simulation-field simulation-field-wide">
            <textarea
              aria-label="要求文"
              rows={5}
              value={draft.sourceText}
              placeholder="例: 取付面を固定し、荷重面に+x方向500 Nの荷重をかける。最大変位は0.5 mm以下、降伏に対する安全率は3以上で、できるだけ軽くしたい。"
              onChange={(e) =>
                // The places read from the old text no longer point into the new one.
                patch((d) => {
                  d.sourceText = e.target.value;
                  for (const item of [...d.constraints, ...d.loads]) delete item.span;
                })
              }
            />
          </label>
          <label className="simulation-field">
            抽出の方法
            <select
              aria-label="抽出の方法"
              value={origin}
              onChange={(e) => setOrigin(e.target.value)}
            >
              {Object.entries(extractors).map(([id, x]) => (
                <option key={id} value={id} disabled={!!x.unavailable}>
                  {x.label}
                </option>
              ))}
            </select>
          </label>
          {Object.values(extractors)
            .filter((x) => x.unavailable)
            .map((x) => (
              <p key={x.label} className="simulation-note">
                {x.unavailable}
              </p>
            ))}
          <button
            type="button"
            disabled={!draft.sourceText.trim() || !!extractors[origin]?.unavailable}
            onClick={() => void read()}
          >
            要求を読み取る
          </button>
          <SourceText text={draft.sourceText} spans={spans} active={active} />
        </fieldset>
        <fieldset className="simulation-group" disabled={busy}>
          <legend>項目</legend>
          <label>
            <input
              type="checkbox"
              checked={!!draft.objective}
              onChange={(e) =>
                patch((d) => {
                  d.objective = e.target.checked ? { metric: 'mass', sense: 'minimize' } : null;
                })
              }
            />
            目的: 質量を最小にする
          </label>
          {draft.constraints.map((c, i) => (
            <div
              key={i}
              className="design-item"
              data-item={`constraints[${i}]`}
              onFocus={() => setActive(`constraints[${i}]`)}
            >
              <Num
                label={`${metrics[c.metric]} ${c.bound === 'max' ? '以下' : '以上'}`}
                unit={c.metric === 'max-displacement' ? 'mm' : undefined}
                value={c.value}
                onChange={(v) =>
                  patch((d) => {
                    d.constraints[i]!.value = v;
                    delete d.constraints[i]!.span;
                  })
                }
              />
              <small>
                出所: {from(c.span)}{' '}
                <button
                  type="button"
                  onClick={() => edit(() => setDraft((d) => removeDraftItem(d, 'constraints', i)))}
                >
                  削除
                </button>
              </small>
            </div>
          ))}
          <div>
            {(Object.keys(metrics) as (keyof typeof metrics)[]).map((metric) => (
              <button
                key={metric}
                type="button"
                onClick={() =>
                  patch((d) => {
                    d.constraints.push({
                      metric,
                      bound: metric === 'max-displacement' ? 'max' : 'min',
                      value: null,
                    });
                  })
                }
              >
                {metrics[metric]}の制約を追加
              </button>
            ))}
          </div>
          {draft.loads.map((l, i) => (
            <div
              key={i}
              className="design-item"
              data-item={`loads[${i}]`}
              onFocus={() => setActive(`loads[${i}]`)}
            >
              <Num
                label={`荷重${i + 1} 大きさ`}
                unit="N"
                value={l.magnitudeN}
                onChange={(v) =>
                  patch((d) => {
                    d.loads[i]!.magnitudeN = v;
                    delete d.loads[i]!.span;
                  })
                }
              />
              {(['x', 'y', 'z'] as const).map((axis, k) => (
                <Num
                  key={axis}
                  label={`荷重${i + 1} 向き ${axis}`}
                  value={l.direction?.[k] ?? null}
                  onChange={(v) =>
                    patch((d) => {
                      const next = [...(d.loads[i]!.direction ?? [0, 0, 0])] as [
                        number,
                        number,
                        number,
                      ];
                      next[k] = v ?? 0;
                      d.loads[i]!.direction = next.some((x) => x !== 0) ? next : null;
                    })
                  }
                />
              ))}
              {face(`荷重${i + 1} 面`, l.role, (role) =>
                patch((d) => void (d.loads[i]!.role = role)),
              )}
              <small>
                出所: {from(l.span)}{' '}
                <button
                  type="button"
                  onClick={() => edit(() => setDraft((d) => removeDraftItem(d, 'loads', i)))}
                >
                  削除
                </button>
              </small>
            </div>
          ))}
          <div>
            <button
              type="button"
              onClick={() =>
                patch((d) => void d.loads.push({ role: null, magnitudeN: null, direction: null }))
              }
            >
              荷重を追加
            </button>
            <button
              type="button"
              onClick={() => patch((d) => void d.fixtures.push({ role: null, kind: 'fixed' }))}
            >
              取付を追加
            </button>
          </div>
          {draft.fixtures.map((f, i) => (
            <div key={i} className="design-item">
              {face(`取付${i + 1} 面（固定）`, f.role, (role) =>
                patch((d) => void (d.fixtures[i]!.role = role)),
              )}
              <label>
                {`取付${i + 1} 拘束`}
                <select
                  onFocus={() => setActive(`fixtures[${i}]`)}
                  aria-label={`取付${i + 1} 拘束`}
                  value={f.kind ?? ''}
                  onChange={(e) =>
                    patch(
                      (d) =>
                        void (d.fixtures[i]!.kind = e.target.value === 'fixed' ? 'fixed' : null),
                    )
                  }
                >
                  <option value="">未確定</option>
                  <option value="fixed">固定</option>
                </select>
              </label>
              <small>
                出所: {from(f.span)}{' '}
                <button
                  type="button"
                  onClick={() => edit(() => setDraft((d) => removeDraftItem(d, 'fixtures', i)))}
                >
                  削除
                </button>
              </small>
            </div>
          ))}
        </fieldset>
        <fieldset className="simulation-group" disabled={busy}>
          <legend>材料</legend>
          {text('材種', 'name')}
          <Num
            label="ヤング率"
            unit="MPa"
            value={m.youngsModulusMPa}
            onChange={(v) => patch((d) => void (d.material.youngsModulusMPa = v))}
          />
          <Num
            label="ポアソン比"
            value={m.poissonsRatio}
            onChange={(v) => patch((d) => void (d.material.poissonsRatio = v))}
          />
          <Num
            label="密度"
            unit="kg/m³"
            value={m.densityKgM3}
            onChange={(v) => patch((d) => void (d.material.densityKgM3 = v))}
          />
          <Num
            label="降伏強さ"
            unit="MPa"
            value={m.yieldMPa}
            onChange={(v) => patch((d) => void (d.material.yieldMPa = v))}
          />
          {text('強度の出典', 'strengthSource')}
          {text('条件', 'conditions')}
          <div>
            <button
              type="button"
              disabled={!analysed}
              onClick={() =>
                patch((d) => {
                  d.material.youngsModulusMPa = analysed!.youngsModulus;
                  d.material.poissonsRatio = analysed!.poissonsRatio;
                  // t/mm³ in the analysis.
                  d.material.densityKgM3 = Number((analysed!.density * 1e12).toPrecision(12));
                })
              }
            >
              解析の材料値を使う
            </button>
            <button
              type="button"
              onClick={() => patch((d) => void (d.material = { ...syntheticA6061 }))}
            >
              A6061-T6 相当の合成試験値を使う
            </button>
          </div>
          <p className="simulation-note">合成試験値は例題用の値で、実材の保証値ではありません。</p>
        </fieldset>
        <fieldset className="simulation-group" disabled={busy}>
          <legend>設計変数（mm）</legend>
          {variables.map((v, i) => {
            const set = (values: Partial<typeof v>) =>
              edit(() =>
                setVariables(variables.map((w, j) => (i === j ? { ...w, ...values } : w))),
              );
            return (
              <div key={v.parameterId} className="design-item">
                <label>
                  <input
                    type="checkbox"
                    checked={v.enabled}
                    onChange={(e) => set({ enabled: e.target.checked })}
                  />
                  {v.name}（{v.parameterId}）
                </label>
                {v.enabled && (
                  <>
                    <Num
                      label={`${v.name} 下限`}
                      value={v.min}
                      onChange={(x) => set({ min: x ?? NaN })}
                    />
                    <Num
                      label={`${v.name} 上限`}
                      value={v.max}
                      onChange={(x) => set({ max: x ?? NaN })}
                    />
                    <Num
                      label={`${v.name} 初期値`}
                      value={v.initial}
                      onChange={(x) => set({ initial: x ?? NaN })}
                    />
                  </>
                )}
              </div>
            );
          })}
          {!variables.length && (
            <p className="simulation-note">基準CADに長さの寸法がありません。</p>
          )}
          <p className="simulation-note">
            保護する面: {roles.length ? roles.map(faceLabel).join('、') : 'なし'}
          </p>
        </fieldset>
      </div>
      <ul aria-label="未確定の項目" className="design-open">
        {open.map((o, i) => (
          <li key={i} data-kind={o.kind}>
            <strong>{kinds[o.kind]}</strong> {o.detail}
          </li>
        ))}
      </ul>
      {!open.length && !confirmed && (
        <p className="simulation-note">
          未確定の項目はありません。内容を確かめてから確認してください。
        </p>
      )}
      <button
        type="button"
        disabled={busy || !!open.length || !candidate || confirmed}
        onClick={() => void confirm()}
      >
        確認して保存
      </button>
      {message && (
        <p className="simulation-note" role="status">
          {message}
        </p>
      )}
    </div>
  );
}
