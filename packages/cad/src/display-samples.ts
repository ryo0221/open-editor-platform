/**
 * How the per-unit display check (#225) makes a valid new CAD member: each kind of member has
 * rules a plain copy breaks (one body per result feature, one part per version, a component
 * placed or jointed, one parent joint per component).
 */
import {
  identityPose,
  identityQuaternion,
  position,
  type CadBody,
  type CadComponent,
  type CadDocument,
  type CadJoint,
  type CadPartDef,
} from '@editor-platform/cad-core';

/**
 * A new body on a placement (transform) feature no body yields yet and no feature reads (absent:
 * the copy, which the check rejects).
 */
export function newBody(copy: unknown, id: string, content: unknown): unknown {
  const doc = content as CadDocument;
  const used = new Set(doc.bodies.map((b) => b.resultFeatureId));
  const inputs = new Set(doc.features.flatMap((f) => f.inputFeatureIds));
  const free = doc.features.find(
    (f) => f.type === 'transform' && !used.has(f.id) && !inputs.has(f.id),
  );
  if (!free) return copy;
  const body = copy as CadBody;
  return {
    id,
    name: body.name,
    kind: body.kind,
    resultFeatureId: free.id,
    appearance: body.appearance,
    state: 'active',
  } satisfies CadBody;
}

const placed = (id: string, partId: string): CadComponent => ({
  id,
  name: id,
  partId,
  placement: { translation: position(0, 0, 0), rotation: identityQuaternion() },
  bom: 'include',
});

/** A new part (its own version) and the component that places it: a part is always placed. */
export function newPart(copy: unknown, id: string, content: unknown): unknown {
  const doc = content as CadDocument;
  const part = copy as CadPartDef;
  if (part.source.kind !== 'version') return copy;
  doc.components.push(placed(`${id}-component`, id));
  doc.solvedPoses = { ...doc.solvedPoses, [`${id}-component`]: identityPose() };
  return { ...part, source: { ...part.source, versionId: `${part.source.versionId}-${id}` } };
}

/** A new component placed at the origin, with its pose. */
export function newComponent(copy: unknown, id: string, content: unknown): unknown {
  const doc = content as CadDocument;
  doc.solvedPoses = { ...doc.solvedPoses, [id]: identityPose() };
  return placed(id, (copy as CadComponent).partId);
}

/**
 * A new joint: its child is a placed component no joint holds, which the joint now places
 * (the component's placement goes). Absent such a component: the copy, which the check rejects.
 */
export function newJoint(copy: unknown, _id: string, content: unknown): unknown {
  const doc = content as CadDocument;
  const held = new Set(doc.joints.map((j) => j.child.componentId));
  const free = doc.components.find((c) => c.placement && !held.has(c.id));
  if (!free) return copy;
  free.placement = null;
  const joint = copy as CadJoint;
  return {
    ...joint,
    child: {
      componentId: free.id,
      connector: {
        componentPath: [],
        ref: { origin: true },
        flip: false,
        offset: { translation: position(0, 0, 0), rotation: identityQuaternion() },
      },
    },
  };
}
