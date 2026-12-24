import { describe, expect, it } from 'vitest';
import { registerKind, kindDisplayConformanceReport } from '@editor-platform/artifact-kinds';
import {
  kindConformanceReport,
  editBatchRequest,
  prepareOperations,
  type PrepareKind,
} from '@editor-platform/artifact-kinds/operations';
import { contentHash } from '@editor-platform/artifact-core';
import { sampleResearch } from '@editor-platform/research-core/sample';
import type { ResearchContent, ResearchEdit } from '@editor-platform/research-core';
import { researchKind } from './kind';
import { researchProposalDiff } from './kind-operations';

const kind = registerKind(researchKind) as unknown as PrepareKind<ResearchContent>;
const prepare = async (content: ResearchContent, ...batches: ResearchEdit[][]) =>
  prepareOperations(
    kind,
    {
      content,
      base: { contentHash: await contentHash(content) } as Parameters<
        typeof prepareOperations
      >[1]['base'],
    },
    {
      id: 'p1',
      summary: '試験',
      operations: batches.map((edits) => editBatchRequest('research.edits', edits)),
      platform: 'test',
    },
  );

describe('research kind', () => {
  it('conforms to the shared operation rules', async () => {
    const report = await kindConformanceReport(kind);
    expect(report?.problems).toEqual([]);
  });

  it('counts each change in its unit; observations cannot be changed, only added or removed', async () => {
    const report = await kindDisplayConformanceReport(kind as never);
    expect(report.problems).toEqual([]);
    const notPassed = Object.entries(report.unitChecks).flatMap(([unit, c]) =>
      (['added', 'changed', 'removed'] as const)
        .filter((name) => c[name] !== 'pass')
        .map((name) => `${unit} ${name} ${c[name]}`),
    );
    expect(notPassed).toEqual(['responses changed not-run', 'transcripts changed not-run']);
  });

  it('refuses two batches in one proposal and leaves the content as it was (R10)', async () => {
    const content = sampleResearch();
    const before = await contentHash(content);
    const edit: ResearchEdit = { type: 'remove', collection: 'actions', id: 'A4' };
    expect(await prepare(content, [edit], [edit])).toMatchObject({ status: 'refused' });
    expect((await prepare(content, [edit])).status).toBe('ready');
    expect(await contentHash(content)).toBe(before);
  });

  it('refuses a proposal that rewrites an observation or a stored confirmation (R10, N10)', async () => {
    const content = sampleResearch();
    const response = content.responses[0]!;
    const changed = {
      ...response,
      answers: response.answers.map((a) =>
        a.questionId === 'Q01' ? { ...a, value: a.value === 1 ? 2 : 1 } : a,
      ),
    } as typeof response;
    const interview = content.interviews[0]!;
    const finding = content.findings[1]!;
    const refused: ResearchEdit[][] = [
      [{ type: 'put', collection: 'responses', item: changed }],
      [
        { type: 'remove', collection: 'responses', id: response.id },
        { type: 'put', collection: 'responses', item: changed },
      ],
      [{ type: 'put', collection: 'interviews', item: { ...interview, participantId: 'P09' } }],
      [
        {
          type: 'put',
          collection: 'findings',
          item: { ...finding, confirmed: content.findings[0]!.confirmed! },
        },
      ],
    ];
    for (const edits of refused) {
      const result = await prepare(content, edits);
      expect(result).toMatchObject({ status: 'refused', reason: 'command-failed' });
      expect((result as { message: string }).message).toMatch(/[ぁ-ん]/);
    }
  });

  it('shows the derived state and the words around a quote in the review diff', () => {
    const before = sampleResearch();
    const after = structuredClone(before);
    after.findings[0]!.statement = '別の文';
    const { changes } = researchProposalDiff.diff(before, after);
    expect(changes.map((c) => [c.elementId, c.property])).toEqual([
      ['findings:F1', 'statement'],
      ['findings:F1', '表示する状態'],
    ]);
    expect(changes[1]).toMatchObject({
      before: expect.stringContaining('根拠で支持（確認済み）'),
      after: expect.stringContaining('要再確認'),
    });
    const removed = structuredClone(before);
    removed.placements = [];
    removed.evidence.pop();
    const evidence = researchProposalDiff
      .diff(before, removed)
      .changes.find((c) => c.elementId.startsWith('evidence:'));
    expect(evidence?.before).toMatchObject({ 発言の文脈: expect.stringContaining('\n') });
  });
});
