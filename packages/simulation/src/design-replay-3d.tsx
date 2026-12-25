/**
 * One branch of a design record replayed in one 3D view (#375): the frames are the recorded
 * generations themselves, each the shape that was made and, where the Host holds it, the field
 * that was solved. Nothing between two generations is made up: no shape is blended and no value
 * interpolated. One camera, one colour range and one deformation scale for the whole branch, so
 * what changes from frame to frame is the design. View state only; it writes nothing.
 *
 * It has no clock and no transport of its own: the frame is the replay's index (`DesignReplay`,
 * on the shared `usePlaybackClock`), and the camera is the comparison's `SharedView`.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { CadMesh } from '@editor-platform/cad-kernel-occt';
import {
  designHistoryLimit,
  displayMeasure,
  evaluationHistory,
  generationState,
  type DesignGeneration,
  type DesignRecord,
  type MeasureName,
  type ResolvedDesignInputs,
} from '@editor-platform/simulation-core';
import { stateLabel, verdictMark } from './design-chart';
import {
  compareModes,
  fitSharedView,
  meshBounds,
  paneDisplay,
  sharedDeformationScale,
  sharedRange,
  sharedScalars,
  type GenerationMissing,
  type GenerationViewSource,
  type SharedView,
} from './design-view';
import {
  generationSourceLabel,
  measureLabels,
  provenanceLabels,
  replay3dWords as words,
} from './design-words';
import { resultDisplay, resultGradient, type ResultSource } from './results';
import { SimulationViewport } from './viewport';

const noMarks: never[] = [];
const shownMeasures: MeasureName[] = ['mass', 'max-displacement', 'yield-safety-factor'];
const isMissing = (x: unknown): x is GenerationMissing =>
  !!x && typeof x === 'object' && 'missing' in x;
const fmt = (v: number) => (Number.isFinite(v) ? Number(v.toPrecision(3)).toString() : '—');

/** As many shapes are asked of the Host at once as the comparison's two panes ask. */
const shapesAtOnce = 2;

/**
 * The frames that share one camera, one colour range and one deformation scale: the whole branch
 * while it is within the limit, otherwise a fixed block of `limit` neighbouring generations. The
 * block does not move with every step: it changes only where the replay leaves it, and the last
 * block ends at the leaf.
 */
export function replayBlock(total: number, at: number, limit = designHistoryLimit) {
  if (total <= limit) return { from: 0, count: total, limited: false };
  const from = Math.min(Math.floor(Math.max(at, 0) / limit) * limit, total - limit);
  return { from, count: limit, limited: true };
}

/** Does `each` for every item, at most `atOnce` at a time, in order, while `live()` holds. */
export function inTurn<T>(
  items: readonly T[],
  atOnce: number,
  each: (item: T) => Promise<void>,
  live: () => boolean,
): Promise<void> {
  const queue = [...items];
  const work = async () => {
    for (let next = queue.shift(); next !== undefined && live(); next = queue.shift())
      await each(next);
  };
  return Promise.all(Array.from({ length: Math.max(1, atOnce) }, work)).then(() => {});
}

interface Frame {
  shape?: CadMesh | GenerationMissing;
  fields?: ResultSource | GenerationMissing;
}
/** What is asked of the Host for one branch: answers to another asking are dropped. */
interface Asked {
  source: GenerationViewSource;
  key: string;
}
/**
 * The material of every frame, asked once per branch and record version. An answer that comes
 * after the branch, the record or the source changed is dropped, however late.
 */
