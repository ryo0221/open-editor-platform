import { cadContentHash, faceRef, type CadFaceName } from '@editor-platform/cad-core';
import { lBracket, lBracketCad, lBracketFace } from './design-bracket-cad';
import {
  currentConvergenceJudgement,
  emptySimulation,
  simulationMaterialPresets,
  type ConvergenceJudgement,
} from './model';
import { simulationContentHash } from './operations';
import type { DesignRecord, ProtectedRef } from './design-record';
import type { OptimizationBase } from './optimization';

const textOf = (safetyFactor: number) =>
  `取付面をボルトで固定し、荷重面に+x方向500 Nの荷重をかける。最大変位は0.5 mm以下、降伏に対する安全率は${safetyFactor}以上で、できるだけ軽くしたい。材料はA6061-T6相当（合成試験値）。`;

/**
 * The integration demo of #310. A safety factor of 2 and narrower ranges: with the browser's mesh
 * sizes the real solver verifies the bracket at 6 / 4 / 2.5 (safety factor about 2.4), which the
 * rule proposer's first step from the initial 4 / 3 / 2 reaches inside these ranges. The
 * requirement of #302 itself (a safety factor of 3) is `bracketSafety3` below.
 */
export const bracketDemo = Object.freeze({
  safetyFactor: 2,
  ranges: Object.freeze({ t: [3, 11], rib: [2, 6], r: [1, 3] } as Record<string, [number, number]>),
});

/**
 * #344: the requirement of #302 as it was written, a safety factor of 3 under the same 500 N and
 * 0.5 mm. The rib stays at 4 mm or less: with a thicker rib the peak stress sits at the sharp
 * corner where the rib's top meets the wall, the two mesh levels do not agree on it within 2%,
 * and the generation is held (see the verification record). Inside these ranges the real solver
 * verifies a passing bracket and a lighter one after it.
 */
export const bracketSafety3 = Object.freeze({
  safetyFactor: 3,
  ranges: Object.freeze({ t: [3, 11], rib: [2, 4], r: [1, 3] } as Record<string, [number, number]>),
});
const examples = { demo: bracketDemo, safety3: bracketSafety3 } as const;

/**
 * The bracket example (execution-design.md §4.1): the L bracket of cad-core, a static analysis of
 * it (fixed on its mount face, 500 N along +x on the top of the wall) and a design record with
 * the requirement of the demo, not yet confirmed and with no generation. The material values are
 * synthetic test values in the likeness of A6061-T6, not guaranteed properties of a real stock.
 */
