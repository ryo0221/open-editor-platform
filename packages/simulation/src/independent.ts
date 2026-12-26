import { rotateVector } from '@editor-platform/cad-core';
import {
  isUnrefinedPeakReason,
  runCheckNames,
  simulationInputHash,
  type SimulationDocument,
  type SimulationStaticStudy,
} from '@editor-platform/simulation-core';
import { resultReasonText } from './design-words';
import { assess, compareBoundaries, trend, type Strength } from './assessment';
import { stepLoadCases } from './load-cases';
import type { StudyRun } from './run';
import {
  discretisationRange,
  errorHolds,
  measureOf,
  separateErrors,
  type StepBoundary,
} from './step-errors';

// Bind saved histories to the same ordered actions selected by stepActions.
export function assemblyBinding(doc: SimulationDocument, study: SimulationStaticStudy) {
  return JSON.stringify([
    study.id,
    study.loadIds,
    study.constraintIds,
    doc.source,
    doc.bodies,
    doc.bonds,
    doc.mesh,
    doc.materialId,
    doc.materials,
    doc.loads,
    doc.constraints,
  ]);
}

export interface Allowables {
  yieldMPa: number;
  tensileMPa: number;
  required: number;
  source: string;
  conditions: string;
  applicable: boolean;
  cracked?: boolean;
  others?: Record<string, Omit<Allowables, 'others' | 'required'>>;
}
export function independentInputs(doc: SimulationDocument, id: string) {
  const copy = structuredClone(doc);
  const study = copy.studies.find((s) => s.id === id);
  if (
    study?.kind !== 'linear-static' ||
    study.idealisation === 'shell' ||
    study.fatigue ||
    study.test
  )
    throw Error('線形静解析が必要です');
  study.convergence.levels = Math.max(3, study.convergence.levels);
  study.convergence.tolerance = Math.min(0.02, study.convergence.tolerance);
  study.convergence.metrics = Array.from(
    new Set([...study.convergence.metrics, 'max-von-mises' as const, 'max-displacement' as const]),
  );
  return copy;
}
/** Series of STEP shapes meshed on their own, instead of one mesh whose nodes are moved. */
interface SeriesOptions {
  /** The shape's correspondence with the reference STEP. Absent for the reference itself. */
  step?: StepBoundary;
  /** The node-moved run of the same change, used to tell shape from mesh. Never decides. */
  moved?: StudyRun;
  /** Why the solution of the reference shape is not settled. A comparison rests on it. */
  referenceHolds?: readonly string[];
}
export function evaluate(
  doc: SimulationDocument,
  study: SimulationStaticStudy,
  run: StudyRun,
  values: Allowables,
  reference?: StudyRun,
  series?: SeriesOptions,
) {
  const input = independentInputs(doc, study.id);
  const settings = input.studies.find((s) => s.id === study.id)!.convergence;
  const { levels } = run;
  const last = levels.at(-1);
  const inputHash = simulationInputHash(doc);
  const surface = run.displaySource;
  const sampling = surface?.sampling;
  const available =
    !!surface &&
    !!sampling &&
    sampling.frameId === last?.boundaryAudit?.referenceHash &&
    run.displayInputHash === inputHash &&
    run.studyId === study.id;
  const display = available
    ? {
        provenance: 'solver' as const,
        inputHash,
        studyId: study.id,
        frameId: sampling.frameId,
        location: sampling.location,
        sampleMap: sampling.sampleMap,
        original: sampling.original,
        coordinates: 'world-mm',
        fields: surface.scalars.map(({ id, label, unit }) => ({ id, label, unit })),
      }
    : { provenance: 'missing' as const, reason: surface ? 'input-or-mesh-changed' : 'no-field' };
  const material = doc.materials.find((m) => m.id === doc.materialId);
  const previous = levels.at(-2);
  const changeAt = (index: number) => {
    const previous = levels.at(index - 1);
    const last = levels.at(index);
    return (['max-von-mises', 'principal', 'max-displacement'] as const).map((k) => {
      const a = k === 'principal' ? previous?.trace?.[4] : previous?.metrics[k];
      const b = k === 'principal' ? last?.trace?.[4] : last?.metrics[k];
      if (a == null || b == null || !Number.isFinite(a) || !Number.isFinite(b)) return null;
      // Compare to the refined solution. A nonzero-to-zero step has no
      // finite relative error and must hold the decision.
      if (a === b) return 0;
      if (b === 0) return null;
      const change = Math.abs(a - b) / Math.abs(b);
      return Number.isFinite(change) ? change : null;
    });
  };
  const changes = changeAt(-1);
  const holds: string[] = [];
  const supportFaces = doc.constraints.reduce(
    (n, c) => n + (study.constraintIds.includes(c.id) && c.kind === 'fixed' ? c.targets.length : 0),
    0,
  );
  if (
    run.supportOverride &&
    supportFaces > 1 &&
    (levels.length < 3 ||
      [...changes, ...changeAt(-2)].some(
        (x) => x === null || x > Math.min(settings.tolerance, 0.02),
      ))
  )
    holds.push('複数円筒面の分布ばね支持で連続2段の収束未確認');
  if (
    series &&
    (levels.length < 3 ||
      [...changes, ...changeAt(-2)].some(
        (x) => x === null || x > Math.min(settings.tolerance, 0.02),
      ))
  )
    holds.push('独立STEPで連続2段の収束未確認');
  // Two meshes that are alike at the peak agree whatever the stress there is (#395).
  if (series) holds.push(...run.status.reasons.filter(isUnrefinedPeakReason).map(resultReasonText));
  if (
    reference &&
    JSON.stringify(reference.supportOverride) !== JSON.stringify(run.supportOverride)
  )
    holds.push('支持モデルが一致しません');
  if (
    run.studyId !== study.id ||
    run.failure ||
    run.status.status !== 'verified' ||
    levels.length !== settings.levels ||
    levels.some(
      (l, i) =>
        !l.trace ||
        !l.boundaryAudit ||
        runCheckNames.some((name) => !l.checks.some((c) => c.name === name)) ||
        l.checks.some((c) => !c.pass) ||
        (i > 0 && l.elements <= levels[i - 1]!.elements),
    )
  )
    holds.push('解析・メッシュ品質・細分化を確認できません');
  const seam = last?.boundaryAudit?.joint;
  const prior = previous?.boundaryAudit?.joint;
  const jointChanges =
    seam && prior
      ? (['vm', 'principal'] as const).map((k) =>
          seam[k] === prior[k]
            ? 0
            : Math.abs(seam[k] - prior[k]) / Math.max(Math.abs(seam[k]), Math.abs(prior[k])),
        )
      : undefined;
  if (!material) holds.push('材料未設定');
  const perBond = seam?.peaks?.map((p, i) =>
    (['vm', 'principal'] as const).map((k) => {
      const a = prior?.peaks?.[i]?.[k];
      return a == null
        ? null
        : a === p[k]
          ? 0
          : Math.abs(p[k] - a) / Math.max(Math.abs(a), Math.abs(p[k]));
    }),
  );
  if (doc.bodies?.length || seam) {
    const equilibrated = levels.every((l) => {
      const peaks = l.boundaryAudit?.joint?.peaks;
      return (
        peaks?.length === doc.bonds?.length &&
        peaks?.every(({ resultant: r }) => {
          if (
            !r ||
            !Number.isFinite(r.displacementJumpMm) ||
            r.displacementJumpMm < 0 ||
            r.displacementJumpMm > 1e-8 ||
            !Number.isFinite(r.tractionImbalanceN) ||
            r.tractionImbalanceN < 0 ||
            r.forceN.length !== 2 ||
            !r.forceN.every((v) => v.length === 3 && v.every(Number.isFinite))
          )
            return false;
          const [a, b] = r.forceN;
          const imbalance = Math.hypot(...a!.map((x, i) => x + b![i]!));
          const scale = Math.max(
            l.metrics['reaction-force'] ?? 0,
            Math.hypot(...a!),
            Math.hypot(...b!),
          );
          return (
            Math.abs(imbalance - r.tractionImbalanceN) <= 1e-8 * Math.max(1, scale) &&
            imbalance <= Math.max(1e-6, Math.min(0.02, settings.tolerance) * scale)
          );
        })
      );
    });
    if (!equilibrated) holds.push('接合面両側の積分力または変位の連続性が未確認');
    if (
      !doc.bodies?.length ||
      !doc.bonds?.length ||
      (seam?.hashes?.length ?? 1) !== doc.bodies.length ||
      (perBond?.length ?? 1) !== doc.bonds.length ||
      perBond?.some((row) =>
        row.some((v) => v === null || !Number.isFinite(v) || v > settings.tolerance),
      ) ||
      !seam ||
      levels.some(
        (l) =>
          JSON.stringify(l.boundaryAudit?.joint?.hashes) !== JSON.stringify(seam.hashes) ||
          l.boundaryAudit?.joint?.hash !== seam.hash ||
          l.boundaryAudit?.joint?.area !== seam.area,
      ) ||
      !jointChanges ||
      jointChanges.some((v) => !Number.isFinite(v) || v > settings.tolerance)
    )
      holds.push('接合面の応力未確定');
  }
  if (reference && seam) {
    const original = reference.levels.at(-1)?.boundaryAudit?.joint;
    const samples = (joint: typeof original) => [
      ...(joint?.peaks ?? []),
      ...(joint?.domains ?? []).flatMap((d) => [d.bulk, d.seam]),
    ];
    const refs = samples(original),
      current = samples(seam);
    if (
      !original ||
      original.hash !== seam.hash ||
      !refs.length ||
      refs.length !== current.length ||
      current.some((p, i) =>
        (['vm', 'principal'] as const).some(
          (k) => Math.abs(p[k] - refs[i]![k]) > settings.tolerance * Math.abs(refs[i]![k]),
        ),
      )
    )
      holds.push('接合面または各立体の境界誤差超過');
  }
  const boundary = compareBoundaries(reference ? [reference, run] : [run], settings.tolerance).at(
    -1,
  )!;
  const ref = reference?.levels.at(-1);
  const step = series?.step;
  const meshes = [...(reference?.levels ?? []), ...levels].map(
    (l) => l.boundaryAudit?.referenceHash,
  );
  // A changed STEP has its own meshes. Matching node movement does not apply to it, so the
  // correspondence of the two STEPs, equal sizing and distinct meshes are required instead.
  const corresponds =
    !!reference &&
    !!step &&
    step.within &&
    step.hash !== step.referenceHash &&
    step.upperMm > 0 &&
    step.upperMm <= step.limitMm &&
    reference.studyId === run.studyId &&
    reference.levels.length === levels.length &&
    reference.builds.solver === run.builds.solver &&
    reference.builds.mesher === run.builds.mesher &&
    meshes.every(Boolean) &&
    new Set(meshes).size === meshes.length &&
    levels.every(
      (l, i) =>
        l.settings.size === reference.levels[i]!.settings.size &&
        l.settings.minSize === reference.levels[i]!.settings.minSize &&
        l.boundaryAudit!.limit === step.limitMm &&
        l.boundaryAudit!.deviation === step.upperMm,
    );
  const errors =
    step && reference
      ? separateErrors(reference, run, series?.moved, settings.tolerance)
      : undefined;
  const paired =
    !!reference &&
    reference.studyId === run.studyId &&
    reference.levels.length === levels.length &&
    levels.every(
      (l, i) =>
        !!l.boundaryAudit?.originalMesh &&
        l.boundaryAudit.originalMesh === reference.levels[i]?.boundaryAudit?.referenceHash &&
        l.boundaryAudit.limit === last?.boundaryAudit?.limit &&
        l.boundaryAudit.deviation > 0 &&
        l.boundaryAudit.deviation <= l.boundaryAudit.limit,
    );
  if (reference || levels.some((l) => l.boundaryAudit?.deviation)) {
    if (step ? !corresponds : !paired)
      holds.push(
        step
          ? 'STEP間の対応、同じ分割条件または独立したメッシュを確認できません'
          : '同一の基準メッシュが必要です',
      );
    const labels = { vonMises: 'ミーゼス応力', principal: '最大主応力', displacement: '変位' };
    for (const k of Object.keys(labels) as (keyof typeof labels)[]) {
      if (boundary.withinTolerance[k] !== true)
        holds.push(
          labels[k] +
            (boundary.relativeToReference[k] === null ? 'の境界誤差は比較不能' : 'の境界誤差超過'),
        );
    }
  }
  if (errors) holds.push(...errorHolds(errors));
  const growth = trend(levels);
  if (growth.suspect || growth.unresolved) holds.push('ピーク未確定');
  if (
    changes.some((x) => x === null || x > settings.tolerance) ||
    (!boundary.principalReady && boundary.principalDeltaMPa === null)
  )
    holds.push('応力または変位が未収束');
  // What is wrong with the solution itself, before any strength is compared.
  const solutionHolds = [...holds];
  if (values.cracked) holds.push('き裂あり。未き裂材の静的評価は適用できません');
  for (const hold of series?.referenceHolds ?? []) holds.push('基準形状が未確定：' + hold);
  if (series) {
    // The factor must still reach the requirement at the largest stress the meshes gave.
    for (const [name, strength, measure] of [
      ['降伏', values.yieldMPa, 'vonMises'],
      ['脆性引張', values.tensileMPa, 'principal'],
    ] as const) {
      const range = discretisationRange(levels, measure);
      const stress = measureOf(last, measure);
      if (range === null || !stress || !(strength > 0)) continue;
      const factor = strength / stress;
      if (factor >= values.required && factor / (1 + range) < values.required)
        holds.push(name + 'の安全率はメッシュ離散化の幅を含めると要求値を下回ります');
    }
  }
  const ids = [doc.materialId, ...(doc.bodies ?? []).map((b) => b.materialId)];
  const mixed = new Set(ids).size > 1;
  const groups = mixed
    ? [...new Set(ids)].map((id) => {
        const spec = id === doc.materialId ? values : id == null ? undefined : values.others?.[id];
        const name = doc.materials.find((m) => m.id === id)?.name;
        if (
          !name ||
          !spec?.applicable ||
          spec.cracked ||
          !spec.source.trim() ||
          !spec.conditions.trim() ||
          ![spec.yieldMPa, spec.tensileMPa].every((v) => Number.isFinite(v) && v > 0)
        )
          holds.push((name ?? id) + ' の強度・適用条件を確認してください');
        const history = (scope: 'bulk' | 'seam') => {
          const rows = levels.map((l) => {
            const domains = l.boundaryAudit?.joint?.domains;
            if (domains?.length !== ids.length) return;
            const samples = domains.filter((_, i) => ids[i] === id).map((d) => d[scope]);
            if (
              samples.some(
                (p) =>
                  !p ||
                  ![p.vm, p.principal, p.minimum].every(Number.isFinite) ||
                  p.vm < 0 ||
                  p.minimum > p.principal,
              )
            )
              return;
            return {
              vm: Math.max(...samples.map((p) => p.vm)),
              principal: Math.max(...samples.map((p) => p.principal)),
              minimum: Math.min(...samples.map((p) => p.minimum)),
            };
          });
          const a = rows.at(-2),
            b = rows.at(-1);
          const delta = (['vm', 'principal'] as const).map((k) =>
            !a || !b
              ? null
              : a[k] === b[k]
                ? 0
                : Math.abs(a[k] - b[k]) / Math.max(Math.abs(a[k]), Math.abs(b[k])),
          );
          if (
            rows.some((r) => !r) ||
            delta.some((v) => v == null || !Number.isFinite(v) || v > settings.tolerance)
          )
            holds.push((name ?? id) + (scope === 'bulk' ? ' 全体' : ' 接合面') + 'の応力未確定');
          return { rows, delta };
        };
        return { id, name, spec, bulk: history('bulk'), seam: history('seam') };
      })
    : [];
  const byMaterial = groups.map(({ id, name, spec, bulk, seam }) => {
    const rate = (history: typeof bulk) => {
      const p = history.rows.at(-1);
      const check = (mode: 'yield' | 'brittle', strength: number) =>
        assess(
          {
            mode,
            strength,
            required: values.required,
            unit: 'MPa',
            applicable: !!spec?.applicable,
            source: spec?.source ?? '',
            conditions: spec?.conditions ?? '',
            widthMm: 0,
            halfCrackMm: 0,
            depthMm: 0,
            forceN: 0,
          },
          p?.vm ?? NaN,
          p?.principal ?? NaN,
          p?.minimum ?? NaN,
          !holds.length,
        );
      return {
        ...history,
        yield: check('yield', spec?.yieldMPa ?? NaN),
        brittle: check('brittle', spec?.tensileMPa ?? NaN),
      };
    };
    return { id, name, bulk: rate(bulk), seam: rate(seam) };
  });
  const interfaceMinimum =
    seam?.domains?.length === ids.length
      ? Math.min(...seam.domains.map((d) => d.seam.minimum))
      : NaN;
  const calculate = (mode: Strength['mode'], strength: number, local = false) => {
    if (mixed) {
      const results = byMaterial.map(
        (m) => m[local ? 'seam' : 'bulk'][mode === 'yield' ? 'yield' : 'brittle'],
      );
      return (
        results.find((r) => r.factor == null) ??
        results.reduce((a, b) => (a.factor! <= b.factor! ? a : b))
      );
    }
    return assess(
      { ...values, mode, strength, unit: 'MPa', widthMm: 0, halfCrackMm: 0, depthMm: 0, forceN: 0 },
      local ? seam!.vm : (last?.metrics['max-von-mises'] ?? NaN),
      local ? seam!.principal : (last?.trace?.[4] ?? NaN),
      local ? interfaceMinimum : (last?.trace?.[5] ?? NaN),
      !holds.length,
    );
  };
  return {
    byMaterial,
    boundary:
      reference || run.boundaryTrials
        ? {
            relative: boundary.relativeToReference,
            tolerance: settings.tolerance,
            scope: step ? ('independent-step' as const) : ('paired-mesh-sensitivity' as const),
            reactionPerMaxDisplacementNPerMm: levels.map((l) => {
              const u = l.metrics['max-displacement'],
                force = l.metrics['reaction-force'];
              return u && force != null ? force / u : null;
            }),
            pass: boundary.withinTolerance,
            peakShiftMm: boundary.peakShiftMm,
            principalShiftMm:
              boundary.principalDeltaMPa !== null &&
              ref?.boundaryAudit?.principalPoint &&
              last?.boundaryAudit?.principalPoint
                ? Math.hypot(
                    ...last.boundaryAudit.principalPoint.map(
                      (x, i) => x - ref.boundaryAudit!.principalPoint![i]!,
                    ),
                  )
                : null,
            delta: [
              boundary.stressDeltaMPa,
              boundary.principalDeltaMPa,
              boundary.displacementDeltaMm,
            ],
            volumeDeltaMm3: levels.map(
              (l, i) =>
                l.boundaryAudit!.volume - (reference ?? run).levels[i]!.boundaryAudit!.volume,
            ),
          }
        : undefined,
    input:
      simulationInputHash(doc) +
      (run.supportOverride ? ':' + JSON.stringify(run.supportOverride) : ''),
    supportOverride: run.supportOverride,
    display,
    source: doc.source,
    preparation: doc.preparation,
    overrides: doc.overrides,
    material,
    study,
    mesh: doc.mesh,
    settings,
    loads: doc.loads.filter((l) => study.loadIds.includes(l.id)),
    constraints: doc.constraints.filter((l) => study.constraintIds.includes(l.id)),
    values,
    levels,
    changes,
    joint: seam
      ? {
          bodies: doc.bodies,
          materials: doc.materials,
          perBond,
          bonds: doc.bonds,
          changes: jointChanges,
          yield: calculate('yield', values.yieldMPa, true),
          brittle: calculate('brittle', values.tensileMPa, true),
        }
      : undefined,
    growth,
    holds,
    solutionHolds,
    errors,
    builds: run.builds,
    status: run.status,
    failure: run.failure,
    mapping: run.mapping,
    yield: calculate('yield', values.yieldMPa),
    brittle: calculate('brittle', values.tensileMPa),
  };
}

