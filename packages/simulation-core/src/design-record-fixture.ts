import { cadContentHash } from '@editor-platform/cad-core';
import { commitVersion, createArtifact } from '@editor-platform/artifact-core';
import { simulationFixture } from './fixtures';
import { simulationMaterialPresets, type SimulationRunRecord } from './model';
import { simulationContentHash, simulationInputHash } from './operations';
import { convergenceLevelSettings, runCheckNames } from './status';
import {
  confirmDesignRequirement,
  designEvaluation,
  parseDesignRecord,
  type DesignGeneration,
  type DesignRecord,
} from './design-record';
import { designCandidate, designInputHash, type ResolvedDesignInputs } from './design-adoption';

/** An immutable first version of a design record. A record with any issue is refused. */
export function createDesignRecordArtifact(name: string, actor: string | null, json: unknown) {
  const { record } = parseDesignRecord(json);
  if (!record) throw Error('design-record');
  return commitVersion(
    createArtifact<DesignRecord>('cad-design-record', name, record),
    actor,
    null,
  );
}

const sourceText =
  '先端の面に下向き500 Nの荷重をかける。最大変位は0.5 mm以下、降伏に対する安全率は2以上で、できるだけ軽くしたい。材料はA6061-T6相当（合成試験値）。';
const span = (part: string): [number, number] => {
  const start = [...sourceText.slice(0, sourceText.indexOf(part))].length;
  return [start, start + [...part].length];
};
const at = '2026-12-24T00:00:00.000Z';
// Width, thickness (mm), finest-level displacement (mm) and stress (MPa). Hand-made values.
const rows = [
  { id: 'G0', parent: null, values: [80, 5], displacement: 0.82, stress: 96 },
  { id: 'G1', parent: 'G0', values: [80, 7], displacement: 0.31, stress: 52 },
  { id: 'G2', parent: 'G1', values: [74, 6.5], displacement: 0.42, stress: 61 },
  { id: 'G3', parent: 'G2', values: [70, 6], displacement: 0.47, stress: 70 },
  { id: 'G4', parent: 'G3', values: [70, 4], displacement: null, stress: null },
] as const;
const reasons: Record<string, string> = {
  W: '質量を減らすため幅を詰める',
  T: '変位を抑えるため板厚を変える',
};

/**
 * The shared example records (execution-design.md §2.10) on the existing plate fixture: G0 unmet,
 * G1 passing, G2 passing and lightest, G3 held (stress not converged, no safety factor) and G4
 * with no shape. The values are made by hand, not solved.
 *
 * By default the evaluations are `synthetic`: display only, never recommended or adopted. With
 * `solved` they carry made-up run records in the shape of verified runs, so recommendation and
 * adoption can be exercised in tests without a kernel. Neither is evidence of a real analysis.
 */
