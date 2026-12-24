import type { CadDocument } from '@editor-platform/cad-core';
import {
  convergenceLevelSettings,
  studyStatus,
  type SimulationDocument,
  type SimulationTarget,
} from '@editor-platform/simulation-core';
import {
  independentInputs,
  type RunLevel,
  type RunProgress,
  type StudyRun,
} from '@editor-platform/simulation';
import { encodeBytes } from '../cad/resources';

export function stepSource(cad: CadDocument, bodyId: string, assets: Map<string, Uint8Array>) {
  const body = cad.bodies.find((b) => b.id === bodyId);
  const placed = cad.features.find((f) => f.id === body?.resultFeatureId);
  if (
    placed?.type !== 'transform' ||
    placed.args.translation.some((t) => !('literalMm' in t) || t.literalMm !== 0) ||
    placed.args.rotation.some((a, i) => a !== (i === 3 ? 1 : 0))
  )
    return;
  const src = cad.features.find((f) => f.id === placed.inputFeatureIds[0]);
  if (src?.type !== 'imported' || src.args.scaleToMm !== 1) return;
  const hash = cad.assets.find((a) => a.id === src.args.sourceAssetId)?.sha256;
  const brep = cad.assets.find((a) => a.id === src.args.brepAssetId)?.sha256;
  const bytes = hash && assets.get(hash);
  if (hash && brep && bytes) return { hash, brep, bytes, feature: placed.id };
}
type Source = NonNullable<ReturnType<typeof stepSource>>;
export function stepActions(doc: SimulationDocument, id: string, source: Source) {
  const study = doc.studies.find((s) => s.id === id);
  const p = doc.preparation;
  if (
    study?.kind !== 'linear-static' ||
    study.idealisation === 'shell' ||
    study.test ||
    study.fatigue ||
    doc.mesh.local.length ||
    doc.mesh.refinePeak ||
    doc.masses?.length ||
    doc.sheets?.length ||
    doc.bodies?.length ||
    doc.overrides?.length ||
    p.removeFaces.length ||
    p.removeFilletsBelow ||
    p.removeHolesBelow
  )
    throw Error('単一立体・全体寸法・形状処理なしの静解析を選択してください');
  const face = (t: SimulationTarget) => {
    const [name] = t.ref.name;
    if (
      t.kind !== 'face' ||
      (t.body && t.body !== doc.source.bodyId) ||
      t.ref.featureId !== source.feature ||
      t.ref.name.length !== 1 ||
      name?.[0] !== 'brep' ||
      name[1] !== source.brep ||
      !name[2] ||
      t.ref.select
    )
      throw Error('STEPの面を再選択してください');
    return name[2].split(',').map(Number);
  };
  return [
    ...study.constraintIds.map((k) => doc.constraints.find((c) => c.id === k)),
    ...study.loadIds.map((k) => doc.loads.find((l) => l.id === k)),
  ].map((a) => {
    if (
      !a ||
      !(a.kind === 'force' || a.kind === 'pressure' || a.kind === 'gravity' || a.kind === 'fixed')
    )
      throw Error('面固定・面力・圧力・重力以外はブラウザ解析を使用してください');
    return {
      id: a.id,
      kind: a.kind,
      faces: a.kind === 'gravity' ? [] : a.targets.map(face),
      value:
        a.kind === 'force'
          ? a.force
          : a.kind === 'pressure'
            ? a.pressure
            : a.kind === 'gravity'
              ? a.acceleration
              : null,
    };
  });
}

