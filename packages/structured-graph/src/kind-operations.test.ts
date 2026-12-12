import { describe, expect, it } from 'vitest';
import { contentHash } from '@editor-platform/artifact-core';
import { createKindRegistry, registerKind } from '@editor-platform/artifact-kinds';
import {
  operationConformanceProblems,
  prepareOperations,
  structuralDiff,
  type PrepareKind,
} from '@editor-platform/artifact-kinds/operations';
import { structuredGraphKind } from '@editor-platform/structured-graph/kind';
import {
  createGraphNode,
  createRelationGraph,
  relationProfile,
  type GraphDocument,
} from '@editor-platform/structured-graph/model';

const definition = structuredGraphKind({
  create: () => createRelationGraph(),
  profileFor: (g) => (g.profile.id === relationProfile.id ? relationProfile : undefined),
});
const kind = definition as unknown as PrepareKind<GraphDocument>;
const base = createRelationGraph();
const op = (intents: unknown[]) => ({
  id: 'graph.intents',
  version: '1.0.0',
  input: { intents: JSON.stringify(intents) },
});
const sample = [
  op([
    {
      type: 'add-node',
      node: createGraphNode(relationProfile, 'entity', 'resource-c'),
      position: { x: 120, y: 40 },
    },
    { type: 'set-attribute', scope: 'node', id: 'resource-a', path: ['name'], value: 'Study' },
  ]),
];

describe('agent-operations-design O2 graph.intents', () => {
  it('lists the declared operation and no content.patch', () => {
    const registry = createKindRegistry([registerKind(definition)]);
    expect(registry.operationsOf('structured-graph').map((d) => d.id)).toEqual(['graph.intents']);
  });

  it('passes the shared conformance check with the shared structural diff', async () => {
    expect(
      await operationConformanceProblems(kind, base, sample, {
        outside: {
          exempt:
            'Structured Graph offers no content.patch; every change goes through Graph intents',
        },
        diff: structuralDiff(),
      }),
    ).toEqual([]);
  });

  it('shows the change at stable places, with units unknown for numbers', async () => {
    const prepared = await prepareOperations(
      kind,
      { content: base, base: { artifactId: 'g', contentHash: await contentHash(base) } },
      { id: 'p', summary: '', platform: 'oep@test', operations: sample },
      structuralDiff(),
    );
    expect(prepared.status).toBe('ready');
    if (prepared.status !== 'ready' || prepared.review.review.status !== 'ready') throw prepared;
    const changes = prepared.review.review.changes;
    expect(changes).toContainEqual(
      expect.objectContaining({ kind: 'added', property: '/nodes/["resource-c"]' }),
    );
    expect(changes).toContainEqual(
      expect.objectContaining({
        kind: 'property',
        property: '/nodes/["resource-a"]/attributes/name',
        before: 'Research',
        after: 'Study',
      }),
    );
    const position = changes.find((c) => c.property === '/presentation/nodes/resource-c');
    expect(position).toMatchObject({ kind: 'added', units: 'unknown' });
  });

  it('refuses Profile rule failures and unknown Profiles before any change', async () => {
    const run = async (content: GraphDocument, operations: ReturnType<typeof op>[]) =>
      prepareOperations(
        kind,
        { content, base: { artifactId: 'g', contentHash: await contentHash(content) } },
        { id: 'p', summary: '', platform: 'oep@test', operations },
        structuralDiff(),
      );
    expect(
      await run(base, [
        op([{ type: 'set-attribute', scope: 'node', id: 'missing', path: ['name'], value: 'x' }]),
      ]),
    ).toMatchObject({ status: 'refused', index: 0 });
    expect(await run(base, [op([{ type: 'nope' }])])).toMatchObject({ reason: 'invalid-input' });
    const foreign = { ...base, profile: { ...base.profile, id: 'other' } };
    expect(await run(foreign, sample)).toMatchObject({ status: 'refused' });
  });
});
