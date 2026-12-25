import {
  applyCadOperation,
  f01Empty,
  identityQuaternion,
  mm,
  position,
  type CadDocument,
  type CadFeature,
  type CadNewBody,
  type CadTopologyRef,
  type Length,
} from '@editor-platform/cad-core';

/** The fixed sizes of the L bracket (mm). None of them reads a design variable. */
export const lBracket = Object.freeze({
  length: 60,
  width: 40,
  height: 50,
  ribLeg: 25,
  holeDiameter: 7,
  holeX: 45,
  holeY: [10, 30] as readonly [number, number],
  densityKgM3: 2700,
  variables: Object.freeze([
    Object.freeze({ parameterId: 't', name: '板厚', unit: 'mm', min: 3, max: 10, initial: 4 }),
    Object.freeze({ parameterId: 'rib', name: 'リブ厚', unit: 'mm', min: 2, max: 10, initial: 3 }),
    Object.freeze({ parameterId: 'r', name: '隅R', unit: 'mm', min: 1, max: 8, initial: 2 }),
  ] as const),
});
export interface LBracketOptions {
  /** Plate thickness, rib thickness and inside corner radius (mm). */
  t?: number;
  rib?: number;
  r?: number;
  /** Counter-examples only: the holes' centres (default `lBracket.holeX`, `lBracket.holeY`). */
  holeX?: number;
  holeY?: readonly [number, number];
  /** Counter-example only: a slot across the base's bottom, which splits the mount face in two. */
  slot?: boolean;
}

const grey = { color: '#9aa4b1', opacity: 1 };
const body = (id: string, sourceFeatureId: string): CadNewBody => ({
  id,
  name: id,
  sourceFeatureId,
  placementFeatureId: `${id}-placement`,
  appearance: grey,
});
const of = (parameterId: string, scale = 1, offsetMm = 0): Length =>
  scale === 1 && offsetMm === 0 ? { parameterId } : { affine: { parameterId, scale, offsetMm } };

/**
 * The example part of the autonomous design demo (docs/autonomous-design/execution-design.md
 * §4.1): an L bracket, one body `bracket`. A 60 × 40 base plate of thickness `t` with two Ø7
 * holes, a wall of thickness `t` up to 50 mm at x = 0 (base and wall are one extruded L outline), an inside corner fillet `r` and one
 * triangular rib of thickness `rib` in the middle of the width. Made with existing operations
 * only: boxes, an extruded triangle, Booleans and a fillet. z is up; the base lies on z = 0.
 */
