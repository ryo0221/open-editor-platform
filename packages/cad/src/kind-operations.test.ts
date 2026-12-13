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
import { fixtureKernel, type CadDocument } from '@editor-platform/cad-core';
import { cadKind } from '@editor-platform/cad/kind';

const definition = cadKind(fixtureKernel);
const kind = definition as unknown as PrepareKind<CadDocument>;
const base = definition.operations!.conformance!.content();
const prepare = async (operations: OperationRequest[], content = base) =>
  prepareOperations(
    kind,
    { content, base: { artifactId: 'c', contentHash: await contentHash(content) } },
    { id: 'p', summary: '', platform: 'oep@test', operations },
    reviewDiffOf(kind),
  );
const edits = (...ops: unknown[]) => [editBatchRequest('cad.edits', ops)];

describe('agent-operations-design O4 3D CAD operations', () => {
  it('declares one batch of typed operations and passes conformance', async () => {
    expect(definition.operations!.declarations.map((d) => d.id)).toEqual(['cad.edits']);
    expect(await kindConformanceProblems(kind)).toEqual([]);
  });

  it('changes a parameter, and the model checks the result', async () => {
    const ready = await prepare(edits({ type: 'setParameter', parameterId: 'W', value: 90 }));
    if (ready.status !== 'ready') throw ready;
    expect(ready.result.parameters.find((p) => p.id === 'W')!.value).toBe(90);
    expect(
      await prepare(edits({ type: 'setParameter', parameterId: 'missing', value: 1 })),
    ).toMatchObject({ status: 'refused' });
  });

  it('duplicates and deletes existing bodies through the model closures', async () => {
    const body = base.bodies[0];
    const deleted = await prepare(edits({ type: 'deleteClosure', ids: [body.id], cascade: true }));
    if (deleted.status !== 'ready') throw deleted;
    expect(deleted.result.bodies.some((b) => b.id === body.id)).toBe(false);
  });

  it('keeps shape edits of an assembly with joints with people (poses need the kernel)', async () => {
    const jointed = { ...base, joints: [{ id: 'j' }] } as unknown as CadDocument;
    const refused = await prepare(
      edits({ type: 'setParameter', parameterId: 'W', value: 90 }),
      jointed,
    );
    // Refused before the model runs, whatever the (here invalid) joint says.
    expect(refused).toMatchObject({ status: 'refused', reason: 'not-writable' });
  });

  it('refuses new geometry, imports and texture assets before running anything', async () => {
    for (const op of [
      { type: 'insertFeatures', features: [] },
      { type: 'booleanBodies' },
      { type: 'insertImportedBody' },
      { type: 'setAppearance', bodyId: 'x', appearance: {}, assets: [] },
    ])
      expect(await prepare(edits(op))).toMatchObject({ status: 'refused', reason: 'not-writable' });
    expect(await prepare(edits('not an object'))).toMatchObject({ reason: 'invalid-input' });
  });
});
