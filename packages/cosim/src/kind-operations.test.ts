import { describe, expect, it } from 'vitest';
import { contentHash } from '@editor-platform/artifact-core';
import { createKindRegistry, registerKind } from '@editor-platform/artifact-kinds';
import {
  kindConformanceProblems,
  prepareOperations,
  replaceRequest,
  reviewDiffOf,
  type OperationRequest,
  type PrepareKind,
} from '@editor-platform/artifact-kinds/operations';
import type { CosimDocument } from '@editor-platform/cosim-core';
import { cosimKind } from '@editor-platform/cosim/kind';

const kind = cosimKind as unknown as PrepareKind<CosimDocument>;
const base = cosimKind.operations!.conformance!.content();
const prepare = async (operations: OperationRequest[], content = base) =>
  prepareOperations(
    kind,
    { content, base: { artifactId: 'c', contentHash: await contentHash(content) } },
    { id: 'p', summary: '', platform: 'oep@test', operations },
    reviewDiffOf(kind),
  );

describe('agent-operations-design O4 Co-simulation operations', () => {
  it('offers content.patch alone and passes conformance', async () => {
    const registry = createKindRegistry([registerKind(cosimKind)]);
    expect(registry.operationsOf('cosim').map((d) => d.id)).toEqual(['content.patch']);
    expect(await kindConformanceProblems(kind)).toEqual([]);
  });

  it('changes the pull of the selected input binding', async () => {
    const example = cosimKind.operations!.conformance!.example!(base, ['START']);
    const ready = await prepare(example!.operations);
    if (ready.status !== 'ready') throw ready;
    expect(ready.result.bindings[0].pull).toBe('down');
  });

  it('keeps the source versions closed and applies the model validation', async () => {
    expect(
      await prepare([
        replaceRequest([
          { path: '/schematic/contentHash', before: 'sample-schematic-hash', after: 'x' },
        ]),
      ]),
    ).toMatchObject({ status: 'refused', reason: 'not-writable' });
    // Two bindings on one net.
    expect(
      await prepare([
        replaceRequest([{ path: '/bindings/1/net', before: 'GPIO17', after: 'GPIO27' }]),
      ]),
    ).toMatchObject({ status: 'refused', reason: 'invalid-content' });
    // A pull on an output.
    expect(
      await prepare([
        {
          id: 'content.patch',
          version: '1.0.0',
          input: { ops: [{ op: 'add', path: '/bindings/1/pull', value: '"up"' }] },
        },
      ]),
    ).toMatchObject({ status: 'refused', reason: 'invalid-content' });
  });
});
