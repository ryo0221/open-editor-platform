import { describe, expect, it } from 'vitest';
import {
  changedFaces,
  changeColors,
  changeMarks,
  faceKeyAt,
  faceShapes,
  pickedDimensions,
} from './design-change-faces';

type Point = [number, number, number];
/** A shape of flat quads, each one named face of two triangles. */
function shape(quads: { name: string[] | null; corners: [Point, Point, Point, Point] }[]) {
  const positions: number[] = [];
  const indices: number[] = [];
  const faceIds: number[] = [];
  const faceBase = 100;
  const faces = quads.map((q, i) => {
    const at = positions.length / 3;
    for (const p of q.corners) positions.push(...p);
    indices.push(at, at + 1, at + 2, at, at + 2, at + 3);
    faceIds.push(faceBase + 1 + i, faceBase + 1 + i);
    const centroid = [0, 1, 2].map((k) => q.corners.reduce((sum, p) => sum + p[k], 0) / 4) as Point;
    const side = (a: Point, b: Point) => Math.hypot(...a.map((x, k) => x - b[k]));
    return {
      name: q.name,
      centroid,
      area: side(q.corners[0], q.corners[1]) * side(q.corners[1], q.corners[2]),
    };
  });
  return {
    origin: [0, 0, 0] as Point,
    positions: new Float32Array(positions),
    indices: new Uint32Array(indices),
    faceIds: new Uint32Array(faceIds),
    faceBase,
    topology: { faces, edges: [], vertices: [] },
  };
}
/** A plate of width `w` and height `h` standing on z = 0: its top, its front and its right end. */
const plate = (w: number, h: number, extra: Parameters<typeof shape>[0] = []) =>
  shape([
    {
      name: ['top'],
      corners: [
        [0, 0, h],
        [w, 0, h],
        [w, 10, h],
        [0, 10, h],
      ],
    },
    {
      name: ['front'],
      corners: [
        [0, 0, 0],
        [w, 0, 0],
        [w, 0, h],
        [0, 0, h],
      ],
    },
    {
      name: ['end'],
      corners: [
        [w, 0, 0],
        [w, 10, 0],
        [w, 10, h],
        [w, 0, h],
      ],
    },
    {
      name: ['bottom'],
      corners: [
        [0, 0, 0],
        [0, 10, 0],
        [w, 10, 0],
        [w, 0, 0],
      ],
    },
    ...extra,
  ]);
const key = (name: string) => JSON.stringify([name]);

