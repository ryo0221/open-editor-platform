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
import {
  certifiedId,
  findingBasis,
  prepareResearchEdit,
  sameMeaningHash,
  type ResearchContent,
  type ResearchEdit,
} from '@editor-platform/research-core';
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

  it('refuses the other stored confirmations and broken histories in a proposal (R10, R21)', async () => {
    const content = sampleResearch();
    const [, e2] = content.evidence;
    const set = content.questionSets[0]!;
    const [first, replaced] = content.transcripts;
    const current = content.transcripts[4]!;
    const quote = '承認がどこで止まったか分からない';
    const segment = current.segments.find((s) => s.text.includes(quote))!;
    const start = segment.text.indexOf(quote);
    const text = '申請業務は使いやすいですか';
    const questions = set.questions.map((q, i) => (i ? q : { ...q, text }));
    const draft = {
      id: 'd2',
      label: 'v2',
      state: 'draft' as const,
      supersedesId: set.id,
      questions: questions.map((q, i) =>
        i ? q : { ...q, sameMeaning: sameMeaningHash(set.questions[0]!, q) },
      ),
    };
    const { confirmed: _, ...f2 } = content.findings[1]!;
    const segments = [{ id: 's1', speaker: 'participant' as const, label: '', text: 'はい' }];
    const cases: [string, ResearchEdit[]][] = [
      ['confirmSameMeaning でだけ', [{ type: 'put', collection: 'questionSets', item: draft }]],
      [
        'rebind でだけ',
        [
          {
            type: 'put',
            collection: 'evidence',
            item: {
              codeIds: [],
              note: '',
              anchor: e2!.id,
              source: {
                kind: 'segment',
                transcriptId: current.id,
                segmentId: segment.id,
                start,
                end: start + quote.length,
                quote,
              },
            },
          },
        ],
      ],
      [
        'confirm でだけ',
        [
          {
            type: 'put',
            collection: 'findings',
            // The right hash, but nobody pressed the button.
            item: { ...f2, confirmed: findingBasis(content, content.findings[1]!) },
          },
        ],
      ],
      [
        '質問',
        [
          {
            type: 'put',
            collection: 'questionSets',
            item: { ...set, id: certifiedId.questionSet({ questions: [] }), questions: [] },
          },
        ],
      ],
      [
        '記録',
        [
          {
            type: 'put',
            collection: 'transcripts',
            item: { interviewId: replaced!.interviewId, supersedesId: replaced!.id, segments },
          },
        ],
      ],
      [
        '記録',
        [
          {
            type: 'put',
            collection: 'transcripts',
            item: { interviewId: first!.interviewId, segments },
          },
        ],
      ],
    ];
    for (const [reason, edits] of cases) {
      const result = await prepare(content, edits);
      expect(result, reason).toMatchObject({ status: 'refused', reason: 'command-failed' });
      expect((result as { message: string }).message).toContain(reason);
    }
  });

  it('takes a confirmation of the same meaning away with null once the words are back', async () => {
    const content = sampleResearch();
    const set = content.questionSets[0]!;
    const item = (text: string, sameMeaning?: null) => ({
      id: 'd2',
      label: 'v2',
      state: 'draft' as const,
      supersedesId: set.id,
      questions: set.questions.map((q, i) =>
        i ? q : { ...q, text, ...(sameMeaning === null && { sameMeaning }) },
      ),
    });
    const { after } = prepareResearchEdit(content, [
      { type: 'put', collection: 'questionSets', item: item('申請業務は使いやすいですか') },
      { type: 'confirmSameMeaning', questionSetId: 'd2', questionId: 'Q01' },
    ]);
    expect(after.questionSets[1]!.questions[0]!.sameMeaning).toBeDefined();
    const result = await prepare(after, [
      {
        type: 'put',
        collection: 'questionSets',
        item: item(set.questions[0]!.text, null),
      } as ResearchEdit,
    ]);
    expect(result.status).toBe('ready');
    const next = (result as { result: ResearchContent }).result;
    expect(next.questionSets[1]!.questions[0]).not.toHaveProperty('sameMeaning');
  });

  it('shows in the review that a merging rebind asks for a confirmation again (R10)', async () => {
    const content = sampleResearch();
    const e2 = content.evidence[1]!;
    const current = content.transcripts[4]!;
    const { source } = e2;
    if (source.kind !== 'segment') throw new Error('segment');
    const place = {
      transcriptId: current.id,
      segmentId: 's2',
      start: source.start,
      end: source.end,
    };
    const { after } = prepareResearchEdit(content, [
      { type: 'confirm', findingId: 'F2' },
      {
        type: 'put',
        collection: 'evidence',
        item: { codeIds: [], note: '', source: { ...source, ...place } },
      },
    ]);
    const result = await prepare(after, [{ type: 'rebind', evidenceId: e2.id, ...place }]);
    expect(result.status).toBe('ready');
    const next = (result as { result: ResearchContent }).result;
    expect(next.evidence).toHaveLength(after.evidence.length - 1);
    expect(
      researchProposalDiff
        .diff(after, next)
        .changes.find((c) => c.elementId === 'findings:F2' && c.property === '表示する状態'),
    ).toMatchObject({
      before: expect.stringContaining('根拠で支持（確認済み）'),
      after: expect.stringContaining('要再確認'),
    });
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
