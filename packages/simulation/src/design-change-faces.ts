/**
 * Which faces of a shape a changed dimension moved (#374). Nothing here knows a part: two shapes
 * made from the same CAD definition, one with the dimension as it was and one with only that
 * dimension changed, are compared face by face under their persistent names. A face whose
 * surface moved, or that is there on one side only, is `reshaped`; a face that lies where it
 * lay and only ends elsewhere (its neighbour moved) is `trimmed`. Pure.
 */
import { faceNameKey } from '@editor-platform/cad-core';
import type { CadMesh } from '@editor-platform/cad-kernel-occt';
import type { SimulationViewMark } from './viewport';

export type FaceChange = 'reshaped' | 'trimmed';
type FaceMesh = Pick<
  CadMesh,
  'origin' | 'positions' | 'indices' | 'faceIds' | 'faceBase' | 'topology'
>;

/** Lengths in mm: far above what two evaluations of an unchanged face differ by. */
const lengthTolerance = 1e-4;
const areaTolerance = 1e-6;
const normalTolerance = 1e-5;

interface FaceShape {
  key: string;
  centroid: readonly number[];
  area: number;
  /** The plane of a flat face: unit normal and distance from the origin. */
  plane?: { normal: [number, number, number]; offset: number };
}
/** Every named face of a display mesh: where the kernel says it is, and its plane if it is flat. */
export function faceShapes(mesh: FaceMesh): FaceShape[] {
  const faces = mesh.topology.faces;
  const planes: ({ normal: [number, number, number]; offset: number } | null | undefined)[] =
    faces.map(() => undefined);
  const point = (node: number, k: number) => mesh.positions[node * 3 + k] + mesh.origin[k];
  for (let t = 0; t < mesh.faceIds.length; t++) {
    const face = mesh.faceIds[t] - mesh.faceBase - 1;
    if (face < 0 || face >= faces.length || planes[face] === null) continue;
    const [a, b, c] = [mesh.indices[t * 3], mesh.indices[t * 3 + 1], mesh.indices[t * 3 + 2]];
    const u = [0, 1, 2].map((k) => point(b, k) - point(a, k));
    const v = [0, 1, 2].map((k) => point(c, k) - point(a, k));
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const length = Math.hypot(n[0], n[1], n[2]);
    // A sliver has no direction to read: it says nothing about the face.
    if (!(length > 1e-12)) continue;
    const normal = n.map((x) => x / length) as [number, number, number];
    const offset = normal[0] * point(a, 0) + normal[1] * point(a, 1) + normal[2] * point(a, 2);
    const held = planes[face];
    if (!held) planes[face] = { normal, offset };
    else if (
      Math.hypot(...normal.map((x, k) => x - held.normal[k])) > normalTolerance ||
      Math.abs(offset - held.offset) > lengthTolerance
    )
      planes[face] = null;
  }
  return faces.flatMap((face, i) =>
    face.name
      ? [
          {
            key: faceNameKey(face.name),
            centroid: face.centroid,
            area: face.area,
            ...(planes[i] ? { plane: planes[i]! } : {}),
          },
        ]
      : [],
  );
}

const samePlace = (a: FaceShape, b: FaceShape) =>
  Math.hypot(...a.centroid.map((x, k) => x - b.centroid[k])) <= lengthTolerance &&
  Math.abs(a.area - b.area) <= areaTolerance * Math.max(1, a.area, b.area);
const samePlane = (a: FaceShape, b: FaceShape) =>
  !!a.plane &&
  !!b.plane &&
  Math.hypot(...a.plane.normal.map((x, k) => x - b.plane!.normal[k])) <= normalTolerance &&
  Math.abs(a.plane.offset - b.plane.offset) <= lengthTolerance;

/**
 * The faces that differ between two shapes of one CAD definition, by name. Faces that share a
 * name (a face the model split) are compared as a group: one that does not fit makes the group
 * differ.
 */
export function changedFaces(before: FaceMesh, after: FaceMesh): Map<string, FaceChange> {
  const group = (shapes: FaceShape[]) => {
    const by = new Map<string, FaceShape[]>();
    for (const s of shapes) by.set(s.key, [...(by.get(s.key) ?? []), s]);
    return by;
  };
  const was = group(faceShapes(before));
  const is = group(faceShapes(after));
  const changed = new Map<string, FaceChange>();
  for (const key of new Set([...was.keys(), ...is.keys()])) {
    const a = was.get(key);
    const b = is.get(key);
    // There on one side only, or split otherwise: another face, not the same one elsewhere.
    if (!a || !b || a.length !== b.length) {
      changed.set(key, 'reshaped');
      continue;
    }
    const left = [...b];
    let worst: FaceChange | undefined;
    for (const face of a) {
      const same = left.findIndex((x) => samePlace(face, x));
      if (same >= 0) {
        left.splice(same, 1);
        continue;
      }
      const flat = left.findIndex((x) => samePlane(face, x));
      if (flat >= 0) {
        left.splice(flat, 1);
        worst ??= 'trimmed';
      } else worst = 'reshaped';
    }
    if (worst) changed.set(key, worst);
  }
  return changed;
}

export const changeColors: Record<FaceChange, string> = {
  reshaped: '#f97316',
  trimmed: '#fde68a',
};
/** The marks of the changed faces on one shape: its faces that carry a changed name. */
export function changeMarks(
  mesh: Pick<CadMesh, 'topology'>,
  changed: ReadonlyMap<string, FaceChange>,
): SimulationViewMark[] {
  return mesh.topology.faces.flatMap((face, i) => {
    const kind = face.name ? changed.get(faceNameKey(face.name)) : undefined;
    return kind ? [{ face: i, color: changeColors[kind] }] : [];
  });
}
/** The name key of one face of a shape, by its index on the topology table. */
export const faceKeyAt = (mesh: Pick<CadMesh, 'topology'>, face: number) => {
  const name = mesh.topology.faces[face]?.name;
  return name ? faceNameKey(name) : undefined;
};
