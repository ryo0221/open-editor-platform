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
import type { SimulationDocument } from '@editor-platform/simulation-core';
import { simulationKind } from '@editor-platform/simulation/kind';

const kind = simulationKind as unknown as PrepareKind<SimulationDocument>;
const base = simulationKind.operations!.conformance!.content();
const prepare = async (operations: OperationRequest[], content = base) =>
  prepareOperations(
    kind,
    { content, base: { artifactId: 'k', contentHash: await contentHash(content) } },
    { id: 'p', summary: '', platform: 'oep@test', operations },
    reviewDiffOf(kind),
  );

describe('agent-operations-design O4 Simulation operations', () => {
  it('declares one batch of typed operations and passes conformance', async () => {
    expect(simulationKind.operations!.declarations.map((d) => d.id)).toEqual(['simulation.edits']);
    expect(await kindConformanceProblems(kind)).toEqual([]);
  });

  it('prepares the example as a reviewed change', async () => {
    const example = simulationKind.operations!.conformance!.example!(base, []);
    const ready = await prepare(example!.operations);
    if (ready.status !== 'ready') throw ready;
    expect(ready.review.review.status).toBe('ready');
  });

  it('refuses new items as not-writable and malformed edits as invalid input', async () => {
    expect(
      await prepare([editBatchRequest('simulation.edits', [{ type: 'addLoad', load: {} }])]),
    ).toMatchObject({
      status: 'refused',
      reason: 'not-writable',
    });
    expect(await prepare([editBatchRequest('simulation.edits', ['text'])])).toMatchObject({
      reason: 'invalid-input',
    });
  });
});