export async function solveStep(
  source: Source,
  doc: SimulationDocument,
  id: string,
  progress: (p: RunProgress) => void,
  signal: AbortSignal,
  compare = false,
): Promise<StudyRun> {
  const input = independentInputs(doc, id);
  const study = input.studies.find((s) => s.id === id);
  if (study?.kind !== 'linear-static') throw Error('静解析を選択してください');
  const actions = stepActions(input, id, source);
  const sizes = convergenceLevelSettings(doc.mesh, study.convergence.levels);
  const limits = compare ? [0, 0.1, 0.3, 0.05] : [0];
  const series = limits.map((): RunLevel[] => []);
  const failures = new Map<number, string>();
  const bytes = encodeBytes(source.bytes);
  let solver = '',
    mesher = '';
  for (const [level, settings] of sizes.entries()) {
    progress({ level, levels: sizes.length, step: 'solve' });
    const response = await fetch('/__step-study', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal,
      body: JSON.stringify({
        bytes,
        compare,
        hash: source.hash,
        actions,
        material: doc.materials.find((m) => m.id === doc.materialId),
        size: settings.size,
        minSize: settings.minSize,
        tolerance: study.solver.tolerance,
        iterations: study.solver.maxIterations,
      }),
    });
    if (!response.headers.get('content-type')?.includes('application/json'))
      throw Error('STEP解析サービスが未設定です');
    const base = await response.json();
    if (!response.ok) throw Error(base.error ?? '解析失敗');
    for (const [index, limit] of limits.entries()) {
      const r = index === 0 ? base : base.trials?.[index - 1];
      if (!r || r.limit !== limit) throw Error('境界条件の不一致');
      if (index && r.error) {
        failures.set(limit, String(r.error));
        continue;
      }
      const levels = series[index]!;
      if (
        !base.mesh ||
        r.original !== base.mesh ||
        r.baseVolume !== base.volume ||
        !Number.isFinite(r.deviation) ||
        r.deviation > limit ||
        (limit ? r.deviation <= 0 : r.deviation !== 0) ||
        (index && JSON.stringify(r.mapping) !== JSON.stringify(base.mapping))
      )
        throw Error('基準メッシュまたは端面の不一致');
      const q = r.quality;
      if (
        r.hash !== source.hash ||
        !r.solver ||
        !r.mesher ||
        ((level || index) && (solver !== r.solver || mesher !== r.mesher)) ||
        ![
          r.vm,
          r.disp,
          r.volume,
          r.residual,
          ...r.trace,
          ...r.reaction,
          ...r.applied,
          q.radius,
          q.angle,
          q.jac,
        ].every(Number.isFinite)
      )
        throw Error('不整合な解析応答');
      solver = r.solver;
      mesher = r.mesher;
      const imbalance = Math.hypot(...r.reaction.map((x: number, i: number) => x + r.applied[i]));
      levels.push({
        settings: { ...settings, facetToleranceMm: limit },
        nodes: r.nodes,
        elements: q.elements,
        trace: r.trace,
        boundaryAudit: {
          limit,
          originalMesh: r.original,
          deviation: r.deviation,
          volume: r.volume,
          radius: q.radius,
          angle: q.angle,
          principalPoint: r.principalPoint,
          targets: r.mapping,
          referenceHash: r.mesh,
        },
        metrics: {
          'reaction-force': Math.hypot(...r.reaction),
          'max-von-mises': r.vm,
          'max-displacement': r.disp,
        },
        checks: [
          {
            name: 'mapping',
            pass: r.mapping.length === actions.filter((a) => a.kind !== 'gravity').length,
            detail: source.hash,
          },
          {
            name: 'load',
            pass: r.applied.length === 3,
            detail: JSON.stringify({ resultant: r.applied, reaction: r.reaction }),
          },
          {
            name: 'quality',
            pass:
              q.bad === 0 &&
              q.jac >= 0.1 &&
              q.radius >= 0.05 &&
              q.angle >= 2 &&
              Math.abs(r.baseVolume / r.cadVolume - 1) < 0.001,
            detail: JSON.stringify(q),
          },
          {
            name: 'solver',
            pass: r.residual <= study.solver.tolerance,
            detail: String(r.residual),
          },
          {
            name: 'equilibrium',
            pass: imbalance < 1e-6 * Math.max(1, Math.hypot(...r.applied)),
            detail: String(imbalance),
          },
        ],
      });
    }
  }
  const makeRun = (levels: RunLevel[]): StudyRun => ({
    studyId: id,
    levels,
    builds: {
      kernel: 'STEP ' + source.hash,
      solver: 'NGSolve ' + solver,
      mesher: 'Gmsh ' + mesher,
    },
    mapping: [],
    status: studyStatus({
      study,
      checks: levels.flatMap((l) => l.checks),
      levels: levels.map((l) => l.metrics),
    }),
  });
  const result = makeRun(series[0]!);
  if (compare)
    result.boundaryTrials = limits
      .slice(1)
      .map((limit, i) =>
        failures.has(limit)
          ? { limit, error: failures.get(limit) }
          : { limit, run: makeRun(series[i + 1]!) },
      );
  return result;
}
