import type { CadDocument } from '@editor-platform/cad-core';
import {
  simulationInputHash,
  convergenceLevelSettings,
  studyStatus,
  type SimulationDocument,
  type SimulationTarget,
} from '@editor-platform/simulation-core';
import {
  independentInputs,
  type RunLevel,
  type ResultSource,
  type RunProgress,
  type StudyRun,
} from '@editor-platform/simulation';
import { encodeBytes } from '../cad/resources';

/** Keep element-side samples distinct even at a shared node. */
export function stepSurface(data: unknown, mesh: string): ResultSource | undefined {
  if (!mesh || !data || typeof data !== 'object') return;
  const { nodes, triangles, displacement, mises, principal } = data as Record<string, number[]>;
  if (
    ![nodes, triangles, displacement, mises, principal].every(
      (a) => Array.isArray(a) && a.length > 0 && a.length <= 108000 && a.every(Number.isFinite),
    )
  )
    return;
  const n = nodes.length / 3;
  if (
    n !== mises.length ||
    n !== principal.length ||
    displacement.length !== nodes.length ||
    triangles.length % 3 ||
    triangles.some((i) => !Number.isInteger(i) || i < 0 || i >= n)
  )
    return;
  const u = Float64Array.from(displacement);
  return {
    sampling: { frameId: mesh, location: 'element-side-p2' },
    origin: 'NGSolve · ' + mesh,
    nodes: Float64Array.from(nodes),
    triangles: Uint32Array.from(triangles),
    tets: new Uint32Array(),
    displacement: u,
    scalars: [
      { id: 'von-mises', label: 'ミーゼス応力', unit: 'MPa', values: Float64Array.from(mises) },
      { id: 'principal-1', label: '最大主応力', unit: 'MPa', values: Float64Array.from(principal) },
      {
        id: 'displacement',
        label: '変位量',
        unit: 'mm',
        values: Float64Array.from({ length: n }, (_, i) =>
          Math.hypot(u[i * 3], u[i * 3 + 1], u[i * 3 + 2]),
        ),
      },
    ],
  };
}

