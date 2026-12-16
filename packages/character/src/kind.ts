import { characterOperations } from './kind-operations';
import { defineKind } from '@editor-platform/artifact-kinds';
import {
  blockyFigure,
  isCharacterDocument,
  validateCharacter,
  type CharacterDocument,
} from '@editor-platform/character-core';

/** A kept asset, in the record's `cadResources` shape. */
export interface CharacterStarterResource {
  kind: CharacterDocument['assets'][number]['kind'];
  sha256: string;
  byteLength: number;
  mediaType: string;
  encoding: 'base64';
  bytes: string;
}

const base64 = (bytes: Uint8Array) => {
  let raw = '';
  for (let i = 0; i < bytes.length; i += 0x8000)
    raw += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(raw);
};

/**
 * A new character Artifact: the sample figure (F-C1) and its asset bytes. The fixture's refs
 * already carry each asset's SHA-256, so this stays synchronous like the other starters.
 */
export function characterStarter(): {
  doc: CharacterDocument;
  resources: CharacterStarterResource[];
} {
  const { doc, assets } = blockyFigure();
  return {
    doc,
    resources: doc.assets.map((ref) => ({
      kind: ref.kind,
      sha256: ref.sha256,
      byteLength: ref.byteLength,
      mediaType: ref.mediaType,
      encoding: 'base64',
      bytes: base64(assets.get(ref.id)!),
    })),
  };
}

/** The Character kind. A new character starts as the sample figure, its mesh bytes kept beside. */
export const characterKind = defineKind<CharacterDocument>({
  kind: 'character',
  display: {
    family: 'other',
    iconName: 'character',
    units: [
      { id: 'part', label: { ja: 'パーツ', en: 'part' }, at: '/parts' },
      { id: 'skeleton', label: { ja: '骨格', en: 'skeleton' }, at: '/skeletons' },
      { id: 'skin', label: { ja: 'スキン', en: 'skin' }, at: '/skins' },
      { id: 'morph', label: { ja: 'モーフ', en: 'morph' }, at: '/morphs' },
      { id: 'action', label: { ja: '動き', en: 'action' }, at: '/actions' },
      { id: 'prop', label: { ja: '小道具', en: 'prop' }, at: '/props' },
      { id: 'material', label: { ja: '材質', en: 'material' }, at: '/materials' },
      { id: 'asset', label: { ja: '素材', en: 'asset' }, at: '/assets' },
    ],
  },
  area: 'engineering',
  label: 'Character',
  icon: '☺',
  description: 'Import, view and play a rigged glTF or VRM character',
  creatable: true,
  create(count) {
    const { doc, resources } = characterStarter();
    return { name: `Character ${count}`, content: doc, extras: { cadResources: resources } };
  },
  validate: (content): content is CharacterDocument =>
    isCharacterDocument(content) && validateCharacter(content).length === 0,
  operations: characterOperations,
});