export function independentAssessment(
  doc: SimulationDocument,
  study: SimulationStaticStudy,
  run: StudyRun,
  values: Allowables,
) {
  const base = evaluate(doc, study, run, values);
  const comparisons = run.boundaryTrials?.map(({ limit, shear, run: trial, error, contact }) => {
    if (!trial || error) return { limit, shear, contact, error: error ?? '解析失敗' };
    if (
      base.holds.length ||
      trial.levels.length !== run.levels.length ||
      trial.levels.some(
        (l, i) =>
          l.boundaryAudit?.limit !== limit ||
          !l.boundaryAudit.originalMesh ||
          l.boundaryAudit.originalMesh !== run.levels[i]?.boundaryAudit?.referenceHash,
      )
    )
      return { limit, shear, error: '基準解が未確定またはメッシュ不一致', levels: trial.levels };
    return { limit, shear, assessment: evaluate(doc, study, trial, values, run) };
  });
  const trial = run.balancedTrial;
  const balanced =
    trial &&
    !base.holds.length &&
    trial.levels.length === run.levels.length &&
    trial.levels.every(
      (l, i) =>
        l.boundaryAudit?.limit === 0.3 &&
        !!l.boundaryAudit.originalMesh &&
        l.boundaryAudit.originalMesh === run.levels[i]?.boundaryAudit?.referenceHash,
    )
      ? evaluate(doc, study, trial, values, run)
      : undefined;
  return {
    ...base,
    comparisons,
    balanced,
    balanceError:
      run.balanceError ??
      (trial && !balanced ? '体積補償は基準解未確定またはメッシュ不一致' : undefined),
  };
}