function useFrames(
  source: GenerationViewSource,
  recordId: string,
  recordVersion: string,
  wanted: readonly { generationId: string; evaluationId: string | undefined }[],
  /** The frame looked at: asked first, then its neighbours. */
  first: number,
) {
  const key = [
    recordId,
    recordVersion,
    ...wanted.map((w) => `${w.generationId}:${w.evaluationId ?? ''}`),
  ].join('|');
  const [held, setHeld] = useState<{ asked: Asked; frames: Record<string, Frame> }>();
  const latest = useRef({ wanted, first });
  latest.current = { wanted, first };
  useEffect(() => {
    const asked: Asked = { source, key };
    let live = true;
    const keep = (generationId: string, part: Frame) => {
      if (!live) return;
      setHeld((now) => {
        const frames = now?.asked.source === source && now.asked.key === key ? now.frames : {};
        return {
          asked,
          frames: { ...frames, [generationId]: { ...frames[generationId], ...part } },
        };
      });
    };
    const failed = (): GenerationMissing => ({ missing: 'failed' });
    // A shape may start a kernel of its own in the Host: only a few are asked at a time, the
    // frame looked at first and then the ones nearest to it.
    const { wanted, first } = latest.current;
    const queue = wanted
      .map((w, n) => ({ w, far: Math.abs(n - first) }))
      .sort((a, b) => a.far - b.far)
      .map((x) => x.w);
    void inTurn(
      queue,
      shapesAtOnce,
      async ({ generationId, evaluationId }) => {
        await source.shape({ recordId, generationId }).then(
          (shape) => keep(generationId, { shape }),
          () => keep(generationId, { shape: failed() }),
        );
        if (evaluationId === undefined)
          keep(generationId, { fields: { missing: 'not-evaluated' } });
        else
          await source.fields({ recordId, generationId, evaluationId }).then(
            (fields) => keep(generationId, { fields }),
            () => keep(generationId, { fields: failed() }),
          );
      },
      () => live,
    );
    return () => {
      live = false;
    };
  }, [source, recordId, key]);
  return held?.asked.source === source && held.asked.key === key ? held.frames : undefined;
}

