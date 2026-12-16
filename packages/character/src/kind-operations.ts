import {
  editBatchRequest,
  typedEditOperations,
  type KindOperations,
} from '@editor-platform/artifact-kinds/operations';
import {
  applyCharacterOperation,
  blockyFigure,
  hattedFigure,
  type CharacterDocument,
  type CharacterOperation,
  type CharacterProp,
} from '@editor-platform/character-core';

/**
 * Character operations (docs/agent-operations-design.md K3, O4): the model's typed operations
 * (`applyCharacterOperation`, validated after each) as one batch, limited to what exists: names,
 * part and prop visibility and placement, animation keys and easing, morph weights, and removing
 * parts and props. New parts, meshes, skins, maps, morph shapes and whole-document replacement
 * stay with people (they carry mesh and image assets).
 */
const CHARACTER_EDITS = 'character.edits';
export const CHARACTER_AGENT_TYPES: readonly CharacterOperation['type'][] = [
  'rename',
  'renameBone',
  'setPartVisible',
  'setPropPlacement',
  'setPropVisible',
  'putPropTransform',
  'setKey',
  'setKeys',
  'moveKeys',
  'deleteKeys',
  'setKeyEasing',
  'setMorphWeight',
  'removeProp',
  'removePart',
];

/** Rename the selected (or first) part: add (or remove) "(agent)" at the end. */
function example(content: CharacterDocument, selected: readonly string[]) {
  const part = content.parts.find((p) => selected.includes(p.id)) ?? content.parts[0];
  if (!part) return undefined;
  const mark = ' (agent)';
  const name = part.name.endsWith(mark) ? part.name.slice(0, -mark.length) : part.name + mark;
  return {
    summary: `${part.name}の名前を書き換える`,
    operations: [
      editBatchRequest(CHARACTER_EDITS, [
        { type: 'rename', collection: 'parts', id: part.id, name },
      ]),
    ],
  };
}

export const characterOperations: KindOperations<CharacterDocument> = {
  ...typedEditOperations<CharacterDocument, CharacterOperation>({
    id: CHARACTER_EDITS,
    title:
      "Change existing character parts, props and animation (the model's typed operations as JSON)",
    label: 'Agent character edit',
    types: CHARACTER_AGENT_TYPES,
    apply: applyCharacterOperation,
  }),
  conformance: {
    content: () => blockyFigure().doc,
    operationsFor: (content) => example(content, [])?.operations ?? [],
    // Replacing the whole document would bypass every per-type rule.
    outside: [editBatchRequest(CHARACTER_EDITS, [{ type: 'replaceDocument', document: {} }])],
    example,
    unitContent: characterUnitSample,
  },
};

/**
 * The per-unit display check's content (#225): the hatted figure (a part without a skin, so a
 * second skin has a part to bind) with two CAD props, so a prop can be copied and removed.
 */
export function characterUnitSample(): CharacterDocument {
  const doc = hattedFigure().doc;
  const prop = (id: string, x: number): CharacterProp => ({
    id,
    name: id,
    source: {
      kind: 'cad',
      artifactId: `cad-${id}`,
      versionId: 'v1',
      contentHash: 'a'.repeat(64),
    },
    placement: { translation: [x, 0, 0], rotation: [0, 0, 0, 1] },
    visible: true,
  });
  doc.props.push(prop('crate', 600), prop('barrel', -600));
  return doc;
}
