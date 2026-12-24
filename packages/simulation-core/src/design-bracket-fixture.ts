import { cadContentHash, faceRef, type CadFaceName } from '@editor-platform/cad-core';
import { lBracket, lBracketCad, lBracketFace } from './design-bracket-cad';
import { emptySimulation, simulationMaterialPresets } from './model';
import { simulationContentHash } from './operations';
import type { DesignRecord, ProtectedRef } from './design-record';
import type { OptimizationBase } from './optimization';

const sourceText =
  '取付面をボルトで固定し、荷重面に+x方向500 Nの荷重をかける。最大変位は0.5 mm以下、降伏に対する安全率は3以上で、できるだけ軽くしたい。材料はA6061-T6相当（合成試験値）。';
const span = (part: string): [number, number] => {
  const start = [...sourceText.slice(0, sourceText.indexOf(part))].length;
  return [start, start + [...part].length];
};

/**
 * The bracket example (execution-design.md §4.1): the L bracket of cad-core, a static analysis of
 * it (fixed on its mount face, 500 N along +x on the top of the wall) and a design record with
 * the requirement of the demo, not yet confirmed and with no generation. The material values are
 * synthetic test values in the likeness of A6061-T6, not guaranteed properties of a real stock.
 */
export function bracketDesignFixture(): { record: DesignRecord; base: OptimizationBase } {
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
    convergence: { levels: 2, metrics: ['max-displacement', 'max-von-mises'], tolerance: 0.02 },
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
          value: 3,
          unit: '1',
          span: span('安全率は3以上'),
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
    variables: lBracket.variables.map((v) => ({ ...v })),
    protectedRefs,
    generations: [],
    decisions: [],
    rejectedProposals: [],
  };
  return { record, base };
}
