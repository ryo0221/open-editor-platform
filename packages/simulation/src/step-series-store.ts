/**
 * The finished stages of the three STEP series, kept in the browser one by one (#385, #386).
 *
 * Only answers of the solver are kept, never a verdict: convergence, holds and factors are judged
 * again from today's document and strength each time. A stage is used only while everything it was
 * solved from is unchanged; what changed is said by name. The skins of the finest stage are kept
 * beside their row, preview and detail pages apart, and read only when they are looked at (#387).
 */
import { canonicalJson } from '@editor-platform/artifact-core';
import type { SimulationDocument } from '@editor-platform/simulation-core';
import type { stepControlInput } from './independent';
import { resultStore, type ResultStore } from './result-archive';
import type { ResultSource } from './results';
import { stepSurface } from './step-surface';
import {
  finiteAnswer,
  seriesShapes,
  stageRequest,
  stepSeriesGrid,
  trialsOf,
  type MadeStep,
  type SeriesShape,
  type SeriesStages,
  type SkinName,
  type StepAnswer,
} from './step-series';
import { hostSurfacePage, type SurfacePageReader } from './surface-page';

/** One analysis is one group: an older analysis makes way as a whole. */
export const stepSeriesStoreOptions = {
  prefix: '/__step-series/',
  cap: 96 * 1024 * 1024,
  group: (key: string) => key.split('/')[0]!,
};
export const seriesStageCount = seriesShapes.length * stepSeriesGrid.length;

/** What a stage was solved from, part by part, so that a change can be named. */
const parts = {
  shape: '形状',
  material: '材料',
  conditions: '境界条件',
  mesh: 'メッシュ',
  solver: '解析器の版',
} as const;
type Part = keyof typeof parts;
export type StageContext = Record<Part, string>;

export function stageContext(
  input: ReturnType<typeof stepControlInput>,
  stage: number,
  versions: unknown,
): StageContext {
  const { material, placement, actions, ...mesh } = stageRequest(input, stage);
  return {
    shape: input.builds.kernel,
    material: canonicalJson(material),
    conditions: canonicalJson({
      placement,
      actions,
      loads: input.loads,
      constraints: input.constraints,
    }),
    mesh: canonicalJson({ ...mesh, base: input.levels }),
    solver: canonicalJson(versions),
  };
}
/** The parts that differ. The STEP of a shape serves every stage, whatever its mesh. */
export function changedParts(
  kept: Partial<StageContext> | undefined,
  now: StageContext,
  step: boolean,
) {
  return (Object.keys(parts) as Part[]).filter(
    (k) => !(step && k === 'mesh') && kept?.[k] !== now[k],
  );
}

/** The versions the STEP service answers with; without all of them nothing is reused. */
export function solverVersions(answer: unknown, source: 'control' | 'pair' = 'control') {
  const v = answer as Record<'cad' | 'solver', Record<string, unknown>> & {
    programs?: unknown;
    model?: unknown;
  };
  const named = (names: string[], from?: Record<string, unknown>) =>
    names.every((n) => typeof from?.[n] === 'string' && from[n]);
  if (
    !named(['cadquery'], v?.cad) ||
    !named(['ngsolve', 'gmsh'], v?.solver) ||
    !named(['programs'], v) ||
    (source === 'control'
      ? !named(['model'], v)
      : !named(['cadquery-ocp'], v.cad) || v.model !== undefined)
  )
    throw Error('解析器の版を確認できません');
  return { cad: v.cad, solver: v.solver, programs: v.programs, model: v.model };
}

/**
 * A skin with the numbers it was answered with. Another tab may solve the same analysis with other
 * inputs, even on the same mesh, and write over a skin; it is never shown beside this row then.
 */
interface KeptSkin {
  of: string;
  skin: { preview?: Preview; owners?: number[] };
}
const skinOf = (row: StepAnswer) => canonicalJson(row);
function pairSkins(row: StepAnswer, skins: Parameters<SeriesStages['keepRow']>[3]) {
  return (Object.entries(skins) as [SkinName, KeptSkin['skin']][]).flatMap(([name, skin]) => {
    const own = name === 'own' ? row : trialsOf(row.trials, name)[0];
    return own ? [{ name, kept: { of: skinOf(own), skin } satisfies KeptSkin }] : [];
  });
}

export interface Kept<T> {
  version: 1;
  context: StageContext;
  value: T;
}
/** What is kept of one analysis, sorted into what may be used and why the rest may not. */
export interface KeptStages {
  steps: Map<SeriesShape, MadeStep>;
  rows: Map<string, StepAnswer>;
  /** Stages found, usable or not. */
  found: number;
  /** Names of what changed since the unusable ones were solved. */
  changed: string[];
  damaged: number;
}
const nothing = (): KeptStages => ({
  steps: new Map(),
  rows: new Map(),
  found: 0,
  changed: [],
  damaged: 0,
});

