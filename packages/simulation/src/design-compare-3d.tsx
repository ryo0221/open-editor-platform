import { ResultViewControls, useResultView } from './result-view';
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
  type DesignGeneration,
  type DesignRecord,
  type ResolvedDesignInputs,
} from '@editor-platform/simulation-core';
import {
  changedFaces,
  changeMarks,
  faceKeyAt,
  pickedDimensions,
  type FaceChange,
} from './design-change-faces';
import { verdictMark } from './design-chart';
import {
  compareModes,
  fitSharedView,
  keepAnswer,
  meshBounds,
  paneDisplay,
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
import { changeFaceWords, provenanceLabels } from './design-words';
import { askChangeComparisons } from './design-change-requests';
import { requestLineOf } from './request-line';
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
/** Why a shape or a field is not shown, in words; a code without wording is shown as it is. */
export const missingSentence = (code: string) => missingText[code] ?? `表示できません（${code}）。`;
const sentence = missingSentence;
const isMissing = (x: unknown): x is GenerationMissing =>
  !!x && typeof x === 'object' && 'missing' in x;
const fmt = (v: number) => (Number.isFinite(v) ? Number(v.toPrecision(3)).toString() : '—');

type Loaded = PaneAnswers<CadMesh | GenerationMissing, ResultSource | GenerationMissing>;
/**
 * One side's material, kept only while it answers what the side asks for now. A request names
 * its source: when the Host hands another source (a record read again, another record), nothing
 * held from the old one is shown, and its answers are dropped however late they come.
 */
function usePane(request: PaneRequest) {
  const [loaded, setLoaded] = useState<Loaded>();
  const wanted = useRef(request);
  wanted.current = request;
  const { source, recordId, recordVersion, generationId, evaluationId } = request;
  useEffect(() => {
    const asked: PaneRequest = { source, recordId, recordVersion, generationId, evaluationId };
    const from = source as GenerationViewSource;
    // An answer that comes after this request was replaced changes nothing.
    let live = true;
    const keep = (part: Pick<Loaded, 'shape' | 'fields'>) => {
      if (live) setLoaded((now) => keepAnswer(wanted.current, now, asked, part));
    };
    const failed = (): GenerationMissing => ({ missing: 'failed' });
    // In the line of the source, with the replay's frames and the changed dimensions' shapes: no
    // more than the line allows are out at a time. What is looked at goes ahead of what waits
    // (the shape before the field), and a side replaced before its turn asks for nothing.
    const line = requestLineOf(from);
    const still = () => live;
    if (evaluationId === undefined) keep({ fields: { missing: 'not-evaluated' } });
    else
      line(
        () =>
          Promise.resolve()
            .then(() => from.fields({ recordId, generationId, evaluationId }))
            .then(
              (fields) => keep({ fields }),
              () => keep({ fields: failed() }),
            ),
        true,
        still,
      );
    line(
      () =>
        Promise.resolve()
          .then(() => from.shape({ recordId, generationId }))
          .then(
            (shape) => keep({ shape }),
            () => keep({ shape: failed() }),
          ),
      true,
      still,
    );
    return () => {
      live = false;
    };
  }, [source, recordId, recordVersion, generationId, evaluationId]);
  return sameRequest(loaded?.request, request) ? loaded : undefined;
}

/** The faces each changed dimension of one generation moves, or why they are not known. */
/** By parameter id, in a map: an id may be any name, one an object already has too. */
type ChangeFacesOf = ReadonlyMap<string, FaceChange> | GenerationMissing;
type ChangeFaces = ReadonlyMap<string, ChangeFacesOf>;
/**
 * #374: for each dimension a generation changed, the faces that differ between its parent's
 * shape and the parent with that dimension alone changed (`GenerationViewSource.variant`).
 * Asked only while it is looked at; an answer for another generation or source is dropped.
 */
/** How long a generation is looked at before its changed dimensions are compared. */
export const changeFacesSettleMs = 150;
function useChangeFaces(
  source: GenerationViewSource,
  recordId: string,
  recordVersion: string,
  generation: DesignGeneration | undefined,
  wanted: boolean,
  /** The dimension looked at: compared first. */
  focus: string | undefined,
) {
  const [held, setHeld] = useState<{ key: string; source: object; faces: ChangeFaces }>();
  const latestFocus = useRef(focus);
  latestFocus.current = focus;
  const parent = generation?.parent ?? undefined;
  const generationId = generation?.id;
  // An id may hold any character: the ids are kept as they are, and only the key that tells one
  // request from another is a text of them.
  const parameters = JSON.stringify(generation?.changes.map((c) => c.parameterId) ?? []);
  const key = JSON.stringify([recordId, recordVersion, generationId, parameters]);
  const able = wanted && !!source.variant && !!generationId && !!parent && parameters !== '[]';
  useEffect(() => {
    if (!able || !generationId || !parent || !source.variant) return;
    let live = true;
    const keep = (
      parameterId: string,
      faces: ReadonlyMap<string, FaceChange> | GenerationMissing,
    ) => {
      if (!live) return;
      setHeld((now) => ({
        key,
        source,
        faces: new Map([
          ...(now?.key === key && now.source === source ? now.faces : []),
          [parameterId, faces],
        ]),
      }));
    };
    const failed: GenerationMissing = { missing: 'failed' };
    // Each comparison may start a kernel in the Host. They wait in the line of the source, with
    // everything else asked of it, and only once the generation has been looked at for a moment:
    // one passed over on the way to another asks for nothing, and one left while its requests
    // wait has them dropped when their turn comes.
    const line = requestLineOf(source);
    const settle = setTimeout(() => {
      // The parent's shape is a request of the line like each dimension's: with it, and with
      // whatever else is asked of the source, no more than the line allows are out at a time.
      askChangeComparisons<CadMesh | GenerationMissing, ChangeFacesOf>(line, {
        parameterIds: JSON.parse(parameters) as string[],
        before: () => source.shape({ recordId, generationId: parent }),
        // Asked of the source itself: its `variant` may be a method that reads `this`.
        variant: (parameterId) => source.variant!({ recordId, generationId, parameterId }),
        compare: (was, is) => (isMissing(was) ? was : isMissing(is) ? is : changedFaces(was, is)),
        // Decided when a turn comes: the dimension looked at then goes first.
        first: () => latestFocus.current,
        wanted: () => live,
        failed: () => failed,
        done: keep,
      });
    }, changeFacesSettleMs);
    return () => {
      live = false;
      clearTimeout(settle);
    };
  }, [able, source, recordId, key, generationId, parent, parameters]);
  return able && held?.key === key && held.source === source ? held.faces : undefined;
}

export function DesignCompare3D({
  comparable,
  record,
  resolved,
  recordId,
  recordVersion,
  source,
  a,
  b,
  layout,
  changeFaces,
}: {
  /**
   * #374: the changed dimension of `b` whose faces are marked, and where a picked face's
   * dimensions go. Without it nothing is marked and no face is picked.
   */
  changeFaces?: {
    focus: string | undefined;
    picked(parameterIds: string[], first: string | undefined): void;
    clear(): void;
  };
  comparable: boolean;
  record: DesignRecord;
  resolved: ResolvedDesignInputs;
  /** The record's Artifact and its version: what the Host's material is addressed by. */
  recordId: string;
  recordVersion: string;
  source: GenerationViewSource;
  /** The compared generations. */
  a: string;
  b: string;
  /** How the panes are laid out: when it changes, the shared camera is fitted again. */
  layout?: string;
}) {
  const sides = useMemo(
    () =>
      [a, b].map((generationId) => {
        const current = evaluationHistory(record, resolved, generationId).current;
        return {
          generationId,
          current,
          request: { source, recordId, recordVersion, generationId, evaluationId: current?.id },
        };
      }),
    [record, resolved, source, recordId, recordVersion, a, b],
  );
  const panes = [usePane(sides[0].request), usePane(sides[1].request)];
  const fields = panes.map((p) => (p?.fields && !isMissing(p.fields) ? p.fields : undefined));
  // Results solved under different loads are not laid over one legend: shapes only.
  const mixed = !comparable;
  const modes = compareModes(mixed ? [] : sharedScalars(fields));
  const [modeId, setModeId] = useState<string>();
  // Results are shown once both sides have them; the shape stays one choice away.
  const mode = modes.find((m) => m.id === modeId) ?? modes[1] ?? modes[0];
  const scalar = mode.scalar;
  const auto = sharedDeformationScale(fields);
  const [ownScale, setOwnScale] = useState<number>();
  const scale = mode.deforms ? (ownScale ?? auto) : 0;
  const range = scalar ? sharedRange(fields, scalar.id) : undefined;
  const participants = useMemo(() => fields, [fields[0], fields[1]]);
  const settings = useResultView(participants, !!scalar && !!range);
  // #374: while a changed dimension is chosen the shapes themselves are shown, with its faces.
  const changed = useMemo(() => record.generations.find((g) => g.id === b), [record, b]);
  const focus = changeFaces?.focus;
  const focusing = focus !== undefined && !!changed?.changes.some((c) => c.parameterId === focus);
  const moved = useChangeFaces(
    source,
    recordId,
    recordVersion,
    changed,
    !!changeFaces && (focusing || mode.id === 'shape'),
    focus,
  );
  const [pickedNone, setPickedNone] = useState(false);
  // What a pick said holds until another generation or dimension is chosen. The pick itself may
  // change the chosen dimension (to none, on a face nothing moved): that change is its own.
  const ownFocus = useRef(false);
  useEffect(() => {
    if (ownFocus.current) ownFocus.current = false;
    else setPickedNone(false);
  }, [b, focus]);
  // A face is read back to its dimensions only once every changed dimension was compared: one
  // still on its way would read as one that did not move the face.
  const compared = !!moved && !!changed?.changes.every((c) => moved.has(c.parameterId));
  const shown = useMemo(
    () =>
      panes.map((p, i) => {
        const f = fields[i];
        // The shape itself in shape mode, and for a side that has no result to colour.
        if (f && scalar && range && !focusing) {
          const display = resultDisplay(f, scalar.id, scale, range, settings.section);
          return { mesh: display.mesh, colors: display.colors };
        }
        return p?.shape && !isMissing(p.shape) ? { mesh: p.shape, colors: undefined } : undefined;
      }),
    [panes[0], panes[1], scalar?.id, scale, range?.[0], range?.[1], settings.section, focusing],
  );
  const focused = focusing && focus !== undefined ? moved?.get(focus) : undefined;
  const focusFaces = focused && !isMissing(focused) ? focused : undefined;
  // The parent's faces carry the same names; another generation beside it is left unmarked.
  const beside = changed?.parent === a;
  const marksOf = (i: number) => {
    const mesh = panes[i]?.shape;
    if (!focusFaces || !mesh || isMissing(mesh) || shown[i]?.colors || (i === 0 && !beside))
      return noMarks;
    return changeMarks(mesh, focusFaces);
  };
  const marks = useMemo(
    () => [marksOf(0), marksOf(1)],
    [focusFaces, panes[0], panes[1], shown, beside],
  );
  const names = useMemo(
    () => new Map(record.variables.map((v) => [v.parameterId, v.name])),
    [record],
  );
  const focusName = focus !== undefined ? (names.get(focus) ?? focus) : '';
  const count = (kind: FaceChange) =>
    focusFaces ? [...focusFaces.values()].filter((k) => k === kind).length : 0;
  const changedIds = useMemo(() => (changed?.changes ?? []).map((c) => c.parameterId), [changed]);
  const facesOf = (parameterId: string) => {
    const faces = moved?.get(parameterId);
    return faces && !isMissing(faces) ? faces : undefined;
  };
  // The dimensions whose comparison failed. This is read from the comparisons themselves, not
  // kept with a picked face: it stays whatever is picked or chosen next, so that what is marked
  // is never taken for the whole of what the generation's changes moved.
  const unknown = compared ? changedIds.filter((id) => !facesOf(id)) : [];
  /** A face picked on a shape: the changed dimensions that moved it. */
  const pick = (i: number, face: number) => {
    const mesh = panes[i]?.shape;
    if (!changeFaces || !moved || !compared || !mesh || isMissing(mesh)) return;
    const key = faceKeyAt(mesh, face);
    const found = pickedDimensions(changedIds, facesOf, key);
    ownFocus.current = found.first !== focus;
    setPickedNone(found.none);
    changeFaces.picked(found.ids, found.first);
  };

  // One camera for both panes. It is fitted once, to both shapes; other generations keep it.
  const [shared, setShared] = useState<SharedView>();
  const hosts = [useRef<HTMLDivElement>(null), useRef<HTMLDivElement>(null)];
  const settled = panes.every((p) => p?.shape !== undefined);
  // Panes of another size hold the shapes at another scale: the camera is fitted to them again.
  const fitted = useRef(layout);
  useEffect(() => {
    if (fitted.current === layout) return;
    fitted.current = layout;
    setShared(undefined);
  }, [layout]);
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
          const display = paneDisplay(mode, pane?.shape, pane?.fields, !!shown[i]?.colors);
          const notes = [
            display.missingShape ? sentence(display.missingShape) : undefined,
            // Said in every mode: an evaluated generation with only its shape needs the reason.
            display.missingFields && display.missingFields !== 'not-evaluated'
              ? `この世代には応力・変形の結果がありません。${sentence(display.missingFields)}`
              : undefined,
          ].filter((x) => x !== undefined);
          return (
            <figure
              key={i}
              ref={hosts[i]}
              className="design-compare-pane"
              data-marked={marks[i].length || undefined}
              data-side={i ? 'b' : 'a'}
              data-generation={side.generationId}
              data-evaluation={side.current?.id}
              data-shown={display.kind}
              data-missing-fields={display.missingFields}
            >
              <figcaption>
                <strong>{side.generationId}</strong>
                <span data-verdict={side.current?.verdict ?? 'none'}>
                  {mark.mark} {mark.label}
                </span>
                {side.current && <span>{provenanceLabels[side.current.provenance]}</span>}
              </figcaption>
              <SimulationViewport
                label={`${side.generationId} の3D`}
                mesh={shown[i]?.mesh}
                opacity={settings.opacity / 100}
                colors={shown[i]?.colors}
                marks={marks[i]}
                picking={!!changeFaces && compared && !!shown[i] && !shown[i]?.colors}
                onPickFace={(face) => pick(i, face)}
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
      {changeFaces && focusing && (
        <p
          className="simulation-note design-change-faces"
          role="status"
          data-change-focus={focus}
          data-state={focused ? (isMissing(focused) ? 'missing' : 'shown') : 'loading'}
          data-reshaped={focusFaces ? count('reshaped') : undefined}
          data-trimmed={focusFaces ? count('trimmed') : undefined}
        >
          {!focused
            ? changeFaceWords.loading(focusName)
            : isMissing(focused)
              ? changeFaceWords.missing(focusName, sentence(focused.missing))
              : focusFaces?.size
                ? changeFaceWords.shown(focusName, count('reshaped'), count('trimmed'))
                : changeFaceWords.none(focusName)}{' '}
          {focusFaces?.size && !beside ? `${changeFaceWords.notParent} ` : ''}
          {focusFaces ? `${changeFaceWords.how} ` : ''}
          <button type="button" onClick={() => changeFaces.clear()}>
            {changeFaceWords.clear}
          </button>
        </p>
      )}
      {changeFaces && !focusing && mode.id === 'shape' && !!changed?.changes.length && (
        <p
          className="simulation-note design-change-faces"
          role="status"
          data-picked-none={pickedNone}
          data-compared={compared}
        >
          {!compared
            ? changeFaceWords.pickWait
            : pickedNone
              ? changeFaceWords.pickedNone
              : changeFaceWords.pickHint}
        </p>
      )}
      {changeFaces && unknown.length > 0 && (
        <p
          className="simulation-note design-change-faces"
          role="alert"
          data-change-unknown={unknown.join(' ')}
        >
          {changeFaceWords.unknown(unknown.map((id) => names.get(id) ?? id).join('、'))}
        </p>
      )}
      <div className="design-compare-modes" role="radiogroup" aria-label="表示">
        {modes.map((m) => (
          <label key={m.id}>
            <input
              type="radio"
              name="design-compare-mode"
              checked={m.id === mode.id}
              onChange={() => setModeId(m.id)}
            />
            {m.label}
          </label>
        ))}
      </div>
      {scalar && range && !focusing && (
        <details>
          <summary>断面・透過</summary>
          <ResultViewControls view={settings} surfaceOnly={fields.some((f) => !f?.tets.length)} />
        </details>
      )}
      {mixed && (
        <p className="simulation-note" role="note">
          2世代の荷重条件が異なるため、形状だけを比べます。
        </p>
      )}
      {/* While a dimension's faces are marked the shapes are shown, not the results: no scale. */}
      {scalar && range && !focusing ? (
        <div className="simulation-legend-bar design-compare-legend" data-scalar={scalar.id}>
          <div className="simulation-range">
            <strong>
              {scalar.label} ({scalar.unit})
            </strong>
            {mode.deforms ? (
              <label>
                変形 ×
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
                <button type="button" onClick={() => setOwnScale(1)}>
                  実寸
                </button>
              </label>
            ) : (
              <span data-deformation="0">変形 ×0（形は動かしません）</span>
            )}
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
        mode.id !== 'shape' &&
        !focusing && <p className="simulation-note">色で比べられる結果が両方にありません。</p>
      )}
    </section>
  );
}
