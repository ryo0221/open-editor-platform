import { describe, expect, it } from 'vitest';
import {
  applyCadOperation,
  cadContentHash,
  type CadEvaluation,
  type CadTopologyTable,
} from '@editor-platform/cad-core';
import {
  bracketDesignFixture,
  lBracket,
  confirmDesignRequirement,
  designConditionsIssue,
  designPlan,
  inspectDesignGeometry,
  optimizationCandidate,
  parseDesignRecord,
  validateSimulation,
  checkSimulationSource,
} from './index';

const { record } = bracketDesignFixture();
/** The pick table of a bracket of thickness `t`, as far as the protected faces go. */
function table(t = 4): CadTopologyTable {
  const { length, width, height, holeDiameter: d, holeX, holeY } = lBracket;
  const circle = Math.PI * d;
  const faces: CadTopologyTable['faces'] = [
    {
      name: ['side:v:bottom'],
      centroid: [29.5, 20, 0],
      area: length * width - (Math.PI * d * d) / 2,
    },
    { name: ['side:v:top'], centroid: [33, 20, t], area: 2000 },
    {
      name: ['tool:hole-1-body-placement', 'side'],
      centroid: [holeX, holeY[0], t / 2],
      area: circle * t,
    },
    {
      name: ['tool:hole-2-body-placement', 'side'],
      centroid: [holeX, holeY[1], t / 2],
      area: circle * t,
    },
    { name: ['side:v:load'], centroid: [t / 2, 20, height], area: t * width },
  ];
  const rim = (face: number, other: number, y: number, z: number) => ({
    faces: [other, face],
    vertices: [],
    centroid: [holeX, y, z] as [number, number, number],
    length: circle,
  });
  const seam = (face: number, y: number) => ({
    faces: [face],
    vertices: [],
    centroid: [holeX + d / 2, y, t / 2] as [number, number, number],
    length: t,
  });
  return {
    faces,
    edges: [
      rim(2, 1, holeY[0], t),
      seam(2, holeY[0]),
      rim(2, 0, holeY[0], 0),
      rim(3, 1, holeY[1], t),
      seam(3, holeY[1]),
      rim(3, 0, holeY[1], 0),
    ],
    vertices: [],
  };
}
const solid = (volumeMm3 = 17621, more = {}): CadEvaluation => ({
  status: 'ok',
  contentHash: 'candidate',
  buildHash: 'kernel-build',
  geometryDigest: 'digest',
  bodies: {
    bracket: {
      kind: 'solid',
      volumeMm3,
      areaMm2: 1,
      bounds: [
        [0, 0, 0],
        [60, 40, 50],
      ],
      ...more,
    },
  },
});
const inspect = (
  change: (t: CadTopologyTable) => void = () => {},
  evaluation = solid(),
  reload: (t: CadTopologyTable) => void = () => {},
) => {
  const topology = table();
  change(topology);
  const reloaded = structuredClone(topology);
  reload(reloaded);
  return inspectDesignGeometry(record, { evaluation, bodyId: 'bracket', topology, reloaded });
};

describe('the bracket example', () => {
  it('is a valid analysis of the bracket whose conditions are the requirement’s', () => {
    const { record, base } = bracketDesignFixture();
    expect(parseDesignRecord(JSON.parse(JSON.stringify(record))).issues).toEqual([]);
    expect(validateSimulation(base.analysis)).toEqual([]);
    expect(checkSimulationSource(base.analysis, base.cad)).toEqual([]);
    expect(designConditionsIssue(record, base)).toBeUndefined();
    expect(record.variables).toEqual([
      { parameterId: 't', name: '板厚', unit: 'mm', min: 3, max: 10, initial: 4 },
      { parameterId: 'rib', name: 'リブ厚', unit: 'mm', min: 2, max: 10, initial: 3 },
      { parameterId: 'r', name: '隅R', unit: 'mm', min: 1, max: 8, initial: 2 },
    ]);
    expect(record.protectedRefs.map((p) => p.role)).toEqual([
      'mount-face',
      'hole-1',
      'hole-2',
      'load-face',
    ]);
    expect(confirmDesignRequirement(record, null, '2026-12-24T00:00:00Z').requirement.open).toEqual(
      [],
    );
  });

  it('makes candidates inside the ranges only, and none moves a fixed size', () => {
    const { record, base } = bracketDesignFixture();
    const plan = designPlan(record);
    const fixed = (cad: typeof base.cad) =>
      JSON.stringify(cad.features.filter((f) => f.type === 'cylinder').map((f) => f.args));
    for (const values of [
      [3, 2, 1],
      [6.5, 6, 4.5],
      [10, 10, 8],
    ]) {
      const candidate = optimizationCandidate(plan, base, values);
      expect(candidate.cad.parameters.map((p) => p.value)).toEqual(values);
      expect(candidate.contentHash).toBe(
        cadContentHash(
          applyCadOperation(base.cad, {
            type: 'setDimensions',
            dimensions: values.map((value, i) => ({
              parameterId:
                plan.search.kind === 'pattern' ? plan.search.variables[i]!.parameterId : '',
              value,
            })),
          }),
        ),
      );
      // The holes are literal positions: no design variable reaches them.
      expect(fixed(candidate.cad)).toBe(fixed(base.cad));
    }
    for (const values of [
      [2.9, 3, 2],
      [4, 10.1, 2],
      [4, 3, 0.5],
      [4, 3],
    ])
      expect(() => optimizationCandidate(plan, base, values)).toThrow('optimization-range');
    const cm = structuredClone(record);
    (cm.variables[0] as { unit: string }).unit = 'cm';
    expect(parseDesignRecord(cm).issues.map((i) => i.code)).toEqual(['value']);
  });
});

