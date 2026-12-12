import { describe, expect, it } from 'vitest';
import { contentHash } from '@editor-platform/artifact-core';
import { createKindRegistry, registerKind } from '@editor-platform/artifact-kinds';
import {
  operationConformanceProblems,
  kindConformanceProblems,
  reviewDiffOf,
  prepareOperations,
  structuralDiff,
  type PrepareKind,
} from '@editor-platform/artifact-kinds/operations';
import { workflowDefinitionKind } from '@editor-platform/workflow-definition/kind';
import type { OwdDefinition } from '@editor-platform/workflow-definition/model';
import { sampleDefinition } from './model/fixtures';

const kind = workflowDefinitionKind as unknown as PrepareKind<OwdDefinition>;
const base = sampleDefinition();
const op = (intents: unknown[]) => ({
  id: 'definition.intents',
  version: '1.0.0',
  input: { intents: JSON.stringify(intents) },
});
const sample = [
  op([
    { type: 'set-fields', kind: 'phase', id: 'plan', fields: { name: '計画を立てる' } },
    { type: 'add-gate', gate: { name: 'typecheck', run: 'npm run typecheck', limitSeconds: 120 } },
  ]),
];
const prepare = async (operations: ReturnType<typeof op>[], content: unknown = base) =>
  prepareOperations(
    kind,
    {
      content: content as OwdDefinition,
      base: { artifactId: 'w', contentHash: await contentHash(content) },
    },
    { id: 'p', summary: '', platform: 'oep@test', operations },
    structuralDiff(),
  );

describe('agent-operations-design O2 definition.intents', () => {
  it('is a headless kind that lists the declared operation and no content.patch', () => {
    const registry = createKindRegistry([registerKind(workflowDefinitionKind)]);
    expect(registry.operationsOf('workflow-definition').map((d) => d.id)).toEqual([
      'definition.intents',
    ]);
    expect(workflowDefinitionKind.validate(base)).toBe(true);
    expect(workflowDefinitionKind.validate({ format: 3 })).toBe(false);
    expect(workflowDefinitionKind.validate(workflowDefinitionKind.create(1).content)).toBe(true);
  });

  it('passes the shared conformance check on its own samples and the structural diff', async () => {
    expect(reviewDiffOf(kind).domain).toBe('structure');
    expect(await kindConformanceProblems(kind)).toEqual([]);
    // The demo example is a valid request on the sample definition too
    expect(
      await operationConformanceProblems(
        kind,
        base,
        workflowDefinitionKind.operations!.conformance!.example!(base, [])!.operations,
        { outside: { exempt: 'no content.patch' }, diff: structuralDiff() },
      ),
    ).toEqual([]);
  });

  it('shows renamed fields and the proposed gate at stable places', async () => {
    const prepared = await prepare(sample);
    if (prepared.status !== 'ready' || prepared.review.review.status !== 'ready') throw prepared;
    const changes = prepared.review.review.changes;
    expect(changes).toContainEqual(
      expect.objectContaining({
        kind: 'property',
        property: '/phases/["plan"]/name',
        before: '計画',
        after: '計画を立てる',
      }),
    );
    expect(changes).toContainEqual(
      expect.objectContaining({ kind: 'added', property: '/gates/1', units: 'unknown' }),
    );
  });

  it('refuses unknown intents and broken results before any change', async () => {
    expect(await prepare([op([{ type: 'nope' }])])).toMatchObject({ reason: 'invalid-input' });
    expect(await prepare([op([])])).toMatchObject({ reason: 'invalid-input' });
    expect(
      await prepare([
        op([{ type: 'set-fields', kind: 'phase', id: 'missing', fields: { name: 'x' } }]),
      ]),
    ).toMatchObject({ status: 'refused', index: 0 });
    expect(
      await prepare([
        op([{ type: 'set-fields', kind: 'phase', id: 'plan', fields: { after: 'x' } }]),
      ]),
    ).toMatchObject({ status: 'refused' });
  });
});
