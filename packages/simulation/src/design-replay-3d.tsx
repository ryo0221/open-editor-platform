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

/** Takes out of `waiting` the entry whose place `n` is nearest to `at` (the earlier on a tie). */
export function takeNearest<T extends { n: number }>(waiting: T[], at: number): T | undefined {
  let best = -1;
  for (let i = 0; i < waiting.length; i += 1)
    if (best < 0 || Math.abs(waiting[i].n - at) < Math.abs(waiting[best].n - at)) best = i;
  return best < 0 ? undefined : waiting.splice(best, 1)[0];
}

/**
 * One line for every request of a view: at most `atOnce` jobs run at a time, whoever added them,
 * in the order added (`first` puts a job ahead of the ones waiting). A job that is no longer
 * wanted when its turn comes is expected to return at once.
 */
export function turns(atOnce: number) {
  const waiting: (() => Promise<void>)[] = [];
  let running = 0;
  const next = () => {
    while (running < Math.max(1, atOnce) && waiting.length) {
      const job = waiting.shift()!;
      running += 1;
      void job()
        .catch(() => {})
        .then(() => {
          running -= 1;
          next();
        });
    }
  };
  return (job: () => Promise<void>, first = false) => {
    if (first) waiting.unshift(job);
    else waiting.push(job);
    next();
  };
}

interface Frame {
  shape?: CadMesh | GenerationMissing;
  fields?: ResultSource | GenerationMissing;
}
type Scalars = ReturnType<typeof sharedScalars>;
/**
 * What one generation adds to the view all frames share: the box of its shape for the camera,
 * and of its field the scalars, their ranges and its deformation scale. Small numbers only: the
 * meshes and the arrays are not held for it.
 */
export interface FrameSummary {
  bounds?: ReturnType<typeof meshBounds>;
  field?: { scalars: Scalars; ranges: Record<string, [number, number]>; scale: number };
  /** Both the shape and the field were answered (with material or with a reason). */
  done: boolean;
}
export function summariseField(fields: ResultSource): NonNullable<FrameSummary['field']> {
  const scalars = sharedScalars([fields]);
  const ranges: Record<string, [number, number]> = {};
  for (const s of scalars) {
    const range = sharedRange([fields], s.id);
    if (range) ranges[s.id] = range;
  }
  return { scalars, ranges, scale: sharedDeformationScale([fields]) };
}
/** One legend, one colour range per scalar and one deformation scale from the summaries. */
export function sharedOfSummaries(fields: readonly NonNullable<FrameSummary['field']>[]) {
  const [first, ...rest] = fields;
  const scalars: Scalars = !first
    ? []
    : first.scalars
        .filter((s) => rest.every((r) => r.scalars.some((x) => x.id === s.id && x.unit === s.unit)))
        .map((s) => ({
          ...s,
          canDeform: fields.every((r) => r.scalars.find((x) => x.id === s.id)?.canDeform),
        }));
  const range = (id: string): [number, number] | undefined => {
    const all = fields.flatMap((f) => (f.ranges[id] ? [f.ranges[id]] : []));
    return all.length
      ? [Math.min(...all.map((r) => r[0])), Math.max(...all.map((r) => r[1]))]
      : undefined;
  };
  const scales = fields.map((f) => f.scale).filter((x) => x > 0);
  return { scalars, range, scale: scales.length ? Math.min(...scales) : 0 };
}
/** The frames whose meshes and fields are held: the one shown and its two neighbours. */
export const heldAround = 1;

/** What is asked of the Host for one block: answers to another asking are dropped. */
interface Asked {
  source: GenerationViewSource;
  key: string;
}
interface Held {
  asked: Asked;
  summaries: Record<string, FrameSummary>;
  /** Material of the frames near the one shown, and of no other. */
  frames: Record<string, Frame>;
}
/**
 * The material of a block of frames. Every generation is asked once, a few at a time, and only
 * its summary is kept; the meshes and fields themselves are held for the frame shown and its
 * neighbours, and asked again of the Host (whose own store is bounded) when the replay comes
 * back to a frame. An answer that comes after the block, the record or the source changed is
 * dropped, however late.
 */
