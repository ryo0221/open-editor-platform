import type { KindOperations, OperationRequest } from '@editor-platform/artifact-kinds/operations';
import { command } from '@editor-platform/editor-core';
import {
  createFictionMap,
  prepareFictionMapChange,
  previewFictionMapChange,
  validateFictionMap,
  type FictionMapContent,
} from './model';

/**
 * Fiction Map operations (docs/agent-operations-design.md K3, O3c): the model's own change
 * (`prepareFictionMapChange`: create / update / delete features, feature order, layers, named
 * views, coordinate space, precision) as one operation with the change as JSON text. The model
 * admits the result (references, geometry, capacity, work limits); there is no content.patch.
 */
const MAP_CHANGE = 'map.change';
const changeOf = (input: unknown) => JSON.parse((input as { change: string }).change) as unknown;
function value<T>(
  result: { ok: true; value: T } | { ok: false; diagnostic: { code: string; path: string } },
): T {
  if (!result.ok)
    throw new Error(`fiction-map ${result.diagnostic.code} at ${result.diagnostic.path || '/'}`);
  return result.value;
}

export const mapChangeRequest = (change: unknown): OperationRequest => ({
  id: MAP_CHANGE,
  version: '1.0.0',
  input: { change: JSON.stringify(change) },
});

/** A plane with one layer, a harbor and a road. */
export function fictionMapSample(): FictionMapContent {
  return value(
    validateFictionMap({
      ...structuredClone(createFictionMap()),
      layers: [{ id: 'land', name: '陸', purpose: 'terrain', visibleByDefault: true }],
      features: [
        {
          id: 'harbor',
          layerId: 'land',
          name: '港',
          featureKind: 'place',
          geometry: { type: 'point', coordinates: [200, 300] },
        },
        {
          id: 'road',
          layerId: 'land',
          name: '街道',
          featureKind: 'path',
          geometry: {
            type: 'polyline',
            coordinates: [
              [200, 300],
              [400, 320],
            ],
          },
        },
      ],
    }),
  );
}

/** For the display unit check: the sample with two named views (it has none). */
export function fictionMapUnitSample(): FictionMapContent {
  return {
    ...fictionMapSample(),
    namedViews: [
      {
        id: 'harbor-view',
        name: '港のまわり',
        extent: { minX: 100, minY: 200, maxX: 300, maxY: 400 },
      },
      { id: 'road-view', name: '街道', extent: { minX: 150, minY: 250, maxX: 450, maxY: 350 } },
    ].map((view) => ({ ...view, visibleLayerIds: ['land'] })),
  };
}

/** Add (or remove) "(agent)" at the end of the selected (or first) feature's name. */
function example(content: FictionMapContent, selected: readonly string[]) {
  const feature = content.features.find((f) => selected.includes(f.id)) ?? content.features[0];
  if (!feature) return undefined;
  const mark = ' (agent)';
  const name = feature.name.endsWith(mark)
    ? feature.name.slice(0, -mark.length)
    : feature.name + mark;
  return {
    summary: `${feature.name}の名前を書き換える`,
    operations: [mapChangeRequest({ update: [{ ...feature, name }] })],
  };
}

export const fictionMapOperations: KindOperations<FictionMapContent> = {
  declarations: [
    {
      id: MAP_CHANGE,
      version: '1.0.0',
      title:
        'Change the map (JSON text of { create, update, delete, featureOrder, layers, namedViews, coordinateSpace, precision })',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['change'],
        properties: { change: { type: 'string', maxLength: 20_000 } },
      },
    },
  ],
  adapter: {
    checkInput: (_op, input) => {
      let change: unknown;
      try {
        change = changeOf(input);
      } catch {
        return ['change is not JSON'];
      }
      return change && typeof change === 'object' && !Array.isArray(change)
        ? []
        : ['change must be an object'];
    },
    command: (_op, input, _content) => {
      const change = changeOf(input);
      return command<FictionMapContent>(MAP_CHANGE, 'Change the map', (current) => {
        const base = value(validateFictionMap(current));
        const prepared = value(
          prepareFictionMapChange(
            {
              content: base,
              revision: { kind: 'local-draft', sessionId: 'agent-operations', sequence: 0 },
            },
            change,
          ),
        );
        return value(previewFictionMapChange(prepared));
      });
    },
  },
  conformance: {
    content: fictionMapSample,
    unitContent: fictionMapUnitSample,
    operationsFor: (content) => example(content, [])?.operations ?? [],
    outside: {
      exempt: 'Fiction Map offers no content.patch; every change goes through map.change',
    },
    example,
  },
};