export function DesignReplay3D({
  record,
  resolved,
  recordId,
  recordVersion,
  source,
  path,
  index,
  layout,
  missingText,
}: {
  record: DesignRecord;
  resolved: ResolvedDesignInputs;
  recordId: string;
  recordVersion: string;
  source: GenerationViewSource;
  /** The replayed generations, root first: the frames. The whole branch, however long. */
  path: readonly DesignGeneration[];
  /** The frame shown: the replay's index. */
  index: number;
  /** How the view is laid out: when it changes, the camera is fitted again. */
  layout?: string;
  /** The comparison's sentence for a missing shape or field. */
  missingText(code: string): string;
}) {
  const total = path.length;
  const place = Math.min(Math.max(index, 0), total - 1);
  // The frames held together: a fixed block of the branch, the same through every step in it.
  const block = replayBlock(total, place);
  const steps = useMemo(
    () =>
      path.slice(block.from, block.from + block.count).map((g) => {
        const view = generationState(evaluationHistory(record, resolved, g.id));
        return { g, view, generationId: g.id, evaluationId: view.current?.id };
      }),
    [record, resolved, path, block.from, block.count],
  );
  const at = place - block.from;
  const frames = useFrames(source, recordId, recordVersion, steps, at);
  const step = steps[at];
  const { all, fields, solved } = useMemo(() => {
    const all = steps.map((s) => frames?.[s.generationId]);
    const fields = all.map((f) => (f?.fields && !isMissing(f.fields) ? f.fields : undefined));
    return { all, fields, solved: fields.filter((f) => !!f) };
  }, [frames, steps]);
  const shapesSettled = all.filter((f) => f?.shape !== undefined).length;
  const settled = steps.length > 0 && shapesSettled === steps.length;
  // One legend for the branch: the scalars every solved frame has.
  const modes = compareModes(sharedScalars(solved));
  const [modeId, setModeId] = useState<string>();
  const mode = modes.find((m) => m.id === modeId) ?? modes[1] ?? modes[0];
  const scalar = mode.scalar;
  const range = scalar ? sharedRange(solved, scalar.id) : undefined;
  const scale = mode.deforms ? sharedDeformationScale(solved) : 0;
  const frame = all[at];
  const shown = useMemo(() => {
    const f = fields[at];
    if (f && scalar && range) {
      const display = resultDisplay(f, scalar.id, scale, range);
      return { mesh: display.mesh, colors: display.colors };
    }
    return frame?.shape && !isMissing(frame.shape)
      ? { mesh: frame.shape, colors: undefined }
      : undefined;
  }, [frame, fields[at], scalar?.id, scale, range?.[0], range?.[1]]);

  // One camera for every frame, fitted once to all the shapes of the branch; the user's own
  // view is kept from then on, through play, stop and single steps.
  const [shared, setShared] = useState<SharedView>();
  const host = useRef<HTMLElement>(null);
  const fitted = useRef(layout);
  useEffect(() => {
    if (fitted.current === layout) return;
    fitted.current = layout;
    setShared(undefined);
  }, [layout]);
  useEffect(() => {
    if (shared || !settled) return;
    const el = host.current?.querySelector('.cad-canvas-host');
    const fit = fitSharedView(
      all.map((f) => (f?.shape && !isMissing(f.shape) ? meshBounds(f.shape) : undefined)),
      [{ widthPx: el?.clientWidth ?? 0, heightPx: el?.clientHeight ?? 0 }],
    );
    if (fit) setShared(fit);
  });

  if (!step) return null;
  const mark = verdictMark(step.view.current?.verdict ?? null);
  const display = paneDisplay(mode, frame?.shape, frame?.fields, !!shown?.colors);
  const notes = [
    display.missingShape ? missingText(display.missingShape) : undefined,
    display.missingFields && display.missingFields !== 'not-evaluated'
      ? `${words.noFields}${missingText(display.missingFields)}`
      : undefined,
  ].filter((x) => x !== undefined);
  return (
    <section
      className="design-compare-3d design-replay-3d"
      aria-label={words.region}
      data-index={place}
      data-frames={total}
      data-block-from={block.from}
      data-block-frames={steps.length}
      data-ready={settled}
    >
      {source.synthetic && (
        <p className="simulation-note" role="note">
          {words.synthetic}
        </p>
      )}
      <figure
        ref={host}
        className="design-compare-pane design-replay-frame"
        data-generation={step.generationId}
        data-evaluation={step.evaluationId}
        data-shown={display.kind}
        data-missing-fields={display.missingFields}
      >
        <figcaption aria-live="polite">
          <span data-frame>{words.frame(place + 1, total)}</span>
          <strong>{step.generationId}</strong>
          <span>{generationSourceLabel(step.g)}</span>
          <span data-verdict={step.view.current?.verdict ?? 'none'}>
            {mark.mark} {mark.label}
          </span>
          <span>{stateLabel(step.view)}</span>
          {step.view.current && (
            <span data-provenance={step.view.current.provenance}>
              {provenanceLabels[step.view.current.provenance]}
            </span>
          )}
        </figcaption>
        <dl className="design-replay-measures">
          {shownMeasures.map((metric) => {
            const value = step.view.current?.measures[metric].value;
            const text = displayMeasure(metric, value);
            return (
              <div key={metric} data-measure={metric} data-value={value ?? undefined}>
                <dt>{measureLabels[metric]}</dt>
                <dd>
                  {text.text}
                  {text.shown !== undefined && text.unit ? ` ${text.unit}` : ''}
                </dd>
              </div>
            );
          })}
        </dl>
        <SimulationViewport
          label={words.viewport(step.generationId)}
          mesh={shown?.mesh}
          colors={shown?.colors}
          marks={noMarks}
          picking={false}
          onPickFace={() => {}}
          shared={shared}
          onShared={setShared}
          note={
            frame?.shape !== undefined
              ? (notes[0] ?? words.noShape)
              : words.loading(shapesSettled, steps.length)
          }
        />
        {notes.map((n) => (
          <p key={n} className="simulation-note" role="status">
            {n}
          </p>
        ))}
      </figure>
      <div className="design-compare-modes" role="radiogroup" aria-label={words.display}>
        {modes.map((m) => (
          <label key={m.id}>
            <input
              type="radio"
              name="design-replay-mode"
              checked={m.id === mode.id}
              onChange={() => setModeId(m.id)}
            />
            {m.label}
          </label>
        ))}
      </div>
      {scalar && range && (
        <div className="simulation-legend-bar design-compare-legend" data-scalar={scalar.id}>
          <div className="simulation-range">
            <strong>
              {scalar.label} ({scalar.unit})
            </strong>
            <span data-deformation={scale}>
              {mode.deforms ? words.deformed(fmt(scale)) : words.undeformed}
            </span>
          </div>
          <span className="simulation-gradient" style={{ background: resultGradient }} />
          <div className="simulation-range">
            <span data-range-lo={range[0]}>
              {fmt(range[0])} {scalar.unit}
            </span>
            <span>
              {block.limited
                ? words.sameRangeIn(steps[0].generationId, steps.at(-1)!.generationId)
                : words.sameRange}
            </span>
            <span data-range-hi={range[1]}>
              {fmt(range[1])} {scalar.unit}
            </span>
          </div>
        </div>
      )}
      {block.limited && (
        <p className="simulation-note" role="note" data-replay-block>
          {words.block(total, steps.length, steps[0].generationId, steps.at(-1)!.generationId)}
        </p>
      )}
      <p className="simulation-note" role="note">
        {words.note}
      </p>
    </section>
  );
}