export function stepSource(cad: CadDocument, bodyId: string, assets: Map<string, Uint8Array>) {
  const body = cad.bodies.find((b) => b.id === bodyId);
  const placed = cad.features.find((f) => f.id === body?.resultFeatureId);
  if (placed?.type !== 'transform' || placed.args.translation.some((t) => !('literalMm' in t)))
    return;
  const src = cad.features.find((f) => f.id === placed.inputFeatureIds[0]);
  if (src?.type !== 'imported' || src.args.scaleToMm !== 1) return;
  const hash = cad.assets.find((a) => a.id === src.args.sourceAssetId)?.sha256;
  const brep = cad.assets.find((a) => a.id === src.args.brepAssetId)?.sha256;
  const bytes = hash && assets.get(hash);
  if (hash && brep && bytes)
    return {
      hash,
      brep,
      bytes,
      feature: placed.id,
      placement: {
        rotation: placed.args.rotation,
        translation: placed.args.translation.map((t) => ('literalMm' in t ? t.literalMm : NaN)),
      },
    };
}
type Single = NonNullable<ReturnType<typeof stepSource>>;
type Source = Single & { parts?: Single[] };
type Identity = Pick<Single, 'feature' | 'brep'>;
function owner(doc: SimulationDocument, t: SimulationTarget) {
  if (!t.body || t.body === doc.source.bodyId) return 0;
  const index = doc.bodies?.findIndex((b) => b.bodyId === t.body) ?? -1;
  if (index >= 0) return index + 1;
  throw Error('対象ボディが不明です');
}
function signature(
  doc: SimulationDocument,
  pair: Identity & { parts?: Identity[] },
  t: SimulationTarget,
) {
  const source = [pair, ...(pair.parts ?? [])][owner(doc, t)];
  if (!source) throw Error('STEPがありません');
  const [name] = t.ref.name;
  if (
    t.kind !== 'face' ||
    t.ref.featureId !== source.feature ||
    t.ref.name.length !== 1 ||
    name?.[0] !== 'brep' ||
    name[1] !== source.brep ||
    !name[2] ||
    t.ref.select
  )
    throw Error('STEPの面を再選択してください');
  return name[2].split(',').map(Number);
}
export function stepActions(
  doc: SimulationDocument,
  id: string,
  source: Identity & { parts?: Identity[] },
  discovery = false,
) {
  const study = doc.studies.find((s) => s.id === id);
  const p = doc.preparation;
  if (
    study?.kind !== 'linear-static' ||
    study.idealisation === 'shell' ||
    doc.bodies?.some((body) => body.idealisation === 'shell') ||
    study.test ||
    study.fatigue ||
    doc.mesh.local.length ||
    doc.mesh.refinePeak ||
    doc.masses?.length ||
    doc.sheets?.length ||
    doc.spotWelds?.length ||
    doc.seals?.length ||
    (doc.bodies?.length ?? 0) !== (source.parts?.length ?? 0) ||
    (!discovery && !!doc.bonds?.length !== !!source.parts?.length) ||
    doc.overrides?.length ||
    p.removeFaces.length ||
    p.removeFilletsBelow ||
    p.removeHolesBelow
  )
    throw Error('対応するSTEP・全体寸法・形状処理なしの静解析を選択してください');
  const face = (t: SimulationTarget) => signature(doc, source, t);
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
      ...(source.parts?.length
        ? { owners: a.kind === 'gravity' ? [] : a.targets.map((t) => owner(doc, t)) }
        : {}),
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

type JointAudit = NonNullable<NonNullable<RunLevel['boundaryAudit']>['joint']>;
type BondPeak = NonNullable<JointAudit['peaks']>[number];

function validBondPeak(p: BondPeak, owners: number[]) {
  const r = p.resultant;
  return (
    Number.isFinite(p.vm) &&
    Number.isFinite(p.principal) &&
    !!r &&
    Array.isArray(r.owners) &&
    r.owners.length === 2 &&
    owners.every((i) => r.owners.includes(i)) &&
    Number.isInteger(r.quadraturePoints) &&
    r.quadraturePoints > 0 &&
    Number.isFinite(r.areaMm2) &&
    r.areaMm2 > 0 &&
    Number.isFinite(r.tractionImbalanceN) &&
    r.tractionImbalanceN >= 0 &&
    Number.isFinite(r.displacementJumpMm) &&
    r.displacementJumpMm >= 0 &&
    Array.isArray(r.forceN) &&
    r.forceN.length === 2 &&
    r.forceN.every((v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite))
  );
}

export async function solveStep(
  source: Source,
  doc: SimulationDocument,
  id: string,
  progress: (p: RunProgress) => void,
  signal: AbortSignal,
  compare = false,
  refineFixedRim = false,
  sweepX = false,
  collar?: number,
): Promise<StudyRun> {
  const { study, actions, joint } = prepare(source, doc, id);
  const displayInputHash = simulationInputHash(doc);
  const stepped =
    collar !== undefined &&
    actions.reduce((n, a) => n + (a.kind === 'fixed' ? a.faces.length : 0), 0) > 1;
  const sizes = convergenceLevelSettings(doc.mesh, study.convergence.levels);
  if (collar !== undefined) {
    if (joint || sweepX || !(collar > 0 && collar < 1e10)) throw Error('支持条件が不正です');
    sizes.forEach((mesh, i) => {
      const ratio =
        stepped && i >= 2
          ? 0.8 - (i - 1) * 0.08
          : i === 0
            ? 1
            : i === 1
              ? 0.8
              : 0.73 * Math.SQRT1_2 ** (i - 2);
      mesh.size = doc.mesh.size * ratio;
      mesh.minSize = doc.mesh.minSize * ratio;
      if (stepped) {
        // Avoid arithmetic roundoff changing Gmsh triangulation across equivalent inputs.
        mesh.size = Number(mesh.size.toPrecision(14));
        mesh.minSize = mesh.size * (doc.mesh.minSize / doc.mesh.size);
      }
    });
  }
  const limits = compare ? [0, 0.1, 0.3, 0.05, 0.3] : [0];
  const balancedView = compare && !joint && !stepped && collar === undefined;
  if (balancedView) limits.push(0.3);
  const series = limits.map((): RunLevel[] => []);
  const surfaces = new Map<RunLevel[], ResultSource>();
  const failures = new Map<number, string>();
  const contacts = new Map<number, NonNullable<StudyRun['boundaryTrials']>[number]['contact']>();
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
        displaySurface: !joint && !stepped && level === sizes.length - 1,
        balancedView,
        displayLimit: Math.max(...limits),
        refineFixedRim,
        sweepX,
        collar,
        displacementOrder: stepped ? 3 : undefined,
        guardedBoundary: stepped && compare,
        sweepZ: collar !== undefined && !stepped,
        compare,
        joint,
        placement: source.placement,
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
    if (stepped && base.displacementOrder !== 3) throw Error('変位近似次数の照合に失敗');
    if (collar !== undefined && base.collar !== collar) throw Error('支持条件の照合に失敗');
    for (const [index, limit] of limits.entries()) {
      const r = index === 0 ? base : index === 5 ? base.balancedTrial : base.trials?.[index - 1];
      if (index === 5 && !r?.balanced) {
        failures.set(index, '体積補償の結果未取得');
        continue;
      }
      if (!r || r.limit !== limit || (index > 0 && r.shear !== (index === 4)))
        throw Error('境界条件の不一致');
      if (index && r.error) {
        failures.set(index, String(r.error));
        if (r.contact) contacts.set(index, r.contact);
        continue;
      }
      if (stepped && index && r.clearance?.transition?.profile !== 'cubic-distance')
        throw Error('保護面の遷移条件が一致しません');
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
      if (
        joint &&
        (r.joint?.hash !== joint.hash ||
          !Number.isInteger(r.joint.nodes) ||
          r.joint.nodes < 6 ||
          !Number.isInteger(r.joint.face) ||
          !(r.joint.area > 0) ||
          !Number.isFinite(r.joint.area) ||
          JSON.stringify(r.joint.hashes) !== JSON.stringify(source.parts?.map((p) => p.hash)) ||
          !Array.isArray(r.joint.peaks) ||
          r.joint.peaks.length !== joint.bonds.length ||
          r.joint.peaks.some(
            (p: BondPeak, i: number) => !validBondPeak(p, joint.bonds[i]!.owners),
          ) ||
          Math.abs(joint.bonds.reduce((sum, b) => sum + b.faces[0]![3]!, 0) - r.joint.area) >
            1e-5 * joint.bonds.length ||
          ![r.joint.vm, r.joint.principal].every(Number.isFinite) ||
          r.joint.vm < 0)
      )
        throw Error('接合面の解析結果が不正です');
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
          ...r.appliedMoment,
          ...r.reactionMoment,
          ...r.displacementPoint,
          q.radius,
          q.angle,
          q.jac,
        ].every(Number.isFinite)
      )
        throw Error('不整合な解析応答');
      solver = r.solver;
      mesher = r.mesher;
      const imbalance = Math.hypot(...r.reaction.map((x: number, i: number) => x + r.applied[i]));
      if (
        level === sizes.length - 1 &&
        !joint &&
        !stepped &&
        !r.shear &&
        (limit === 0 || limit === Math.max(...limits))
      ) {
        const shown = stepSurface(r.surface, r.mesh);
        if (shown) {
          if (
            shown.sampling &&
            typeof r.surface.sampleMap === 'string' &&
            /^[0-9a-f]{64}$/.test(r.surface.sampleMap)
          ) {
            Object.assign(shown.sampling, {
              original: r.original,
              sampleMap: r.surface.sampleMap,
              input: displayInputHash,
            });
          }
          surfaces.set(levels, shown);
        }
      }
      levels.push({
        settings: { ...settings, facetToleranceMm: limit },
        nodes: r.nodes,
        elements: q.elements,
        trace: r.trace,
        boundaryAudit: {
          limit,
          joint: joint ? r.joint : undefined,
          originalMesh: r.original,
          deviation: r.deviation,
          volume: r.volume,
          radius: q.radius,
          angle: q.angle,
          clearance: r.clearance,
          principalPoint: r.principalPoint,
          displacementPoint: r.displacementPoint,
          placement: source.placement,
          appliedMoment: r.appliedMoment,
          reactionMoment: r.reactionMoment,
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
    displaySource: surfaces.get(levels),
    displayInputHash,
    supportOverride: collar
      ? { kind: 'sin2-cylindrical-spring', localAxis: 'Z', peakNPerMm3: collar }
      : undefined,
    levels,
    builds: {
      kernel: 'STEP ' + source.hash,
      solver: 'NGSolve ' + solver,
      mesher:
        'Gmsh ' +
        mesher +
        (collar ? ' · 完全固定を分布ばね支持に置換 Z sin² 最大' + collar + ' N/mm³' : '') +
        (stepped ? ' · 二次形状・三次変位' : '') +
        (stepped && compare ? ' · 指定面の外接箱保護・三次関数で遷移' : '') +
        (sweepX ? ' · X軸スイープ' : '') +
        (refineFixedRim ? ' · 円形拘束縁を局所細分化' : ''),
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
      .slice(1, 5)
      .map((limit, i) =>
        failures.has(i + 1)
          ? { limit, shear: i === 3, error: failures.get(i + 1), contact: contacts.get(i + 1) }
          : { limit, shear: i === 3, run: makeRun(series[i + 1]!) },
      );
  if (balancedView) {
    if (failures.has(5)) result.balanceError = failures.get(5);
    else result.balancedTrial = makeRun(series[5]!);
  }
  signal.throwIfAborted();
  return result;
}

function prepare(source: Source, doc: SimulationDocument, id: string, discovery = false) {
  const input = independentInputs(doc, id);
  const study = input.studies.find((s) => s.id === id);
  if (study?.kind !== 'linear-static') throw Error('静解析を選択してください');
  const actions = stepActions(input, id, source, discovery);
  let joint;
  if (source.parts?.length) {
    const parts = source.parts.map((part, i) => {
      const material = doc.materials.find((m) => m.id === doc.bodies?.[i]?.materialId);
      if (!material) throw Error('材料未設定');
      return {
        hash: part.hash,
        bytes: encodeBytes(part.bytes),
        placement: part.placement,
        material,
      };
    });
    const bonds = (input.bonds ?? []).map((bond) => {
      if (bond.contact || bond.on.length !== 1 || bond.follower.length !== 1)
        throw Error('各接合に一致面を1組指定してください');
      const targets = [bond.on[0]!, bond.follower[0]!];
      const owners = targets.map((t) => owner(input, t));
      if (owners[0] === owners[1]) throw Error('同一ボディ内の接合です');
      return { owners, faces: targets.map((t) => signature(input, source, t)) };
    });
    joint = { ...parts[0]!, extra: parts.slice(1), bonds };
  }
  return { study, actions, joint };
}
export async function solveAssembly(
  source: Source,
  doc: SimulationDocument,
  id: string,
  assembly: unknown,
  signal: AbortSignal,
) {
  const discovery =
    !!assembly &&
    typeof assembly === 'object' &&
    ('autoGapMm' in assembly || 'rigidScan' in assembly);
  const { actions, joint } = prepare(source, doc, id, discovery);
  if (!joint) throw Error('接合が必要です');
  const settings = convergenceLevelSettings(doc.mesh, 3)[0]!;
  const response = await fetch('/__step-study', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({
      assembly,
      bytes: encodeBytes(source.bytes),
      hash: source.hash,
      material: doc.materials.find((m) => m.id === doc.materialId),
      joint,
      actions,
      placement: source.placement,
      size: settings.size,
      minSize: settings.minSize,
    }),
  });
  if (!response.ok) throw Error('組立解析失敗');
  return response.json();
}