export function bracketDesignFixture(
  example: 'strict' | 'demo' | 'safety3' = 'strict',
  /**
   * #395: the version of the convergence judgement, the current one unless named. Version 1 is
   * what the examples' kept results and the recorded AI answers were judged by; under version 2
   * this shape has no verified candidate (its stress peak sits at the sharp corner where the rib
   * meets the wall).
   */
  judgement: ConvergenceJudgement = currentConvergenceJudgement,
): {
  record: DesignRecord;
  base: OptimizationBase;
} {
  const safetyFactor = example === 'strict' ? 3 : examples[example].safetyFactor;
  const sourceText = textOf(safetyFactor);
  const span = (part: string): [number, number] => {
    const start = [...sourceText.slice(0, sourceText.indexOf(part))].length;
    return [start, start + [...part].length];
  };
  const cad = lBracketCad();
  const result = cad.bodies.find((b) => b.id === 'bracket')!.resultFeatureId;
  const { length, width, height, holeDiameter, holeX, holeY } = lBracket;
  const [t] = lBracket.variables.map((v) => v.initial) as [number, number, number];
  const face = (name: CadFaceName, centroid: [number, number, number], size: number) =>
    faceRef(result, name, centroid, size);
  const hole = (n: 1 | 2): ProtectedRef => ({
    role: `hole-${n}`,
    kind: 'face',
    ref: face(
      [`tool:hole-${n}-body-placement`, 'side'],
      [holeX, holeY[n - 1]!, t / 2],
      Math.PI * holeDiameter * t,
    ),
    expect: { holeDiameterMm: holeDiameter, centreMm: [holeX, holeY[n - 1]!, 0] },
  });
  const mountArea = length * width - 2 * Math.PI * (holeDiameter / 2) ** 2;
  const protectedRefs: ProtectedRef[] = [
    {
      role: 'mount-face',
      kind: 'face',
      ref: face(lBracketFace('bottom'), [length / 2, width / 2, 0], mountArea),
      expect: { areaMm2: mountArea },
    },
    hole(1),
    hole(2),
    {
      role: 'load-face',
      kind: 'face',
      ref: face(lBracketFace('load'), [t / 2, width / 2, height], t * width),
    },
  ];
  const preset = simulationMaterialPresets.find((m) => m.name === 'Aluminium 6061-T6')!;
  const analysis = emptySimulation(
    {
      artifactId: 'cad-bracket',
      versionId: 'v1',
      contentHash: cadContentHash(cad),
      bodyId: 'bracket',
    },
    'Bracket',
  );
  analysis.materials.push({ id: 'a6061', ...preset });
  analysis.materialId = 'a6061';
  // Sizes the browser can solve (30,000 nodes at most) on both levels of the convergence check.
  analysis.mesh = { ...analysis.mesh, size: 10, minSize: 4, grading: 2 };
  analysis.constraints.push({
    id: 'mount',
    name: 'Mount face',
    kind: 'fixed',
    targets: [{ kind: 'face', ref: protectedRefs[0]!.ref }],
  });
  analysis.loads.push({
    id: 'load',
    name: 'Load',
    kind: 'force',
    targets: [{ kind: 'face', ref: protectedRefs[3]!.ref }],
    force: [500, 0, 0],
  });
  analysis.studies.push({
    id: 'static',
    name: 'Static',
    kind: 'linear-static',
    loadIds: ['load'],
    constraintIds: ['mount'],
    solver: { tolerance: 1e-8, maxIterations: 10_000 },
    convergence: {
      levels: 2,
      metrics: ['max-displacement', 'max-von-mises'],
      tolerance: 0.02,
      ...(judgement === 2 ? { judgement } : {}),
    },
  });
  const base: OptimizationBase = {
    cad,
    analysis,
    analysisId: 'analysis-bracket',
    analysisVersion: 'v1',
  };
  const record: DesignRecord = {
    format: 'cad-design-record',
    schemaVersion: 1,
    units: 'mm-N-MPa-t-s',
    requirement: {
      id: 'REQ-bracket-1',
      revision: 1,
      sourceText,
      objective: { metric: 'mass', sense: 'minimize' },
      constraints: [
        {
          id: 'C-disp',
          metric: 'max-displacement',
          bound: 'max',
          value: 0.5,
          unit: 'mm',
          span: span('最大変位は0.5 mm以下'),
        },
        {
          id: 'C-sf',
          metric: 'yield-safety-factor',
          bound: 'min',
          value: safetyFactor,
          unit: '1',
          span: span(`安全率は${safetyFactor}以上`),
        },
      ],
      loadCase: {
        id: 'LC-1',
        loads: [{ role: 'load-face', forceN: [500, 0, 0], span: span('+x方向500 N') }],
        fixtures: [{ role: 'mount-face', kind: 'fixed' }],
      },
      material: {
        name: 'A6061-T6（合成試験値）',
        youngsModulusMPa: preset.youngsModulus,
        poissonsRatio: preset.poissonsRatio,
        densityKgM3: lBracket.densityKgM3,
        yieldMPa: 275,
        strengthSource: '合成試験値（例題用。実材の保証値ではない）',
        conditions: '室温・静的荷重',
      },
      limits: { generations: 8, evaluations: 16, secondsPerEvaluation: 300 },
      open: [],
      confirmation: null,
    },
    base: {
      cad: {
        artifactId: analysis.source.artifactId,
        versionId: analysis.source.versionId,
        contentHash: analysis.source.contentHash,
      },
      analysis: {
        artifactId: base.analysisId,
        versionId: base.analysisVersion,
        contentHash: simulationContentHash(analysis),
      },
      studyId: 'static',
    },
    variables: lBracket.variables.map((v) => {
      const [min, max] =
        example === 'strict' ? [v.min, v.max] : examples[example].ranges[v.parameterId]!;
      return { ...v, min, max };
    }),
    protectedRefs,
    generations: [],
    decisions: [],
    rejectedProposals: [],
  };
  return { record, base };
}