describe('the faces a changed dimension moved (#374)', () => {
  it('finds nothing between two evaluations of the same shape', () => {
    expect(changedFaces(plate(20, 4), plate(20, 4)).size).toBe(0);
    expect(faceShapes(plate(20, 4)).every((f) => f.plane)).toBe(true);
  });

  it('tells a face that moved from one that only ends elsewhere', () => {
    // Thicker: the top moves up; the front and the end stay in their planes and grow; the
    // bottom is as it was.
    const changed = changedFaces(plate(20, 4), plate(20, 6));
    expect(Object.fromEntries(changed)).toEqual({
      [key('top')]: 'reshaped',
      [key('front')]: 'trimmed',
      [key('end')]: 'trimmed',
    });
  });

  it('does not take the same centre and area for the same face: the border is compared too', () => {
    const top = (w: number, d: number) =>
      shape([
        {
          name: ['top'],
          corners: [
            [-w / 2, -d / 2, 4],
            [w / 2, -d / 2, 4],
            [w / 2, d / 2, 4],
            [-w / 2, d / 2, 4],
          ],
        },
      ]);
    // 4 × 1 and 2 × 2 about the same point, in the same plane: as large and centred alike.
    expect([...changedFaces(top(4, 1), top(2, 2)).values()]).toEqual(['trimmed']);
    expect(changedFaces(top(4, 1), top(4, 1)).size).toBe(0);
    // Turned about its centre from XY to XZ: as large and centred alike, in another plane.
    const turned = shape([
      {
        name: ['top'],
        corners: [
          [-1, 0, 3],
          [1, 0, 3],
          [1, 0, 5],
          [-1, 0, 5],
        ],
      },
    ]);
    expect([...changedFaces(top(2, 2), turned).values()]).toEqual(['reshaped']);
    // A face that is not flat, as large and centred alike with another border: nothing tells
    // that its surface stayed, so it is not called a change of the border only.
    const bent = (z: number) =>
      shape([
        {
          name: ['top'],
          corners: [
            [-1, -1, z],
            [1, -1, -z],
            [1, 1, z],
            [-1, 1, -z],
          ],
        },
      ]);
    expect([...changedFaces(bent(0.5), bent(-0.5)).values()]).toEqual(['reshaped']);
    expect(changedFaces(bent(0.5), bent(0.5)).size).toBe(0);
    // A face that is not flat may change inside a border that stays, as large and centred as
    // before: a tent over one square rim, its top up or down.
    const tent = (h: number) => ({
      origin: [0, 0, 0] as Point,
      positions: new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0, 0, 0, h]),
      indices: new Uint32Array([0, 1, 4, 1, 2, 4, 2, 3, 4, 3, 0, 4]),
      faceIds: new Uint32Array([101, 101, 101, 101]),
      faceBase: 100,
      topology: {
        faces: [{ name: ['top'], centroid: [0, 0, 0] as Point, area: 5 }],
        edges: [],
        vertices: [],
      },
    });
    expect([...changedFaces(tent(1), tent(-1)).values()]).toEqual(['reshaped']);
    expect(changedFaces(tent(1), tent(1)).size).toBe(0);
    // The border is the outline, not the side two triangles of the face share.
    expect(faceShapes(top(4, 1))[0].border).toHaveLength(4);
  });

  it('counts a face that is on one side only as changed, and passes faces without a name', () => {
    const rib = {
      name: ['tool:rib', 'side'],
      corners: [
        [5, 0, 4],
        [8, 0, 4],
        [8, 0, 9],
        [5, 0, 9],
      ],
    };
    const nameless = {
      name: null,
      corners: [
        [0, 0, 0],
        [0, 1, 0],
        [0, 1, 1],
        [0, 0, 1],
      ],
    };
    const changed = changedFaces(
      plate(20, 4, [nameless as never]),
      plate(20, 4, [rib as never, nameless as never]),
    );
    expect(Object.fromEntries(changed)).toEqual({
      [JSON.stringify(['tool:rib', 'side'])]: 'reshaped',
    });
  });

  it('compares faces that share a name as a group', () => {
    const half = (x: number, name = ['top']) => ({
      name,
      corners: [
        [x, 0, 4],
        [x + 5, 0, 4],
        [x + 5, 10, 4],
        [x, 10, 4],
      ] as never,
    });
    const two = shape([half(0), half(10)]);
    expect(changedFaces(two, shape([half(10), half(0)])).size).toBe(0);
    // One of the two moved along its plane; a third one makes it another split.
    expect(changedFaces(two, shape([half(0), half(12)])).get(key('top'))).toBe('trimmed');
    expect(changedFaces(two, shape([half(0), half(10), half(20)])).get(key('top'))).toBe(
      'reshaped',
    );
  });

  it('keeps a dimension that could not be compared as unknown, whatever else moved the face', () => {
    const t = new Map([['wall', 'reshaped' as const]]);
    const r = new Map([['wall', 'trimmed' as const]]);
    // The rib's comparison failed: it has no faces to read.
    const moved = (id: string) => ({ t, r })[id as 't' | 'r'];
    // Another dimension moved the face: it is found, and the failed one is still unknown.
    expect(pickedDimensions(['r', 'rib', 't'], moved, 'wall')).toEqual({
      ids: ['r', 't'],
      first: 't',
      unknown: ['rib'],
      none: false,
    });
    // No compared dimension moved the face: with one unknown, it is not said to be unchanged.
    expect(pickedDimensions(['r', 'rib', 't'], moved, 'floor')).toMatchObject({
      ids: [],
      unknown: ['rib'],
      none: false,
    });
    // Only when every dimension was compared is a face said to be unchanged.
    expect(pickedDimensions(['r', 't'], moved, 'floor')).toMatchObject({ unknown: [], none: true });
    expect(pickedDimensions(['r', 't'], moved, undefined)).toMatchObject({ ids: [], none: true });
  });

  it('marks the changed names on a shape, and reads a picked face back to its name', () => {
    const after = plate(20, 6);
    const changed = changedFaces(plate(20, 4), after);
    expect(changeMarks(after, changed)).toEqual([
      { face: 0, color: changeColors.reshaped },
      { face: 1, color: changeColors.trimmed },
      { face: 2, color: changeColors.trimmed },
    ]);
    expect(faceKeyAt(after, 0)).toBe(key('top'));
    expect(faceKeyAt(after, 99)).toBeUndefined();
  });
});
