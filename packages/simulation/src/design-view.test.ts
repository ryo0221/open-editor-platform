import { describe, expect, it } from 'vitest';
import type { CadViewportView } from '@editor-platform/cad/viewport';
import {
  fitSharedSources,
  resizeSharedView,
  compareModes,
  sampleLocation,
  paneDisplay,
  fitMargin,
  fitSharedView,
  fromSharedView,
  keepAnswer,
  meshBounds,
  sameRequest,
  sameSharedView,
  sharedDeformationScale,
  sharedRange,
  sharedScalars,
  toSharedView,
  type PaneRequest,
} from './design-view';
import type { ResultSource } from './results';

const view: CadViewportView = {
  camera: { position: [100, -100, 80], target: [10, 20, 30], up: [0, 0, 1] },
  projection: { type: 'orthographic', spanMm: 200 },
};
/** One triangle with a displacement and a stress, enough for ranges and scales. */
function source(stress: number[], move: number): ResultSource {
  return {
    origin: 'synthetic',
    nodes: new Float64Array([0, 0, 0, 100, 0, 0, 0, 100, 0]),
    tets: new Uint32Array(),
    triangles: new Uint32Array([0, 1, 2]),
    displacement: new Float64Array([0, 0, 0, 0, 0, -move, 0, 0, 0]),
    scalars: [
      { id: 'von-mises', label: 'von Mises', unit: 'MPa', values: new Float64Array(stress) },
      {
        id: 'displacement',
        label: 'Displacement',
        unit: 'mm',
        values: new Float64Array([0, move, 0]),
      },
    ],
  };
}

describe('one camera for two panes', () => {
  it('gives the same px per mm to panes of different heights', () => {
    const shared = toSharedView(view, 400)!;
    expect(shared.pxPerMm).toBe(2);
    const tall = fromSharedView(shared, 400)!;
    const short = fromSharedView(shared, 250)!;
    expect(tall.projection).toEqual({ type: 'orthographic', spanMm: 200 });
    expect(short.projection).toEqual({ type: 'orthographic', spanMm: 125 });
    // The same 10 mm is the same 20 px in both.
    for (const [v, h] of [
      [tall, 400],
      [short, 250],
    ] as const)
      expect((10 * h) / (v.projection as { spanMm: number }).spanMm).toBe(20);
    expect(short.camera).toEqual(view.camera);
    expect(sameSharedView(toSharedView(short, 250), shared)).toBe(true);
    expect(sameSharedView(toSharedView(short, 400), shared)).toBe(false);
  });

  it('turns a perspective view into a parallel one at the depth of its target', () => {
    const distance = Math.hypot(90, 120, 50);
    const shared = toSharedView(
      { camera: view.camera, projection: { type: 'perspective', fovRad: Math.PI / 2 } },
      300,
    )!;
    expect(shared.pxPerMm).toBeCloseTo(300 / (2 * distance), 12);
    expect(fromSharedView(shared, 300)!.projection.type).toBe('orthographic');
  });

  it('keeps model coordinates across panes whose meshes have other origins', () => {
    const shared = toSharedView(view, 400, [5, 0, -2])!;
    expect(shared.target).toEqual([15, 20, 28]);
    const other = fromSharedView(shared, 400, [1, 1, 1])!;
    expect(other.camera.target).toEqual([14, 19, 27]);
    expect(other.camera.position).toEqual([104, -101, 77]);
  });

  it('has no view for a pane without a size', () => {
    expect(toSharedView(view, 0)).toBeUndefined();
    expect(fromSharedView(toSharedView(view, 400)!, 0)).toBeUndefined();
  });

  it('fits both shapes into the smaller pane once', () => {
    const a = meshBounds({ origin: [0, 0, 0], positions: new Float32Array([0, 0, 0, 80, 20, 5]) })!;
    const b = meshBounds({
      origin: [10, 0, 0],
      positions: new Float32Array([0, 0, 0, 90, 20, 7]),
    })!;
    expect(b).toEqual({ lo: [10, 0, 0], hi: [100, 20, 7] });
    const fit = fitSharedView(
      [a, b],
      [
        { widthPx: 600, heightPx: 400 },
        { widthPx: 320, heightPx: 240 },
      ],
    )!;
    expect(fit.target).toEqual([50, 10, 3.5]);
    const radius = Math.hypot(100, 20, 7) / 2;
    // #432: fitted as the box is seen from the corner, so the shapes fill the pane; every
    // corner of the box is still inside the smaller pane, with the margin around it.
    const sphere = fitSharedView([a, b], [{ widthPx: 320, heightPx: 240 }], 'sphere')!;
    expect(sphere.pxPerMm).toBeCloseTo(240 / (radius * 2.2), 12);
    expect(fit.pxPerMm).toBeGreaterThan(sphere.pxPerMm);
    const forward = fit.target.map((t, k) => t - fit.position[k]);
    const norm = (v: number[]) => v.map((x) => x / Math.hypot(...v));
    const cross = (p: number[], q: number[]) => [
      p[1] * q[2] - p[2] * q[1],
      p[2] * q[0] - p[0] * q[2],
      p[0] * q[1] - p[1] * q[0],
    ];
    const right = norm(cross(forward, fit.up));
    const top = norm(cross(right, forward));
    let [across, upward] = [0, 0];
    for (const x of [0, 100])
      for (const y of [0, 20])
        for (const z of [0, 7]) {
          const d = [x - 50, y - 10, z - 3.5];
          across = Math.max(across, Math.abs(d[0] * right[0] + d[1] * right[1] + d[2] * right[2]));
          upward = Math.max(upward, Math.abs(d[0] * top[0] + d[1] * top[1] + d[2] * top[2]));
        }
    expect(across * 2 * fit.pxPerMm).toBeLessThanOrEqual(320 / fitMargin + 1e-9);
    expect(upward * 2 * fit.pxPerMm).toBeLessThanOrEqual(240 / fitMargin + 1e-9);
    // One of the two sides is filled up to the margin.
    expect(
      Math.max((across * 2 * fit.pxPerMm) / 320, (upward * 2 * fit.pxPerMm) / 240),
    ).toBeCloseTo(1 / fitMargin, 9);
    expect(fitSharedView([undefined], [{ widthPx: 1, heightPx: 1 }])).toBeUndefined();
    expect(fitSharedView([a], [{ widthPx: 0, heightPx: 0 }])).toBeUndefined();
    expect(meshBounds({ origin: [0, 0, 0], positions: new Float32Array() })).toBeUndefined();
  });
});

