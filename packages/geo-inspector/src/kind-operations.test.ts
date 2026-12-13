import { describe, expect, it } from 'vitest';
import { contentHash } from '@editor-platform/artifact-core';
import {
  editBatchRequest,
  kindConformanceProblems,
  prepareOperations,
  reviewDiffOf,
  type OperationRequest,
  type PrepareKind,
} from '@editor-platform/artifact-kinds/operations';
import type { GeoDocument } from '@editor-platform/geo-core';
import { registerKind } from '@editor-platform/artifact-kinds';
import { geoKind } from '@editor-platform/geo-inspector/kind';

const kind = geoKind as unknown as PrepareKind<GeoDocument>;
const base = geoKind.operations!.conformance!.content();
const prepare = async (operations: OperationRequest[], content = base) =>
  prepareOperations(
    kind,
    { content, base: { artifactId: 'k', contentHash: await contentHash(content) } },
    { id: 'p', summary: '', platform: 'oep@test', operations },
    reviewDiffOf(kind),
  );

describe('agent-operations-design O4 Geo operations', () => {
  it('declares one batch of typed operations and passes conformance', async () => {
    expect(geoKind.operations!.declarations.map((d) => d.id)).toEqual(['geo.edits']);
    expect(await kindConformanceProblems(kind)).toEqual([]);
  });

  it('prepares the example as a reviewed change', async () => {
    const example = geoKind.operations!.conformance!.example!(base, []);
    const ready = await prepare(example!.operations);
    if (ready.status !== 'ready') throw ready;
    expect(ready.review.review.status).toBe('ready');
  });

  it('refuses new entities and unknown edits before running anything, and model refusals', async () => {
    expect(await prepare([editBatchRequest('geo.edits', ['text'])])).toMatchObject({
      reason: 'invalid-input',
    });
    for (const edit of [{ type: 'addFeature', layerId: 'survey', feature: {} }, { type: 'nope' }])
      expect(await prepare([editBatchRequest('geo.edits', [edit])])).toMatchObject({
        status: 'refused',
        reason: 'not-writable',
      });
    expect(
      await prepare([
        editBatchRequest('geo.edits', [
          { type: 'deleteFeature', layerId: 'survey', featureId: 'missing' },
        ]),
      ]),
    ).toMatchObject({ status: 'refused' });
  });

  it('leaves features from pinned Data to a refresh by a person', async () => {
    const sourced = structuredClone(base);
    sourced.layers[0].features[0].sourceRef = { sourceId: 's', externalId: 1 };
    expect(
      await prepare(
        [
          editBatchRequest('geo.edits', [
            { type: 'deleteFeature', layerId: 'survey', featureId: 'p1' },
          ]),
        ],
        sourced,
      ),
    ).toMatchObject({ status: 'refused', reason: 'not-writable' });
  });

  it('moves a point and sets a value in one batch', async () => {
    const ready = await prepare([
      editBatchRequest('geo.edits', [
        {
          type: 'replaceGeometry',
          layerId: 'survey',
          featureId: 'p2',
          geometry: { type: 'Point', coordinates: [139.764, 35.672] },
        },
        {
          type: 'setAttribute',
          layerId: 'survey',
          featureId: 'p2',
          fieldId: 'name',
          value: '銀座',
        },
      ]),
    ]);
    if (ready.status !== 'ready') throw ready;
    expect(ready.result.layers[0].features[1]).toMatchObject({
      geometry: { coordinates: [139.764, 35.672] },
      values: { name: '銀座' },
    });
  });

  it("keeps the model's cap of actions per atomic command for one proposal (Ryo on #188)", async () => {
    const set = (value: number) => ({
      type: 'setAttribute',
      layerId: 'survey',
      featureId: 'p1',
      fieldId: 'height',
      value,
    });
    const ten = Array.from({ length: 10 }, (_, i) => set(i + 10));
    expect((await prepare([editBatchRequest('geo.edits', ten)])).status).toBe('ready');
    expect(await prepare([editBatchRequest('geo.edits', [...ten, set(99)])])).toMatchObject({
      status: 'refused',
      reason: 'invalid-input',
    });
    // Counted over the whole proposal, however its batches are split (Ryo on #190).
    const batches = (...sizes: number[]) =>
      sizes.map((n, b) =>
        editBatchRequest(
          'geo.edits',
          Array.from({ length: n }, (_, i) => set(b * 100 + i)),
        ),
      );
    expect((await prepare(batches(5, 5))).status).toBe('ready');
    // A Host's registered copy keeps the whole-proposal limit.
    const registered = registerKind(geoKind) as unknown as PrepareKind<GeoDocument>;
    expect(registered.operations!.checkRequest!(batches(6, 5))).toHaveLength(1);
    for (const sizes of [[6, 5], [10, 1], Array.from({ length: 11 }, () => 1)])
      expect(await prepare(batches(...sizes))).toMatchObject({
        status: 'refused',
        reason: 'invalid-input',
      });
  });
});
