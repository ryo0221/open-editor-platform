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
import type { ReactUiDocument } from '@editor-platform/react-ui-core';
import { reactUiDefinition } from './office';

const kind = reactUiDefinition as unknown as PrepareKind<ReactUiDocument>;
const base = reactUiDefinition.operations!.conformance!.content();
const prepare = async (operations: OperationRequest[], content = base) =>
  prepareOperations(
    kind,
    { content, base: { artifactId: 'u', contentHash: await contentHash(content) } },
    { id: 'p', summary: '', platform: 'oep@test', operations },
    reviewDiffOf(kind),
  );

describe('agent-operations-design O3c React UI operations', () => {
  it('declares the model edit batch on the Host starter and passes conformance', async () => {
    expect(reactUiDefinition.operations!.declarations.map((d) => d.id)).toEqual(['ui.edits']);
    expect(await kindConformanceProblems(kind)).toEqual([]);
  });

  it('changes one text prop in the example and refuses unknown nodes and intents', async () => {
    const example = reactUiDefinition.operations!.conformance!.example!(base, []);
    const ready = await prepare(example!.operations);
    if (ready.status !== 'ready') throw ready;
    const changed = ready.result.nodes.filter(
      (n, i) => JSON.stringify(n) !== JSON.stringify(base.nodes[i]),
    );
    expect(changed).toHaveLength(1);
    // Every node's example writes a prop its component declares as free text, so each prepares.
    for (const node of base.nodes) {
      const own = reactUiDefinition.operations!.conformance!.example!(base, [node.id]);
      const result = await prepare(own!.operations);
      expect(result.status, node.id).toBe('ready');
    }
    // A node whose only string-valued props are enums gets no enum change.
    const enums = structuredClone(base);
    for (const component of enums.components)
      for (const field of Object.values(component.props))
        if (field.schema.type === 'string')
          Object.assign(field, { schema: { type: 'enum', values: ['x'] } });
    expect(reactUiDefinition.operations!.conformance!.example!(enums, [])).toBeUndefined();
    expect(
      await prepare([
        editBatchRequest('ui.edits', [
          { type: 'set-prop', nodeId: 'missing', prop: 'label', value: 'x' },
        ]),
      ]),
    ).toMatchObject({ status: 'refused' });
    expect(await prepare([editBatchRequest('ui.edits', [{ type: 'nope' }])])).toMatchObject({
      status: 'refused',
    });
  });
});