function useFrames(
  source: GenerationViewSource,
  recordId: string,
  recordVersion: string,
  wanted: readonly { generationId: string; evaluationId: string | undefined }[],
  /** The frame looked at: asked first, then its neighbours. */
  at: number,
) {
  const key = [
    recordId,
    recordVersion,
    ...wanted.map((w) => `${w.generationId}:${w.evaluationId ?? ''}`),
  ].join('|');
  const [held, setHeld] = useState<Held>();
  // Every request of this view, the first pass and the frames asked again, waits in one line.
  const line = useRef(turns(shapesAtOnce)).current;
  /** The frames asked again and not answered yet: none is asked twice. */
  const asking = useRef(new Set<string>()).current;
  const latest = useRef({ wanted, at, key });
  latest.current = { wanted, at, key };
  const near = (generationId: string) => {
    const { wanted, at } = latest.current;
    const n = wanted.findIndex((w) => w.generationId === generationId);
    return n >= 0 && Math.abs(n - at) <= heldAround;
  };
  useEffect(() => {
    const asked: Asked = { source, key };
    let live = true;
    const mine = (now: Held | undefined): Held =>
      now?.asked.source === source && now.asked.key === key
        ? now
        : { asked, summaries: {}, frames: {} };
    const failed = (): GenerationMissing => ({ missing: 'failed' });
    /** One generation: its summary always, its material while it is near the frame shown. */
    const ask = async ({ generationId, evaluationId }: (typeof wanted)[number]) => {
      const shape = await source.shape({ recordId, generationId }).catch(failed);
      const fields =
        evaluationId === undefined
          ? ({ missing: 'not-evaluated' } as GenerationMissing)
          : await source.fields({ recordId, generationId, evaluationId }).catch(failed);
      if (!live) return;
      const summary: FrameSummary = {
        bounds: isMissing(shape) ? undefined : meshBounds(shape),
        field: isMissing(fields) ? undefined : summariseField(fields),
        done: true,
      };
      setHeld((now) => {
        const mineNow = mine(now);
        return {
          asked,
          summaries: { ...mineNow.summaries, [generationId]: summary },
          frames: near(generationId)
            ? { ...mineNow.frames, [generationId]: { shape, fields } }
            : mineNow.frames,
        };
      });
    };
    // A shape may start a kernel of its own in the Host: only a few are asked at a time. Which
    // one is asked is decided when a turn comes, not when the pass begins: the frame looked at
    // then, and after it the ones nearest to it. Moving the replay while the pass runs brings
    // the frame moved to ahead of the rest.
    const waiting = latest.current.wanted.map((w, n) => ({ w, n }));
    for (let turn = waiting.length; turn > 0; turn -= 1)
      line(async () => {
        if (!live) return;
        const next = takeNearest(waiting, latest.current.at);
        if (next) await ask(next.w);
      });
    return () => {
      live = false;
    };
  }, [source, recordId, key, line]);
  // As the frame moves: what is no longer near is let go, and what is near again is asked again.
  useEffect(() => {
    setHeld((now) => {
      if (!now || now.asked.source !== source || now.asked.key !== key) return now;
      const kept = Object.fromEntries(Object.entries(now.frames).filter(([id]) => near(id)));
      return Object.keys(kept).length === Object.keys(now.frames).length
        ? now
        : { ...now, frames: kept };
    });
    const again = wanted.filter(
      (w, n) =>
        Math.abs(n - at) <= heldAround &&
        held?.asked.source === source &&
        held.asked.key === key &&
        held.summaries[w.generationId]?.done &&
        !held.frames[w.generationId] &&
        !asking.has(`${key}|${w.generationId}`),
    );
    // The same line as the first pass: together they never ask for more than two at a time.
    // What is looked at now goes ahead of the frames still waiting for their summary.
    const failed = (): GenerationMissing => ({ missing: 'failed' });
    for (const { generationId, evaluationId } of [...again].reverse()) {
      const mark = `${key}|${generationId}`;
      asking.add(mark);
      // Still wanted when its turn comes, and when it is answered: the same record and branch,
      // and a frame near the one shown (wherever the replay has gone in between).
      const wantedStill = () => latest.current.key === key && near(generationId);
      line(async () => {
        try {
          if (!wantedStill()) return;
          const shape = await source.shape({ recordId, generationId }).catch(failed);
          const fields =
            evaluationId === undefined
              ? ({ missing: 'not-evaluated' } as GenerationMissing)
              : await source.fields({ recordId, generationId, evaluationId }).catch(failed);
          if (!wantedStill()) return;
          setHeld((now) =>
            now && now.asked.source === source && now.asked.key === key && near(generationId)
              ? { ...now, frames: { ...now.frames, [generationId]: { shape, fields } } }
              : now,
          );
        } finally {
          asking.delete(mark);
        }
      }, true);
    }
  }, [source, recordId, key, at, line]);
  return held?.asked.source === source && held.asked.key === key ? held : undefined;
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
  const held = useFrames(source, recordId, recordVersion, steps, at);
  const step = steps[at];
  const summaries = steps.map((s) => held?.summaries[s.generationId]);
  const answered = summaries.filter((x) => x?.done).length;
  // Every shape and every field of the block is answered: only then is there one colour range
  // and one deformation scale, so no frame changes its colours while others are still coming.
  const settled = steps.length > 0 && answered === steps.length;
  const sharedOf = useMemo(
    () =>
      settled
        ? sharedOfSummaries(summaries.flatMap((x) => (x?.field ? [x.field] : [])))
        : sharedOfSummaries([]),
    // The summaries are complete and fixed once the block is settled.
    [settled, held?.asked],
  );
  // One legend for the block: the scalars every solved frame has.
  const modes = compareModes(sharedOf.scalars);
  const [modeId, setModeId] = useState<string>();
  const mode = modes.find((m) => m.id === modeId) ?? modes[1] ?? modes[0];
  const scalar = mode.scalar;
  const range = scalar ? sharedOf.range(scalar.id) : undefined;
  const scale = mode.deforms ? sharedOf.scale : 0;
  const frame = step ? held?.frames[step.generationId] : undefined;
  const field = frame?.fields && !isMissing(frame.fields) ? frame.fields : undefined;
  const shown = useMemo(() => {
    if (field && scalar && range) {
      const display = resultDisplay(field, scalar.id, scale, range);
      return { mesh: display.mesh, colors: display.colors };
    }
    return frame?.shape && !isMissing(frame.shape)
      ? { mesh: frame.shape, colors: undefined }
      : undefined;
  }, [frame, field, scalar?.id, scale, range?.[0], range?.[1]]);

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
      summaries.map((x) => x?.bounds),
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
              : words.loading(answered, steps.length)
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
