import { describe, expect, it } from 'vitest';
import { contentHash } from '@editor-platform/artifact-core';
import { createKindRegistry, registerKind } from '@editor-platform/artifact-kinds';
import {
  kindConformanceProblems,
  prepareOperations,
  reviewDiffOf,
  type OperationRequest,
  type PrepareKind,
} from '@editor-platform/artifact-kinds/operations';
import { fictionMapKind } from '@editor-platform/fiction-map/kind';
import type { FictionMapContent } from '@editor-platform/fiction-map/model';
import { mapChangeRequest } from './kind-operations';

const kind = fictionMapKind as unknown as PrepareKind<FictionMapContent>;
const base = fictionMapKind.operations!.conformance!.content();
const prepare = async (operations: OperationRequest[], content = base) =>
  prepareOperations(
    kind,
    { content, base: { artifactId: 'm', contentHash: await contentHash(content) } },
    { id: 'p', summary: '', platform: 'oep@test', operations },
    reviewDiffOf(kind),
  );

describe('agent-operations-design O3c Fiction Map operations', () => {
  it('declares the model change and no content.patch', () => {
    const registry = createKindRegistry([registerKind(fictionMapKind)]);
    expect(registry.operationsOf('fiction-map').map((d) => d.id)).toEqual(['map.change']);
  });

  it('passes the shared conformance check on its own samples', async () => {
    expect(await kindConformanceProblems(kind)).toEqual([]);
  });

  it('renames the selected feature and reviews it as one feature change', async () => {
    const example = fictionMapKind.operations!.conformance!.example!(base, ['road']);
    const ready = await prepare(example!.operations);
    if (ready.status !== 'ready' || ready.review.review.status !== 'ready') throw ready;
    expect(ready.result.features.map((f) => f.name)).toEqual(['港', '街道 (agent)']);
    expect(ready.review.review.changes.length).toBeGreaterThan(0);
  });

  it('moves a feature and refuses what the model refuses, before any change', async () => {
    const moved = await prepare([
      mapChangeRequest({
        update: [{ ...base.features[0], geometry: { type: 'point', coordinates: [210, 300] } }],
      }),
    ]);
    if (moved.status !== 'ready') throw moved;
    expect(moved.result.features[0].geometry).toEqual({ type: 'point', coordinates: [210, 300] });
    expect(
      await prepare([{ id: 'map.change', version: '1.0.0', input: { change: 'nope' } }]),
    ).toMatchObject({ reason: 'invalid-input' });
    expect(
      await prepare([mapChangeRequest({ update: [{ ...base.features[0], id: 'missing' }] })]),
    ).toMatchObject({ status: 'refused' });
    expect(
      await prepare([mapChangeRequest({ update: [{ ...base.features[0], layerId: 'sea' }] })]),
    ).toMatchObject({ status: 'refused' });
  });
});