export function stepSeriesStore(
  doc: SimulationDocument,
  studyId: string,
  store: ResultStore = resultStore(stepSeriesStoreOptions),
) {
  const root = encodeURIComponent([doc.source.artifactId, doc.source.bodyId, studyId].join(':'));
  const at = (...key: (string | number)[]) => [root, ...key].join('/');
  // Skins that are not in the store, so that a run without one, or on a full device, still shows.
  const loose = new Map<string, KeptSkin>();

  return {
    /** The base study these series belong to, in the form its own archive uses. */
    base: {
      match: () => store.match(at('base')),
      put: (entry: unknown) => store.put(at('base'), entry),
    },
    async any() {
      return (await store.entries()).some((e) => e.key.startsWith(root + '/'));
    },
    async bytes() {
      return (await store.entries())
        .filter((e) => e.key.startsWith(root + '/'))
        .reduce((n, e) => n + e.bytes, 0);
    },
    async clear() {
      loose.clear();
      await store.remove(root);
    },
    /** Reads the rows and STEPs, small enough to hold; skins stay where they are. */
    async load(input: ReturnType<typeof stepControlInput>, versions: unknown) {
      const kept = nothing();
      const changed = new Set<Part>();
      const take = async <T>(key: string, now: StageContext, step: boolean) => {
        let entry: Kept<T> | undefined;
        try {
          entry = (await store.read(key)) as Kept<T> | undefined;
        } catch {
          kept.damaged++;
          return;
        }
        if (!entry) return;
        if (!step) kept.found++;
        const differs = changedParts(entry.context, now, step);
        differs.forEach((k) => changed.add(k));
        return entry.version === 1 && !differs.length ? entry.value : undefined;
      };
      for (const shape of seriesShapes) {
        const made = await take<MadeStep>(at(shape), stageContext(input, 0, versions), true);
        if (made) kept.steps.set(shape, made);
        for (const i of stepSeriesGrid.keys()) {
          const row = await take<StepAnswer>(at(shape, i), stageContext(input, i, versions), false);
          if (row && made && row.hash === made.hash && finiteAnswer(row))
            kept.rows.set(shape + i, row);
        }
      }
      kept.changed = [...changed].map((k) => parts[k]);
      return kept;
    },
    /** For a run that cannot be kept: nothing to reuse, and its skins stay in memory. */
    unkept: (): SeriesStages => ({
      step: () => undefined,
      row: () => undefined,
      keepStep: async () => {},
      async keepRow(shape, i, row, skins) {
        for (const { name, kept } of pairSkins(row, skins)) loose.set(at(shape, i, name), kept);
      },
    }),
    /** Hands kept stages to the solve and keeps new ones. A failed write is told, not thrown. */
    stages(
      input: ReturnType<typeof stepControlInput>,
      versions: unknown,
      kept: KeptStages,
      failed: (reason: string) => void,
      page: (id: string) => SurfacePageReader = hostSurfacePage,
    ): SeriesStages {
      const put = (key: string, context: StageContext, value: unknown) =>
        store.put(key, { version: 1, context, value } satisfies Kept<unknown>);
      const tell = (e: unknown) => failed(e instanceof Error ? e.message : '書き込み失敗');
      const keepSkin = async (key: string, entry: KeptSkin, signal: AbortSignal) => {
        const { preview, owners } = entry.skin;
        if (preview) {
          const read = page(preview.id);
          for (let n = 0; n * preview.stride < (owners?.length ?? 0); n++) {
            const part = await read(n, signal);
            signal.throwIfAborted();
            await store.put(pageKey(key, preview, n), part, { cancelled: () => signal.aborted });
          }
        }
        await store.put(key, entry);
      };
      return {
        step: (shape) => kept.steps.get(shape),
        row: (shape, i) => kept.rows.get(shape + i),
        async keepStep(shape, made) {
          try {
            // Stages of another STEP of this shape are no use any more.
            await store.remove(at(shape));
            await put(at(shape), stageContext(input, 0, versions), made);
          } catch (e) {
            tell(e);
          }
        },
        async keepRow(shape, i, row, skins, signal) {
          const key = at(shape, i);
          // In memory until written: whatever fails below, this run can still be shown.
          const paired = pairSkins(row, skins);
          for (const { name, kept } of paired) loose.set(at(shape, i, name), kept);
          try {
            // The row is written last: a stage is there only once all of it is.
            await store.remove(key);
            for (const { name, kept: entry } of paired) {
              try {
                await keepSkin(at(shape, i, name), entry, signal);
                loose.delete(at(shape, i, name));
              } catch (e) {
                await store.remove(at(shape, i, name));
                if (signal.aborted) throw e;
                tell(e);
              }
            }
            await put(key, stageContext(input, i, versions), row);
          } catch (e) {
            if (signal.aborted) {
              for (const { name } of paired) loose.delete(at(shape, i, name));
              await store.remove(key);
              signal.throwIfAborted();
            }
            tell(e);
          }
        },
      };
    },
    /** One skin of the finest stage, checked against the row it belongs to. */
    async skin(shape: SeriesShape, name: SkinName, row: StepAnswer | undefined) {
      const key = at(shape, stepSeriesGrid.length - 1, name);
      const unwritten = loose.get(key);
      const entry = unwritten ?? ((await store.read(key)) as KeptSkin | undefined);
      if (!row || !entry || entry.of !== skinOf(row)) return;
      const raw: unknown = entry.skin;
      const source = stepSurface(raw, row.mesh);
      if (!source?.sampling) return;
      const { sampleMap, mesh } = raw as { sampleMap?: string; mesh?: string };
      if (mesh !== undefined && mesh !== row.mesh) return;
      const { preview } = source.sampling;
      return {
        source: {
          ...source,
          sampling: {
            ...source.sampling,
            ...(typeof sampleMap === 'string' && /^[0-9a-f]{64}$/.test(sampleMap) && { sampleMap }),
          },
        } satisfies ResultSource,
        detail:
          preview &&
          ((async (page: number, signal: AbortSignal) =>
            (unwritten ? undefined : await store.read(pageKey(key, preview, page))) ??
            hostSurfacePage(preview.id)(page, signal)) satisfies SurfacePageReader | undefined),
      };
    },
  };
}
type Preview = { id: string; count: number; stride: number };
/** Detail pages are kept under the id of their own skin, so those of another are never read. */
const pageKey = (key: string, preview: Preview, page: number) => [key, preview.id, page].join('/');
export type StepSeriesStore = ReturnType<typeof stepSeriesStore>;