export function lBracketCad(options: LBracketOptions = {}): CadDocument {
  const { length, width, height, ribLeg, holeDiameter } = lBracket;
  const [t, rib, r] = lBracket.variables.map((v) => options[v.parameterId] ?? v.initial);
  const hole = (id: string, y: number): CadFeature => ({
    id,
    name: id,
    type: 'cylinder',
    inputFeatureIds: [],
    args: {
      radius: mm(holeDiameter / 2),
      height: of('t', 1, 2),
      origin: position(options.holeX ?? lBracket.holeX, y, -1),
      orientation: identityQuaternion(),
    },
  });
  let doc = applyCadOperation(f01Empty(), {
    type: 'insertFeatures',
    parameters: [
      { id: 't', name: '板厚', type: 'length', value: t! },
      { id: 'rib', name: 'リブ厚', type: 'length', value: rib! },
      { id: 'r', name: '隅R', type: 'length', value: r! },
    ],
    profiles: [
      {
        id: 'l-profile',
        name: 'L outline',
        // u = x, v = z; the extrusion runs along −y from y = width. One outline for the base and
        // the wall: each side of the bracket is then one flat face, and the corner fillet ends
        // inside it. (Two joined boxes leave a seam there, tangent to the fillet: a face with a
        // zero angle, which no mesh fills with well-shaped elements.)
        plane: {
          origin: [mm(0), mm(width), mm(0)],
          orientation: [Math.SQRT1_2, 0, 0, Math.SQRT1_2],
        },
        shape: {
          type: 'polyline',
          vertices: [
            { id: 'bottom', u: mm(0), v: mm(0) },
            { id: 'end', u: mm(length), v: mm(0) },
            { id: 'top', u: mm(length), v: of('t') },
            { id: 'inside', u: of('t'), v: of('t') },
            { id: 'load', u: of('t'), v: mm(height) },
            { id: 'back', u: mm(0), v: mm(height) },
          ],
        },
      },
      {
        id: 'rib-profile',
        name: 'Rib outline',
        // u = x, v = z; the extrusion runs along −y from the far side of the rib.
        plane: {
          origin: [mm(0), of('rib', 0.5, width / 2), mm(0)],
          orientation: [Math.SQRT1_2, 0, 0, Math.SQRT1_2],
        },
        shape: {
          type: 'polyline',
          vertices: [
            { id: 'rib-corner', u: of('t'), v: of('t') },
            { id: 'rib-foot', u: of('t', 1, ribLeg), v: of('t') },
            { id: 'rib-top', u: of('t'), v: of('t', 1, ribLeg) },
          ],
        },
      },
    ],
    features: [
      {
        id: 'base',
        name: 'Base and wall',
        type: 'extrude',
        inputFeatureIds: [],
        args: { profileId: 'l-profile', distance: mm(width), direction: 1 },
      },
      {
        id: 'rib-extrude',
        name: 'Rib',
        type: 'extrude',
        inputFeatureIds: [],
        args: { profileId: 'rib-profile', distance: of('rib'), direction: 1 },
      },
      hole('hole-1', (options.holeY ?? lBracket.holeY)[0]),
      hole('hole-2', (options.holeY ?? lBracket.holeY)[1]),
    ],
    bodies: [
      body('bracket', 'base'),
      body('rib-body', 'rib-extrude'),
      body('hole-1-body', 'hole-1'),
      body('hole-2-body', 'hole-2'),
    ],
  });
  doc = applyCadOperation(doc, {
    type: 'detailBody',
    bodyId: 'bracket',
    placementFeatureId: 'corner-placement',
    feature: {
      id: 'corner',
      name: 'Inside corner',
      type: 'fillet',
      inputFeatureIds: ['bracket-placement'],
      args: { radius: of('r'), edges: [lBracketCornerEdge(t!)] },
    },
  });
  doc = applyCadOperation(doc, {
    type: 'booleanBodies',
    targetId: 'bracket',
    toolId: 'rib-body',
    mode: 'union',
    booleanFeatureId: 'join-rib',
    placementFeatureId: 'join-rib-placement',
  });
  doc = applyCadOperation(doc, {
    type: 'booleanBodies',
    targetId: 'bracket',
    toolIds: ['hole-1-body', 'hole-2-body'],
    mode: 'cut',
    booleanFeatureId: 'holes',
    placementFeatureId: 'holes-placement',
  });
  if (!options.slot) return doc;
  doc = applyCadOperation(doc, {
    type: 'insertFeatures',
    features: [
      {
        id: 'slot',
        name: 'Slot',
        type: 'box',
        inputFeatureIds: [],
        args: {
          size: [mm(4), mm(width + 2), mm(1)],
          origin: position(30, -1, 0),
          orientation: identityQuaternion(),
        },
      },
    ],
    bodies: [body('slot-body', 'slot')],
  });
  return applyCadOperation(doc, {
    type: 'booleanBodies',
    targetId: 'bracket',
    toolId: 'slot-body',
    mode: 'cut',
    booleanFeatureId: 'cut-slot',
    placementFeatureId: 'cut-slot-placement',
  });
}
/** The face of the L outline that starts at this vertex (`bottom` is the mount face, z = 0). */
export const lBracketFace = (vertex: 'bottom' | 'end' | 'top' | 'inside' | 'load' | 'back') =>
  [`side:v:${vertex}`] as [string];
/** The inside corner between the base's top and the wall's inner face, before the rib. */
export const lBracketCornerEdge = (t: number): CadTopologyRef => ({
  kind: 'edge',
  featureId: 'bracket-placement',
  name: [lBracketFace('inside'), lBracketFace('top')],
  hint: { centroid: [t, lBracket.width / 2, t], size: lBracket.width },
});