describe('answers that are still wanted', () => {
  const store = {};
  const request: PaneRequest = {
    source: store,
    recordId: 'r',
    recordVersion: 'v1',
    generationId: 'G2',
    evaluationId: 'E-G2-1',
  };
  it('drops an answer for another generation, evaluation or version of the record', () => {
    expect(sameRequest(request, { ...request })).toBe(true);
    expect(sameRequest(request, { ...request, generationId: 'G1' })).toBe(false);
    expect(sameRequest(request, { ...request, evaluationId: 'E-G2-2' })).toBe(false);
    expect(sameRequest(request, { ...request, recordVersion: 'v2' })).toBe(false);
    expect(sameRequest(request, { ...request, recordId: 'other' })).toBe(false);
    expect(sameRequest(request, { ...request, source: {} })).toBe(false);
    expect(sameRequest(request, undefined)).toBe(false);
    expect(sameRequest(undefined, undefined)).toBe(false);
  });

  it('never draws a late answer of the earlier choice over the new one', () => {
    const g1: PaneRequest = { ...request, generationId: 'G1', evaluationId: 'E-G1-1' };
    // G2 is shown with its shape and fields; then the pane is switched to G1.
    let held = keepAnswer<string, string>(request, undefined, request, { shape: 'shape-G2' });
    held = keepAnswer(request, held, request, { fields: 'fields-G2' });
    expect(held).toEqual({ request, shape: 'shape-G2', fields: 'fields-G2' });
    // G2's slow answer arrives after the switch: nothing changes.
    expect(keepAnswer(g1, held, request, { fields: 'late-G2' })).toBe(held);
    // G1's first answer replaces everything held for G2: no G2 field under a G1 shape.
    const next = keepAnswer(g1, held, g1, { shape: 'shape-G1' });
    expect(next).toEqual({ request: g1, shape: 'shape-G1' });
    expect(keepAnswer(g1, next, request, { fields: 'late-G2' })).toBe(next);
    // The same generation evaluated again has another evaluation id: the old fields are late too.
    const again: PaneRequest = { ...request, evaluationId: 'E-G2-2' };
    expect(keepAnswer(again, held, request, { fields: 'old-mesh' })).toBe(held);
    expect(keepAnswer(again, held, again, { fields: 'new' })).toEqual({
      request: again,
      fields: 'new',
    });
  });
});

