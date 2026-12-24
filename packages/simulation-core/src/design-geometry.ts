import {
  resolveTopologyRef,
  type CadEvaluation,
  type CadTopologyTable,
} from '@editor-platform/cad-core';
import type { DesignGeneration, DesignRecord, ProtectedRef } from './design-record';

/** Why a candidate's shape is not analysed (docs/autonomous-design/execution-design.md §4.2). */
export type DesignGeometryReason =
  | 'kernel-failed'
  | 'not-closed'
  | 'not-single-solid'
  | 'face-missing'
  | 'face-ambiguous'
  | 'hole-missing'
  | 'hole-moved'
  | 'protected-changed'
  | 'face-unstable';
export interface DesignGeometryInput {
  /** The Host's kernel evaluation of the candidate CAD. */
  evaluation: CadEvaluation;
  /** The analysed body and its pick table from that evaluation. */
  bodyId: string;
  topology: CadTopologyTable | undefined;
  /** The same body's table after the candidate was saved, read back and evaluated again. */
  reloaded: CadTopologyTable | undefined;
}

const positionMm = 1e-4;
const close = (a: number, b: number) =>
  Math.abs(a - b) <= 1e-6 * Math.max(Math.abs(a), Math.abs(b));
const minus = (a: number[], b: number[]) => a.map((x, i) => x - b[i]!);
const dot = (a: number[], b: number[]) => a.reduce((n, x, i) => n + x * b[i]!, 0);

// A through hole is one cylindrical face between two whole circles, open at both. Anything that
// cuts into it (a rib over the hole, a fillet through its rim) leaves other edges, or rims that
// are no circle.
function holeReason(
  table: CadTopologyTable,
  index: number,
  expect: NonNullable<ProtectedRef['expect']>,
): DesignGeometryReason | undefined {
  const circle = Math.PI * expect.holeDiameterMm!;
  const edges = table.edges.filter((e) => e.faces.includes(index));
  const rims = edges.filter((e) => new Set(e.faces).size === 2);
  if (rims.length !== 2 || edges.length > 3) return 'protected-changed';
  const [a, b] = rims as [(typeof rims)[number], (typeof rims)[number]];
  // Each rim opens onto a different face that goes on past it. The floor of a blind bore is a
  // face with the rim as its only edge: such a hole no longer passes through.
  const beyond = rims.map((rim) => rim.faces.find((f) => f !== index)!);
  if (
    beyond[0] === beyond[1] ||
    beyond.some((f) => table.edges.filter((e) => e.faces.includes(f)).length < 2)
  )
    return 'protected-changed';
  if (Math.abs(a.length - circle) > positionMm || Math.abs(b.length - circle) > positionMm)
    return close(a.length, b.length) ? 'hole-moved' : 'protected-changed';
  const axis = minus(b.centroid, a.centroid);
  const depth = Math.hypot(...axis);
  if (!(depth > 0) || !close(table.faces[index]!.area, circle * depth)) return 'protected-changed';
  if (expect.centreMm) {
    const from = minus(expect.centreMm, a.centroid);
    const along = dot(from, axis) / depth;
    if (Math.sqrt(Math.max(0, dot(from, from) - along * along)) > positionMm) return 'hole-moved';
  }
  return undefined;
}

/**
 * The `geometry` of a generation from the Host's kernel results. The shape stands when the
 * kernel made one closed solid and every protected face is found again, alone, as it has to be,
 * and the same after a save and reload. With any reason the candidate is rejected: it is not
 * analysed and has no volume to take a mass from.
 */
export function inspectDesignGeometry(
  record: Pick<DesignRecord, 'protectedRefs'>,
  input: DesignGeometryInput,
): DesignGeneration['geometry'] {
  const { evaluation, topology, reloaded } = input;
  const reasons = new Set<DesignGeometryReason>();
  const faces = record.protectedRefs.map(({ role }) => ({ role, resolved: false }));
  // A substitute build's evaluation is for display only: nothing is measured on it.
  const made = evaluation.status === 'ok' && !evaluation.reference;
  const body = made ? evaluation.bodies[input.bodyId] : undefined;
  if (!made) reasons.add('kernel-failed');
  else if (body?.kind !== 'solid' || !(body.volumeMm3 > 0) || !topology) reasons.add('not-closed');
  else if ((body.solids ?? 1) !== 1) reasons.add('not-single-solid');
  if (!reasons.size && topology) {
    record.protectedRefs.forEach((p, i) => {
      const hole = p.expect?.holeDiameterMm !== undefined;
      const found = resolveTopologyRef(topology, p.ref);
      if (found.status === 'missing')
        return void reasons.add(hole ? 'hole-missing' : 'face-missing');
      if (found.status === 'ambiguous') return void reasons.add('face-ambiguous');
      const face = topology.faces[found.index]!;
      const reason = hole
        ? holeReason(topology, found.index, p.expect!)
        : p.expect?.areaMm2 !== undefined && !close(face.area, p.expect.areaMm2)
          ? 'protected-changed'
          : undefined;
      if (reason) return void reasons.add(reason);
      // The saved candidate gives the same face: found alone, in the same place, the same size.
      const again = reloaded && resolveTopologyRef(reloaded, p.ref);
      const other = again?.status === 'resolved' ? reloaded!.faces[again.index]! : undefined;
      if (
        !other ||
        !close(other.area, face.area) ||
        Math.hypot(...minus(other.centroid, face.centroid)) > positionMm
      )
        return void reasons.add('face-unstable');
      faces[i]!.resolved = true;
    });
  }
  const ok = !reasons.size && body?.kind === 'solid';
  return {
    status: ok ? 'ok' : 'rejected',
    reasons: [...reasons],
    volumeMm3: ok ? body.volumeMm3 : null,
    kernelBuild: made ? evaluation.buildHash : null,
    faces,
  };
}
