import {
  editBatchRequest,
  typedEditOperations,
  type KindOperations,
} from '@editor-platform/artifact-kinds/operations';
import {
  applyGeoCommand,
  type GeoAction,
  type GeoDocument,
  type Revision,
} from '@editor-platform/geo-core';

/** The Host limits stored Geo content is checked against (the kind's `validate` uses them too). */
export const GEO_BUDGETS = {
  actions: 10,
  bytes: 65536,
  depth: 24,
  layers: 10,
  features: 200,
  vertices: 1000,
} as const;

/**
 * Geo operations (docs/agent-operations-design.md K3, O4): the model's typed actions
 * (`applyGeoCommand`, checked against the same limits after each) as one batch, limited to the
 * attribute values, geometry and deletion of features people drew by hand. Features that come
 * from pinned Data change only when a person refreshes their layer; new layers, imports and the
 * workspace stay with people.
 */
const GEO_EDITS = 'geo.edits';
export const GEO_AGENT_TYPES: readonly GeoAction['type'][] = [
  'setAttribute',
  'replaceGeometry',
  'deleteFeature',
];

// The batch is one EditorSession transaction; each action runs at the revision it is given.
const AGENT_REVISION: Revision = { sessionId: 'agent-operation', sequence: 0 };
const apply = (content: GeoDocument, action: GeoAction) =>
  applyGeoCommand(
    content,
    { expectedRevision: AGENT_REVISION, actions: [action] },
    { revision: AGENT_REVISION, canEdit: true, budgets: GEO_BUDGETS },
  );

function check(action: GeoAction & Record<string, unknown>, content: GeoDocument) {
  if (!('layerId' in action) || !('featureId' in action)) return undefined;
  const feature = content.layers
    .find((l) => l.id === action.layerId)
    ?.features.find((f) => f.id === action.featureId);
  return feature?.sourceRef
    ? `feature ${String(action.featureId)} comes from pinned Data; a person refreshes its layer`
    : undefined;
}

/** Hand-drawn survey points with a name and a height (no pinned source). */
export function geoSample(): GeoDocument {
  return {
    schemaVersion: 1,
    sources: [],
    layers: [
      {
        id: 'survey',
        name: '測点',
        crs: 'OGC:CRS84',
        axis: 'longitude-latitude',
        fields: [
          { id: 'name', name: '名前', type: 'string' },
          { id: 'height', name: '高さ (m)', type: 'number' },
        ],
        features: [
          {
            id: 'p1',
            rowId: 'p1',
            geometry: { type: 'Point', coordinates: [139.7671, 35.6812] },
            values: { name: '東京駅前', height: 4 },
          },
          {
            id: 'p2',
            rowId: 'p2',
            geometry: { type: 'Point', coordinates: [139.7638, 35.6716] },
            values: { name: '銀座四丁目', height: 6 },
          },
        ],
      },
    ],
  };
}

/** Add one to the first number value of the selected (or first) hand-drawn feature. */
function example(content: GeoDocument, selected: readonly string[]) {
  const candidates = content.layers.flatMap((layer) =>
    layer.features
      .filter((f) => !f.sourceRef)
      .flatMap((feature) => {
        const field = layer.fields.find(
          (x) => x.type === 'number' && typeof feature.values[x.id] === 'number',
        );
        return field ? [{ layer, feature, field }] : [];
      }),
  );
  const hit = candidates.find(({ feature }) => selected.includes(feature.id)) ?? candidates[0];
  if (!hit) return undefined;
  const value = (hit.feature.values[hit.field.id] as number) + 1;
  const action: GeoAction = {
    type: 'setAttribute',
    layerId: hit.layer.id,
    featureId: hit.feature.id,
    fieldId: hit.field.id,
    value,
  };
  const label = String(hit.feature.values.name ?? hit.feature.id);
  return {
    summary: `${label}の${hit.field.name}を ${value} にする`,
    operations: [editBatchRequest(GEO_EDITS, [action])],
  };
}

/**
 * For the display unit check: the sample with two retained Data sources (it has none). They are
 * fictional snapshots; no feature reads them.
 */
export function geoUnitSample(): GeoDocument {
  const content = geoSample();
  const hash = `sha256:${'a'.repeat(64)}`;
  content.sources = ['survey-points', 'survey-heights'].map((id) => ({
    id,
    pin: { artifactId: id, versionId: 'v1', contentHash: hash },
    resourceId: `${id}.csv`,
    bytesHash: hash,
    format: 'csv' as const,
    adapterVersion: 'm0',
    declaredCrs: 'OGC:CRS84' as const,
    axis: 'longitude-latitude' as const,
    attribution: '架空の測点データ',
  }));
  return content;
}

export const geoOperations: KindOperations<GeoDocument> = {
  ...typedEditOperations<GeoDocument, GeoAction>({
    id: GEO_EDITS,
    title:
      "Change attribute values or geometry of hand-drawn features, or delete them (the model's typed actions as JSON)",
    label: 'Agent geo edit',
    types: GEO_AGENT_TYPES,
    apply,
    check,
    // One proposal is one atomic Geo command: the model's cap on actions per batch holds for it.
    maxEdits: GEO_BUDGETS.actions,
  }),
  conformance: {
    content: geoSample,
    unitContent: geoUnitSample,
    operationsFor: (content) => example(content, [])?.operations ?? [],
    // A type the kind does not open to agents.
    outside: [editBatchRequest(GEO_EDITS, [{ type: 'deleteLayer', layerId: 'survey' }])],
    example,
  },
};
