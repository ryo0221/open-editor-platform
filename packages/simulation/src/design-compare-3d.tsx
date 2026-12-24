/**
 * Two generations of a design record in 3D, side by side (docs/autonomous-design/
 * comparison-history-design.md, 2世代の3D比較): one camera and one scale for both panes, one
 * legend and one deformation scale. The shapes and fields come from the Host
 * (`GenerationViewSource`); an answer that is no longer asked for is dropped.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { CadMesh } from '@editor-platform/cad-kernel-occt';
import {
  evaluationHistory,
  type DesignRecord,
  type ResolvedDesignInputs,
} from '@editor-platform/simulation-core';
import { verdictMark } from './design-chart';
import {
  fitSharedView,
  keepAnswer,
  meshBounds,
  sameRequest,
  sharedDeformationScale,
  sharedRange,
  sharedScalars,
  type GenerationMissing,
  type GenerationViewSource,
  type PaneAnswers,
  type PaneRequest,
  type SharedView,
} from './design-view';
import { resultDisplay, resultGradient, type ResultSource } from './results';
import { SimulationViewport } from './viewport';

const noMarks: never[] = [];
const missingText: Record<string, string> = {
  'not-reproduced': '候補を再現できません。基準の版と世代の寸法から同じ形状を作れませんでした。',
  'shape-not-made': 'この世代は形状を作れませんでした。',
  'no-fields': '解析結果の場がありません。再評価すると表示できます。',
  'not-evaluated': 'まだ評価していません。',
  'input-changed': '保持している場は今の入力のものではありません。再評価すると表示できます。',
  failed: '表示用の資料を取得できませんでした。',
};
const sentence = (code: string) => missingText[code] ?? `表示できません（${code}）。`;
const isMissing = (x: unknown): x is GenerationMissing =>
  !!x && typeof x === 'object' && 'missing' in x;
const fmt = (v: number) => (Number.isFinite(v) ? Number(v.toPrecision(3)).toString() : '—');

type Loaded = PaneAnswers<CadMesh | GenerationMissing, ResultSource | GenerationMissing>;
/** One side's material, kept only while it answers what the side asks for now. */
function usePane(source: GenerationViewSource, request: PaneRequest) {
  const [loaded, setLoaded] = useState<Loaded>();
  const wanted = useRef(request);
  wanted.current = request;
  const { recordId, recordVersion, generationId, evaluationId } = request;
  useEffect(() => {
    const asked: PaneRequest = { recordId, recordVersion, generationId, evaluationId };
    // A late answer for what was shown before is dropped here, not drawn over the new choice.
    const keep = (part: Pick<Loaded, 'shape' | 'fields'>) =>
      setLoaded((now) => keepAnswer(wanted.current, now, asked, part));
    const failed = (): GenerationMissing => ({ missing: 'failed' });
    source.shape({ recordId, generationId }).then(
      (shape) => keep({ shape }),
      () => keep({ shape: failed() }),
    );
    if (evaluationId === undefined) keep({ fields: { missing: 'not-evaluated' } });
    else
      source.fields({ recordId, generationId, evaluationId }).then(
        (fields) => keep({ fields }),
        () => keep({ fields: failed() }),
      );
  }, [source, recordId, recordVersion, generationId, evaluationId]);
  return sameRequest(loaded?.request, request) ? loaded : undefined;
}

