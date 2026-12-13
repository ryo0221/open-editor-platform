import { canonicalJson } from '@editor-platform/artifact-core';
import {
  editBatchRequest,
  replaceOnly,
  typedEditOperations,
  type KindOperations,
} from '@editor-platform/artifact-kinds/operations';
import type { AnimationContentV1 } from '@editor-platform/animation-core';
import {
  animationLayerLocked2,
  applyAnimationActions2,
  createAnimation2,
  createAnimationLayer2,
  type AnimationAction2,
  type AnimationContent2,
} from '@editor-platform/animation-core/v2';

type AnimationContent = AnimationContentV1 | AnimationContent2;

/**
 * Animation operations (docs/agent-operations-design.md K3, O4): the model's data-only actions
 * (`applyAnimationActions2`, validated and checked for protected layers after each) as one
 * batch, on version 2 content only (a person upgrades version 1 in the Editor). An agent may
 * change, reorder, retime or remove what exists; new layers, assets, sources, public inputs and
 * whole-structure replacement stay with people, and so do a layer's lock and its asset or source
 * references.
 */
const ANIMATION_EDITS = 'animation.edits';
export const ANIMATION_AGENT_TYPES: readonly AnimationAction2['type'][] = [
  'layer.patch',
  'layer.remove',
  'layer.reorder',
  'track.put',
  'track.remove',
  'keys.move',
  'composition.duration',
];
const CLOSED_LAYER_FIELDS = ['locked', 'assetId', 'fontAssetId', 'source'];

const existingTrack = replaceOnly<AnimationContent2>({
  'track.put': ['track', (c) => c.compositions.flatMap((x) => x.tracks)],
});

function check(action: AnimationAction2 & Record<string, unknown>, content: AnimationContent) {
  if (content.schemaVersion !== 2) return 'version 1 content: a person upgrades it in the Editor';
  if (action.type === 'layer.patch' && action.patch && typeof action.patch === 'object') {
    const closed = Object.keys(action.patch).find((k) => CLOSED_LAYER_FIELDS.includes(k));
    if (closed) return `layer.patch may not change ${closed}`;
  }
  return existingTrack(action, content);
}

/**
 * Checked on the whole result, whatever action got there (Ryo on #188): the pinned sources, the
 * assets and the public inputs stay as they were. Removing a layer that was the last user of a
 * source, an asset or a public input would drop it with the layer, so that removal stays with
 * people too.
 */
export function animationChangeProblems(before: AnimationContent, after: AnimationContent) {
  if (before.schemaVersion !== 2 || after.schemaVersion !== 2) return [];
  const out: string[] = [];
  for (const field of ['sources', 'assets', 'publicInputs'] as const)
    if (canonicalJson(before[field]) !== canonicalJson(after[field]))
      out.push(`the animation's ${field} stay with people (this change would drop or alter them)`);
  return out;
}

const apply = (content: AnimationContent, action: AnimationAction2): AnimationContent =>
  applyAnimationActions2(content, [action]);

/** A box that moves right over one second. */
export function animationSample(): AnimationContent2 {
  const content = createAnimation2();
  const root = content.compositions[0];
  root.layers.push({ ...createAnimationLayer2('rect', 'box', root.duration), name: 'Box' });
  root.tracks.push({
    id: 'box-x',
    layerId: 'box',
    property: 'x',
    keys: [
      { id: 'k1', tick: 0, value: 80, easing: { type: 'linear' } },
      { id: 'k2', tick: content.ticksPerSecond, value: 400, easing: { type: 'linear' } },
    ],
  });
  return content;
}

/** Add (or remove) "(agent)" at the end of the selected (or first) layer's name. */
function example(content: AnimationContent, selected: readonly string[]) {
  if (content.schemaVersion !== 2) return undefined;
  const layers = content.compositions.flatMap((c) =>
    // A layer under a locked group is locked too (the model's own inherited check).
    c.layers.filter((l) => !animationLayerLocked2(c, l.id)).map((layer) => ({ c, layer })),
  );
  const hit = layers.find(({ layer }) => selected.includes(layer.id)) ?? layers[0];
  if (!hit) return undefined;
  const mark = ' (agent)';
  const name = hit.layer.name.endsWith(mark)
    ? hit.layer.name.slice(0, -mark.length)
    : hit.layer.name + mark;
  const action: AnimationAction2 = {
    type: 'layer.patch',
    compositionId: hit.c.id,
    id: hit.layer.id,
    patch: { name },
  };
  return {
    summary: `${hit.layer.name}の名前を書き換える`,
    operations: [editBatchRequest(ANIMATION_EDITS, [action])],
  };
}

export const animationOperations: KindOperations<AnimationContent> = {
  ...typedEditOperations<AnimationContent, AnimationAction2>({
    id: ANIMATION_EDITS,
    title:
      "Change, reorder, retime or remove existing layers, tracks and keys (the model's data-only actions as JSON)",
    label: 'Agent animation edit',
    types: ANIMATION_AGENT_TYPES,
    apply,
    check,
  }),
  checkChange: animationChangeProblems,
  conformance: {
    content: animationSample,
    operationsFor: (content) => example(content, [])?.operations ?? [],
    // A type the kind does not open to agents.
    outside: [
      editBatchRequest(ANIMATION_EDITS, [
        {
          type: 'layer.insert',
          compositionId: 'root',
          layer: createAnimationLayer2('rect', 'other', 960000),
        },
      ]),
    ],
    example,
  },
};