describe('one legend for two panes', () => {
  it('spans the range of both sides and has none without a field', () => {
    const a = source([10, 52, 30], 0.31);
    const b = source([5, 61, 20], 0.42);
    expect(sharedRange([a, b], 'von-mises')).toEqual([5, 61]);
    expect(sharedRange([a, undefined], 'von-mises')).toEqual([10, 52]);
    expect(sharedRange([undefined, undefined], 'von-mises')).toBeUndefined();
    expect(sharedRange([a, b], 'temperature')).toBeUndefined();
  });

  it('uses one deformation scale, that of the side that moves most', () => {
    const a = source([1, 2, 3], 0.31);
    const b = source([1, 2, 3], 0.62);
    const size = Math.hypot(100, 100);
    expect(sharedDeformationScale([a, b])).toBeCloseTo((0.1 * size) / 0.62, 9);
    expect(sharedDeformationScale([a, undefined])).toBeCloseTo((0.1 * size) / 0.31, 9);
    expect(sharedDeformationScale([undefined])).toBe(0);
  });

  it('offers only the fields both sides have in the same unit', () => {
    const a = source([1, 2, 3], 0.3);
    const b = source([1, 2, 3], 0.3);
    b.scalars[1].unit = 'm';
    expect(sharedScalars([a, b]).map((s) => s.id)).toEqual(['von-mises']);
    expect(sharedScalars([a, undefined]).map((s) => s.id)).toEqual(['von-mises', 'displacement']);
    expect(sharedScalars([])).toEqual([]);
  });
});

describe('what both panes show', () => {
  it('does not warp a gap, thickness or a displacement without paired vectors', () => {
    const a = source([1, 2, 3], 1);
    for (const id of ['gap', 'thickness'])
      a.scalars.push({ id, label: id, unit: 'mm', values: new Float64Array(3) });
    const modes = compareModes(sharedScalars([a, { ...a, displacement: undefined }]));
    expect(modes.every((m) => !m.deforms)).toBe(true);
    expect(
      compareModes(sharedScalars([a]))
        .filter((m) => m.deforms)
        .map((m) => m.id),
    ).toEqual(['displacement']);
  });
  it('always offers the shape, and moves the shape only for the deformation', () => {
    const a = source([1, 2, 3], 0.3);
    expect(compareModes(sharedScalars([a, a]))).toMatchObject([
      { id: 'shape', label: '形状', deforms: false },
      { id: 'von-mises', label: '応力（von Mises）', deforms: false, scalar: { unit: 'MPa' } },
      { id: 'displacement', label: '変形', deforms: true, scalar: { unit: 'mm' } },
    ]);
    // A real run has several stresses: each is named, none is one of three 「応力」.
    expect(
      compareModes([
        { id: 'von-mises', label: 'von Mises stress', unit: 'MPa' },
        { id: 'principal-1', label: 'Max principal stress', unit: 'MPa' },
        { id: 'displacement', label: 'Displacement', unit: 'mm', canDeform: true },
      ]).map((m) => m.label),
    ).toEqual(['形状', '応力（von Mises stress）', '応力（Max principal stress）', '変形']);
    // No field on either side, or other load conditions: the shape alone.
    expect(compareModes([]).map((m) => m.id)).toEqual(['shape']);
  });
});