describe('inspecting a candidate’s shape', () => {
  it('accepts a closed solid with every protected face found again', () => {
    expect(inspect()).toEqual({
      status: 'ok',
      reasons: [],
      volumeMm3: 17621,
      kernelBuild: 'kernel-build',
      faces: ['mount-face', 'hole-1', 'hole-2', 'load-face'].map((role) => ({
        role,
        resolved: true,
      })),
    });
  });

  it('rejects a shape the kernel did not make, or that is not one closed solid', () => {
    const failed = inspect(() => {}, {
      status: 'error',
      contentHash: 'candidate',
      code: 'fillet-failed',
      retryable: false,
    });
    expect(failed).toMatchObject({
      status: 'rejected',
      reasons: ['kernel-failed'],
      volumeMm3: null,
    });
    expect(failed.faces.every((f) => !f.resolved)).toBe(true);
    // A substitute kernel build's result is for display only: not a shape to measure.
    expect(inspect(() => {}, { ...solid(), reference: true } as CadEvaluation)).toMatchObject({
      status: 'rejected',
      reasons: ['kernel-failed'],
      volumeMm3: null,
      kernelBuild: null,
    });
    expect(inspect(() => {}, solid(0)).reasons).toEqual(['not-closed']);
    expect(inspect(() => {}, solid(17621, { solids: 2 })).reasons).toEqual(['not-single-solid']);
    const sheet = solid();
    if (sheet.status === 'ok')
      sheet.bodies.bracket = {
        kind: 'sheet',
        areaMm2: 1,
        bounds: [
          [0, 0, 0],
          [1, 1, 1],
        ],
        freeEdges: 4,
        freeEdgeLengthMm: 4,
      };
    expect(inspect(() => {}, sheet).reasons).toEqual(['not-closed']);
    expect(inspect(() => {}, { ...solid(), bodies: {} } as CadEvaluation).reasons).toEqual([
      'not-closed',
    ]);
  });

  it('rejects a missing or ambiguous protected face', () => {
    expect(inspect((t) => (t.faces[4]!.name = ['other'])).reasons).toEqual(['face-missing']);
    expect(inspect((t) => (t.faces[2]!.name = ['other'])).reasons).toEqual(['hole-missing']);
    const split = inspect((t) => t.faces.push({ ...t.faces[0]!, centroid: [50, 20, 0] }));
    expect(split.reasons).toEqual(['face-ambiguous']);
    expect(split.faces).toEqual([
      { role: 'mount-face', resolved: false },
      { role: 'hole-1', resolved: true },
      { role: 'hole-2', resolved: true },
      { role: 'load-face', resolved: true },
    ]);
    expect(split.volumeMm3).toBeNull();
  });

  it('rejects a hole that moved, changed size or was cut into', () => {
    const moved = inspect((t) => {
      for (const e of t.edges.slice(0, 3)) e.centroid[0] += 0.01;
    });
    expect(moved.reasons).toEqual(['hole-moved']);
    const wider = inspect((t) => {
      for (const e of [t.edges[0]!, t.edges[2]!]) e.length = Math.PI * 8;
      t.faces[2]!.area = Math.PI * 8 * 4;
    });
    expect(wider.reasons).toEqual(['hole-moved']);
    // A rib over the hole: its upper rim is no whole circle any more.
    const cut = inspect((t) => {
      t.edges[0]!.length = 12.5;
      t.edges.push({ faces: [1, 2], vertices: [], centroid: [45, 12, 4], length: 1.5 });
    });
    expect(cut.reasons).toEqual(['protected-changed']);
    expect(inspect((t) => (t.faces[2]!.area *= 1.1)).reasons).toEqual(['protected-changed']);
    // A blind bore: the hole opens on the top face but ends on a floor inside the plate.
    const blind = inspect((t) => {
      t.faces.push({
        name: ['tool:hole-1-body-placement', 'bottom'],
        centroid: [45, 10, 1],
        area: 38.48,
      });
      t.edges[2]!.faces = [5, 2];
      t.edges[2]!.centroid[2] = 1;
      t.faces[2]!.area = Math.PI * 7 * 3;
    });
    expect(blind.reasons).toEqual(['protected-changed']);
    expect(blind.faces[1]).toEqual({ role: 'hole-1', resolved: false });
    // The mount face lost area to something else.
    expect(inspect((t) => (t.faces[0]!.area -= 40)).reasons).toEqual(['protected-changed']);
  });

  it('rejects a face the saved candidate does not give back the same', () => {
    expect(
      inspect(
        () => {},
        solid(),
        (t) => (t.faces[4]!.centroid[0] += 0.01),
      ).reasons,
    ).toEqual(['face-unstable']);
    expect(
      inspect(
        () => {},
        solid(),
        (t) => (t.faces[4]!.name = ['other']),
      ).reasons,
    ).toEqual(['face-unstable']);
    expect(
      inspect(
        () => {},
        solid(),
        (t) => t.faces.push({ ...t.faces[0]! }),
      ).reasons,
    ).toEqual(['face-unstable']);
    const none = inspectDesignGeometry(record, {
      evaluation: solid(),
      bodyId: 'bracket',
      topology: table(),
      reloaded: undefined,
    });
    expect(none.status).toBe('rejected');
    expect(none.reasons).toEqual(['face-unstable']);
  });
});
