import { defineKind } from '@editor-platform/artifact-kinds';
import { assertGeo, emptyGeo, type GeoDocument } from '@editor-platform/geo-core';
import { GEO_BUDGETS, geoOperations } from './kind-operations';

/** Stored Geo content within the Host's limits. */
function isGeoContent(content: unknown): content is GeoDocument {
  try {
    assertGeo(content, GEO_BUDGETS);
    return true;
  } catch {
    return false;
  }
}
/** The Geo kind (docs/kind-registry-design.md). */
export const geoKind = defineKind<GeoDocument>({
  kind: 'geo',
  display: {
    family: 'map',
    iconName: 'map',
    units: [
      { id: 'feature', label: { ja: '地物', en: 'feature' }, at: '/layers/*/features' },
      {
        id: 'layer',
        label: { ja: 'レイヤー', en: 'layer' },
        at: '/layers',
        // Feature and row IDs are unique across layers: a new layer's features get their own.
        sampleMember: (layer, id) => {
          const l = layer as GeoDocument['layers'][number];
          return {
            ...l,
            features: l.features.map((f) => ({
              ...f,
              id: `${f.id}-${id}`,
              rowId: `${f.rowId}-${id}`,
            })),
          };
        },
      },
      { id: 'source', label: { ja: '出典', en: 'source' }, at: '/sources' },
    ],
  },
  area: 'office',
  label: 'Geo',
  icon: '◎',
  description: 'Map geographic features and pinned Data values',
  creatable: true,
  create: (count) => ({ name: `Geo ${count}`, content: emptyGeo() }),
  validate: isGeoContent,
  operations: geoOperations,
});