export function designRecordFixtures(options: { solved?: boolean } = {}): {
  record: DesignRecord;
  resolved: ResolvedDesignInputs;
} {
  const { cad, doc } = simulationFixture();
  const preset = simulationMaterialPresets.find((m) => m.name === 'Aluminium 6061-T6')!;
  doc.materials = [{ id: 'a6061', ...preset }];
  doc.materialId = 'a6061';
  doc.source.contentHash = cadContentHash(cad);
  const load = doc.loads[0];
  if (load.kind !== 'force') throw Error('fixture');
  const base = { cad, analysis: doc, analysisId: 'analysis-plate', analysisVersion: 'v1' };
  let record: DesignRecord = {
    format: 'cad-design-record',
    schemaVersion: 1,
    units: 'mm-N-MPa-t-s',
    requirement: {
      id: 'REQ-plate-1',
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
          value: 2,
          unit: '1',
          span: span('安全率は2以上'),
        },
      ],
      loadCase: {
        id: 'LC-1',
        loads: [{ role: 'load-face', forceN: [0, 0, -500], span: span('下向き500 N') }],
        fixtures: [{ role: 'fixed-face', kind: 'fixed' }],
      },
      material: {
        name: 'A6061-T6（合成試験値）',
        youngsModulusMPa: preset.youngsModulus,
        poissonsRatio: preset.poissonsRatio,
        densityKgM3: 2700,
        yieldMPa: 275,
        strengthSource: '合成試験値（例題用。実材の保証値ではない）',
        conditions: '室温・静的荷重',
      },
      limits: { generations: 8, evaluations: 16, secondsPerEvaluation: 120 },
      open: [],
      confirmation: null,
    },
    base: {
      cad: {
        artifactId: doc.source.artifactId,
        versionId: doc.source.versionId,
        contentHash: doc.source.contentHash,
      },
      analysis: {
        artifactId: base.analysisId,
        versionId: base.analysisVersion,
        contentHash: simulationContentHash(doc),
      },
      studyId: doc.studies[0].id,
    },
    variables: [
      { parameterId: 'W', name: '幅', unit: 'mm', min: 70, max: 100, initial: 80 },
      { parameterId: 'T', name: '板厚', unit: 'mm', min: 4, max: 8, initial: 5 },
    ],
    protectedRefs: [
      { role: 'fixed-face', kind: 'face', ref: doc.constraints[0].targets[0].ref },
      { role: 'load-face', kind: 'face', ref: load.targets[0].ref },
    ],
    generations: [],
    decisions: [],
    rejectedProposals: [],
  };
  record = confirmDesignRequirement(record, null, at);
  const volumes = new Map<string, number>();
  const builds = {
    kernelBuild: 'fixture-kernel',
    mesherBuild: 'fixture-mesher',
    solverBuild: 'fixture-solver',
  };
  for (const row of rows) {
    const parent = record.generations.find((g) => g.id === row.parent);
    const shaped = row.displacement !== null;
    const generation: DesignGeneration = {
      id: row.id,
      parent: row.parent,
      origin: !parent ? 'initial' : row.id === 'G1' ? 'rule-proposal' : 'manual',
      values: [...row.values],
      changes: parent
        ? record.variables.flatMap((v, i) =>
            parent.values[i] === row.values[i]
              ? []
              : [
                  {
                    parameterId: v.parameterId,
                    from: parent.values[i],
                    to: row.values[i],
                    unit: 'mm' as const,
                    reason: reasons[v.parameterId],
                  },
                ],
          )
        : [],
      cadContentHash: '',
      geometry: shaped
        ? { status: 'ok', reasons: [], volumeMm3: null, kernelBuild: null, faces: [] }
        : {
            status: 'rejected',
            reasons: ['shape-not-made'],
            volumeMm3: null,
            kernelBuild: null,
            faces: [],
          },
      evaluations: [],
    };
    if (generation.origin === 'rule-proposal')
      generation.proposal = {
        unmet: ['C-disp'],
        rationale: '変位が上限を超えているので板厚を増やす',
        predicted: { 'max-displacement': 0.3 },
        proposer: 'fixture',
      };
    record.generations.push(generation);
    const made = designCandidate(record, base, row.id);
    if (!made.ok) throw Error(made.reason);
    const candidate = made.request;
    const inputHash = designInputHash(record, base, row.id)!;
    const held = row.id === 'G3';
    let run: SimulationRunRecord | undefined;
    if (shaped) {
      const [width, thickness] = row.values;
      // The plate less its Ø10 hole.
      generation.geometry.volumeMm3 = (width * 50 - Math.PI * 25) * thickness;
      generation.geometry.faces = record.protectedRefs.map(({ role }) => ({
        role,
        resolved: true,
      }));
      generation.cadContentHash = candidate.contentHash;
      volumes.set(candidate.contentHash, generation.geometry.volumeMm3);
      if (options.solved) {
        generation.geometry.kernelBuild = builds.kernelBuild;
        const levels = convergenceLevelSettings(candidate.analysis.mesh, 3);
        run = {
          id: `run-${row.id}`,
          studyId: record.base.studyId,
          inputs: {
            simulationHash: simulationInputHash(candidate.analysis),
            cadContentHash: candidate.contentHash,
            ...builds,
          },
          levels: levels.map(({ size }, i) => ({
            size,
            nodes: 1000 * (i + 1),
            elements: 4000 * (i + 1),
            metrics: {
              'max-displacement': row.displacement,
              // The held generation's stress is still moving between levels.
              'max-von-mises': row.stress * (held ? 1 - 0.1 * (levels.length - 1 - i) : 1),
              'reaction-force': 500,
            },
          })),
          checks: runCheckNames.map((name) => ({ name, pass: true, detail: 'fixture' })),
          status: held ? 'reference' : 'verified',
          reasons: held ? ['not-converged'] : [],
        };
      }
    }
    generation.evaluations.push(
      designEvaluation(record, generation, {
        id: `E-${row.id}-1`,
        requestId: 'fixture-request',
        at,
        provenance: options.solved ? 'solved' : 'synthetic',
        inputHash,
        status: !shaped ? 'geometry-rejected' : held ? 'held' : 'evaluated',
        reasons: !shaped ? ['shape-not-made'] : held ? ['not-converged'] : [],
        run,
        environment: run ? builds : null,
        displacement: row.displacement,
        vonMises: row.stress,
        stressConverged: !held,
        convergence: shaped
          ? [
              { metric: 'max-displacement', change: 0.004, tolerance: 0.02 },
              { metric: 'max-von-mises', change: held ? 0.1 : 0.006, tolerance: 0.02 },
            ]
          : [],
      }),
    );
  }
  return { record, resolved: { base, volumeOf: (hash) => volumes.get(hash), adopted: [] } };
}
