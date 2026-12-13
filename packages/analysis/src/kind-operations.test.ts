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
import { verifyAnalysis, type AnalysisDocument } from '@editor-platform/analysis-core';
import { analysisKind } from '@editor-platform/analysis/kind';
import { ANALYSIS_SAMPLE_PIN } from './kind-operations';

const kind = analysisKind as unknown as PrepareKind<AnalysisDocument>;
const base = analysisKind.operations!.conformance!.content();
const prepare = async (operations: OperationRequest[], content = base) =>
  prepareOperations(
    kind,
    { content, base: { artifactId: 'a', contentHash: await contentHash(content) } },
    { id: 'p', summary: '', platform: 'oep@test', operations },
    reviewDiffOf(kind),
  );

describe('agent-operations-design O3c 計算・分析ノート operations', () => {
  it('pins its sample Data by the real content hash', async () => {
    const source = base.retainedSources[0];
    expect(await contentHash(source.nativeContent)).toBe(ANALYSIS_SAMPLE_PIN.contentHash);
    await expect(verifyAnalysis(base)).resolves.toBeDefined();
  });

  it('offers content.patch alone, into the recipe', () => {
    const registry = createKindRegistry([registerKind(analysisKind)]);
    expect(registry.operationsOf('analysis').map((d) => d.id)).toEqual(['content.patch']);
  });

  it('passes the shared conformance check on its own samples', async () => {
    expect(await kindConformanceProblems(kind)).toEqual([]);
  });

  it('changes the selected scenario in the example', async () => {
    const example = analysisKind.operations!.conformance!.example!(base, ['higher']);
    const ready = await prepare(example!.operations);
    if (ready.status !== 'ready') throw ready;
    expect(ready.result.scenarios[1].parameterValues.factor).toBe('3');
  });

  it('keeps runs and pinned Data closed and applies the model validation', async () => {
    expect(
      await prepare([
        replaceRequest([
          { path: '/inputs/0/selectedColumnIds', before: ['qty', 'price'], after: ['qty'] },
        ]),
      ]),
    ).toMatchObject({ status: 'refused' });
    expect(
      await prepare([replaceRequest([{ path: '/inputs/0/name', before: '売上', after: 'x' }])]),
    ).toMatchObject({ status: 'refused', reason: 'not-writable' });
    // A note block that points at a step is not a note.
    expect(
      await prepare([replaceRequest([{ path: '/blocks/0/targetId', before: null, after: 'x' }])]),
    ).toMatchObject({ status: 'refused' });
  });
});
