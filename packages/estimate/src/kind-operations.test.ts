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
import type { EstimateDocument } from '@editor-platform/estimate-core';
import { estimateKind } from '@editor-platform/estimate/kind';
import { estimateChangeProblems } from './kind-operations';

const kind = estimateKind as unknown as PrepareKind<EstimateDocument>;
const base = estimateKind.operations!.conformance!.content();
const prepare = async (operations: OperationRequest[], content = base) =>
  prepareOperations(
    kind,
    { content, base: { artifactId: 'e', contentHash: await contentHash(content) } },
    { id: 'p', summary: '', platform: 'oep@test', operations },
    reviewDiffOf(kind),
  );

describe('agent-operations-design O3c 見積・積算 operations', () => {
  it('offers content.patch alone, into the recipe', () => {
    const registry = createKindRegistry([registerKind(estimateKind)]);
    expect(registry.operationsOf('estimate').map((d) => d.id)).toEqual(['content.patch']);
    expect(estimateKind.operations!.patch!.writable).not.toContain('/calculations/**');
  });

  it('passes the shared conformance check on its own samples', async () => {
    expect(await kindConformanceProblems(kind)).toEqual([]);
  });

  it('reviews the example as one changed quantity value', async () => {
    const example = estimateKind.operations!.conformance!.example!(base, ['bolt']);
    expect(example!.summary).toContain('ボルト');
    const ready = await prepare(example!.operations);
    if (ready.status !== 'ready') throw ready;
    expect(ready.result.quantities[1].value).toBe('7');
    expect(base.quantities[1].value).toBe('6');
  });

  it('keeps currency, calculations and sources closed and refuses forged provenance', async () => {
    expect(
      await prepare([replaceRequest([{ path: '/currency/minorDigits', before: 0, after: 2 }])]),
    ).toMatchObject({ status: 'refused', reason: 'not-writable' });
    // A quantity may not claim it came from CAD; a new rate may not claim a source.
    expect(
      await prepare([
        replaceRequest([{ path: '/quantities/0/quality', before: 'manual', after: 'cad' }]),
      ]),
    ).toMatchObject({ status: 'refused' });
    const rate = {
      ...base.rates[0],
      id: 'forged',
      source: { snapshotKey: 'x', rowId: 'r', fieldId: 'f' },
    };
    expect(
      await prepare([
        {
          id: 'content.patch',
          version: '1.0.0',
          input: { ops: [{ op: 'add', path: '/rates/-', value: JSON.stringify(rate) }] },
        },
      ]),
    ).toMatchObject({ status: 'refused' });
    // A measured quantity keeps its value and unit (the source check compares the unit).
    const measured = structuredClone(base);
    Object.assign(measured.quantities[0], {
      quality: 'cad',
      source: {
        snapshotKey: 'cad',
        identity: 'part',
        metric: 'count',
        scope: 'whole',
        coverage: ['part'],
        extractionBasis: 'body',
      },
    });
    const edited = (change: (q: EstimateDocument['quantities'][number]) => void) => {
      const after = structuredClone(measured);
      change(after.quantities[0]);
      return estimateChangeProblems(measured, after);
    };
    expect(edited((q) => (q.unit = 'pair'))).toEqual([
      'quantity panel: a measured value and its unit change only through its override',
    ]);
    expect(edited((q) => (q.value = '2'))).toHaveLength(1);
    // Other fields of a measured quantity stay editable (only the model's validation remains).
    expect(edited((q) => (q.name = '板'))).toEqual([expect.stringMatching(/^estimate: /)]);
    // The model's own validation still applies (an unknown rate on a line).
    expect(
      await prepare([
        replaceRequest([{ path: '/lines/0/rateId', before: 'panel-price', after: 'missing' }]),
      ]),
    ).toMatchObject({ status: 'refused' });
  });
});