export function DesignCompare3D({
  record,
  resolved,
  recordId,
  recordVersion,
  source,
  a,
  b,
}: {
  record: DesignRecord;
  resolved: ResolvedDesignInputs;
  /** The record's Artifact and its version: what the Host's material is addressed by. */
  recordId: string;
  recordVersion: string;
  source: GenerationViewSource;
  /** The compared generations. */
  a: string;
  b: string;
}) {
  const sides = useMemo(
    () =>
      [a, b].map((generationId) => {
        const current = evaluationHistory(record, resolved, generationId).current;
        return {
          generationId,
          current,
          request: { recordId, recordVersion, generationId, evaluationId: current?.id },
        };
      }),
    [record, resolved, recordId, recordVersion, a, b],
  );
  const panes = [usePane(source, sides[0].request), usePane(source, sides[1].request)];
  const fields = panes.map((p) => (p?.fields && !isMissing(p.fields) ? p.fields : undefined));
  const scalars = sharedScalars(fields);
  const [scalarId, setScalarId] = useState<string>();
  const scalar = scalars.find((s) => s.id === scalarId) ?? scalars[0];
  const auto = sharedDeformationScale(fields);
  const [ownScale, setOwnScale] = useState<number>();
  const scale = ownScale ?? auto;
  const range = scalar ? sharedRange(fields, scalar.id) : undefined;
  const shown = useMemo(
    () =>
      panes.map((p, i) => {
        const f = fields[i];
        if (f && scalar && range) {
          const display = resultDisplay(f, scalar.id, scale, range);
          return { mesh: display.mesh, colors: display.colors };
        }
        return p?.shape && !isMissing(p.shape) ? { mesh: p.shape, colors: undefined } : undefined;
      }),
    [panes[0], panes[1], scalar?.id, scale, range?.[0], range?.[1]],
  );

  // One camera for both panes. It is fitted once, to both shapes; other generations keep it.
  const [shared, setShared] = useState<SharedView>();
  const hosts = [useRef<HTMLDivElement>(null), useRef<HTMLDivElement>(null)];
  const settled = panes.every((p) => p?.shape !== undefined);
  useEffect(() => {
    if (shared || !settled) return;
    const fit = fitSharedView(
      shown.map((s) => (s ? meshBounds(s.mesh) : undefined)),
      hosts.map((h) => {
        const el = h.current?.querySelector('.cad-canvas-host');
        return { widthPx: el?.clientWidth ?? 0, heightPx: el?.clientHeight ?? 0 };
      }),
    );
    if (fit) setShared(fit);
  });

  return (
    <section className="design-compare-3d" aria-label="2世代の3D比較">
      {source.synthetic && (
        <p className="simulation-note" role="note">
          3Dの資料は合成です。形と場は表示用に作ったもので、解析の結果ではありません。
        </p>
      )}
      <div className="design-compare-panes">
        {sides.map((side, i) => {
          const pane = panes[i];
          const mark = verdictMark(side.current?.verdict ?? null);
          const notes = [
            pane?.shape && isMissing(pane.shape) ? sentence(pane.shape.missing) : undefined,
            pane?.fields && isMissing(pane.fields) && !(pane.shape && isMissing(pane.shape))
              ? sentence(pane.fields.missing)
              : undefined,
          ].filter((x) => x !== undefined);
          return (
            <figure
              key={i}
              ref={hosts[i]}
              className="design-compare-pane"
              data-side={i ? 'b' : 'a'}
              data-generation={side.generationId}
              data-evaluation={side.current?.id}
              data-shown={shown[i] ? (fields[i] && scalar ? 'fields' : 'shape') : 'none'}
            >
              <figcaption>
                <strong>{side.generationId}</strong>
                <span data-verdict={side.current?.verdict ?? 'none'}>
                  {mark.mark} {mark.label}
                </span>
                {side.current && (
                  <span>{side.current.provenance === 'synthetic' ? '合成' : '実求解'}</span>
                )}
              </figcaption>
              <SimulationViewport
                label={`${side.generationId} の3D`}
                mesh={shown[i]?.mesh}
                colors={shown[i]?.colors}
                marks={noMarks}
                picking={false}
                onPickFace={() => {}}
                shared={shared}
                onShared={setShared}
                note={pane ? (notes[0] ?? '表示できる形状がありません。') : '読み込み中…'}
              />
              {notes.map((n) => (
                <p key={n} className="simulation-note" role="status">
                  {n}
                </p>
              ))}
            </figure>
          );
        })}
      </div>
      {scalar && range ? (
        <div className="simulation-legend-bar design-compare-legend" data-scalar={scalar.id}>
          <div className="simulation-range">
            {scalars.length > 1 ? (
              <select
                aria-label="表示する場"
                value={scalar.id}
                onChange={(e) => setScalarId(e.currentTarget.value)}
              >
                {scalars.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label} ({s.unit})
                  </option>
                ))}
              </select>
            ) : (
              <strong>
                {scalar.label} ({scalar.unit})
              </strong>
            )}
            <label>
              変形倍率 ×
              <input
                type="number"
                aria-label="変形倍率"
                min={0}
                step="any"
                value={Number(scale.toPrecision(3))}
                onChange={(e) => {
                  const v = e.currentTarget.valueAsNumber;
                  setOwnScale(Number.isFinite(v) && v >= 0 ? v : undefined);
                }}
              />
            </label>
          </div>
          <span className="simulation-gradient" style={{ background: resultGradient }} />
          <div className="simulation-range">
            <span data-range-lo={range[0]}>
              {fmt(range[0])} {scalar.unit}
            </span>
            <span>左右で同じ色の範囲・同じ変形倍率</span>
            <span data-range-hi={range[1]}>
              {fmt(range[1])} {scalar.unit}
            </span>
          </div>
        </div>
      ) : (
        <p className="simulation-note">
          色で比べられる場が両方にありません。形状だけを並べています。
        </p>
      )}
    </section>
  );
}