/** Keep the STEP-local faces and world-space forces in the final reference frame. */
export function stepControlInput(editor: ReturnType<typeof independentAssessment>) {
  const { builds, material, loads, constraints, levels } = editor;
  const placement = levels.at(-1)?.boundaryAudit?.placement;
  if (!placement) throw Error('基準STEPの配置を確認できません');
  const { rotation: q, translation } = placement;
  if (
    q.length !== 4 ||
    translation.length !== 3 ||
    ![...q, ...translation].every(Number.isFinite) ||
    Math.abs(Math.hypot(...q) - 1) >= 1e-7
  )
    throw Error('基準STEPの配置が不正です');
  // The solver resolves face centres in world coordinates. Area and world force stay fixed.
  const face = (x: number) => [
    ...rotateVector([q[0]!, q[1]!, q[2]!, q[3]!], [x, 10, 10]).map((v, i) => v + translation[i]!),
    400,
  ];
  const actions = [
    { id: 'support', kind: 'fixed', faces: [face(0)] },
    { id: 'pull', kind: 'force', faces: [face(60)], value: stepLoadCases[0].force },
  ];
  return {
    builds,
    material,
    loads,
    constraints,
    placement,
    actions,
    levels: levels.map(({ settings }) => ({ settings })),
  };
}