describe('a record read again under the same ids', () => {
  const old: PaneRequest = {
    source: { name: 'before' },
    recordId: 'artifact-1',
    recordVersion: 'v1',
    generationId: 'G2',
    evaluationId: 'E-G2-1',
  };
  // The same Artifact, version, generation and evaluation ids, from the source made after it.
  const now: PaneRequest = { ...old, source: { name: 'after' } };

  it('does not keep the shape of the old source under the fields of the new one', () => {
    const held = keepAnswer<string, string>(old, undefined, old, { shape: 'old-shape' });
    // The new fields arrive first: the old shape goes, it is not completed by them.
    const next = keepAnswer(now, held, now, { fields: 'new-fields' });
    expect(next).toEqual({ request: now, fields: 'new-fields' });
    expect(sameRequest(held!.request, now)).toBe(false);
  });

  it('drops the answers of the old source when they arrive last', () => {
    let held = keepAnswer<string, string>(now, undefined, now, { fields: 'new-fields' });
    held = keepAnswer(now, held, now, { shape: 'new-shape' });
    const done = held;
    // In reverse order: the old source answers after the new one has finished.
    held = keepAnswer(now, held, old, { shape: 'old-shape' });
    held = keepAnswer(now, held, old, { fields: 'old-fields' });
    expect(held).toBe(done);
    expect(held).toEqual({ request: now, shape: 'new-shape', fields: 'new-fields' });
  });
});

describe('what one pane draws under the shared mode', () => {
  const [shapeMode, stress] = compareModes([{ id: 'von-mises', label: 'von Mises', unit: 'MPa' }]);
  const mesh = { mesh: true };
  const result = { result: true };

  it('shows both sides as their CAD shapes in shape mode', () => {
    expect(paneDisplay(shapeMode, mesh, result, false)).toEqual({ kind: 'shape' });
    expect(paneDisplay(stress, mesh, result, true)).toEqual({ kind: 'fields' });
  });

  it('draws the shape alone, with the reason, on the one side that has no result', () => {
    expect(paneDisplay(stress, mesh, { missing: 'no-fields' }, false)).toEqual({
      kind: 'shape',
      missingFields: 'no-fields',
    });
    // The other side is coloured as usual.
    expect(paneDisplay(stress, mesh, result, true)).toEqual({ kind: 'fields' });
  });

  it('keeps the reason when neither side has a result and only the shape can be chosen', () => {
    for (const side of [0, 1])
      expect(paneDisplay(shapeMode, mesh, { missing: 'no-fields' }, false), String(side)).toEqual({
        kind: 'shape',
        missingFields: 'no-fields',
      });
  });

  it('draws nothing for a generation with no shape, and says that once', () => {
    expect(
      paneDisplay(stress, { missing: 'shape-not-made' }, { missing: 'no-fields' }, false),
    ).toEqual({
      kind: 'none',
      missingShape: 'shape-not-made',
    });
    expect(paneDisplay(stress, undefined, undefined, false)).toEqual({ kind: 'none' });
  });
});

it('uses the complete P2 skin to distinguish interior peaks from exterior samples', () => {
  const a = source([1, 2, 3], 0);
  expect(sampleLocation(a, [0, 0, 0])).toBe('位置未確認');
  a.sampling = { frameId: 'example', location: 'element-side-p2' };
  expect(sampleLocation(a, [100, 0, 0])).toBe('表面');
  expect(sampleLocation(a, [0, 0, 2])).toBe('内部');
});

it('keeps a manual zoom and pose across aspect changes and split panes', () => {
  const model = source([1, 2, 3], 0);
  model.nodes[7] = 20;
  const a: [number, number] = [390, 550],
    b: [number, number] = [544, 270];
  const v = fitSharedSources([model], ...a, '上面')!;
  const moved = { ...v, pxPerMm: v.pxPerMm * 1.3 };
  const wide = resizeSharedView(moved, [model], a, b);
  expect(wide.pxPerMm).toBeCloseTo(fitSharedSources([model], ...b, '上面')!.pxPerMm * 1.3, 9);
  expect(wide.position).toEqual(v.position);
  expect(resizeSharedView(wide, [model], b, a).pxPerMm).toBeCloseTo(moved.pxPerMm, 9);
});
