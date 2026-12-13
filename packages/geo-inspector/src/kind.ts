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
  area: 'office',
  label: 'Geo',
  icon: '◎',
  description: 'Map geographic features and pinned Data values',
  creatable: true,
  create: (count) => ({ name: `Geo ${count}`, content: emptyGeo() }),
  validate: isGeoContent,
  operations: geoOperations,
});
