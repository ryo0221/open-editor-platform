import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import {
  canonicalJson,
  commitVersion,
  contentHash,
  createArtifact,
  serializeArtifact,
  updateDraft,
  type Artifact,
} from '@editor-platform/artifact-core';
import {
  editBatchRequest,
  prepareOperations,
  recheckPrepared,
  type PrepareKind,
} from '@editor-platform/artifact-kinds/operations';
import { ReferenceResolver } from '@editor-platform/artifact-references';
import { nativeReferenceAdapters } from '@editor-platform/reference-adapters';
import { researchKind } from '@editor-platform/research/kind';
import {
  buildResearchEdit,
  certifiedId,
  parseResponsesCsv,
  prepareResearchEdit,
  researchInvalidReason,
  responsesCsv,
  staleEdit,
  type ResearchContent,
  type ResearchEdit,
} from '@editor-platform/research-core';
import { sampleResearch } from '@editor-platform/research-core/sample';
import { readImportFiles } from '../../app/import-artifact';
import { openStoredRecord } from '../../app/records';
import { createLocalSession, validContent, type StoredArtifact } from '../../model';

// R26: one table of edits with one expected result, sent through every entrance of a Host.
const kind = researchKind as unknown as PrepareKind<ResearchContent>;
const references = () =>
  new ReferenceResolver(
    {
      list: async () => [],
      subscribe: () => () => {},
      read: async () => {
        throw new Error('no reads');
      },
    },
    nativeReferenceAdapters,
  );
const start = (): ResearchContent => {
  const content = sampleResearch();
  content.participants.push({ id: 'P13', pseudonym: '参加者 P13', attributes: {} });
  return content;
};
const base = start();
const [e1, e2] = base.evidence as [ResearchContent['evidence'][0], ResearchContent['evidence'][0]];
const set = base.questionSets[0]!;
const response = base.responses[0]!;
const withoutId = <T extends { id: string }>({ id: _, ...rest }: T) => rest;
const rebind: ResearchEdit = {
  type: 'rebind',
  evidenceId: e2.id,
  transcriptId: base.transcripts[4]!.id,
  segmentId: 's2',
  start: e2.source.start,
  end: e2.source.end,
};
const outOfScale = {
  key: 'R-13',
  participantId: 'P13',
  questionSetId: set.id,
  answers: [{ questionId: 'Q01', value: 9 }],
};

const twice = () => [
  { attribute: 'role', values: ['申請者'] },
  { attribute: 'role', values: ['承認者'] },
];

const session = (content = start()) => createLocalSession(content);
const baseOf = async (content: ResearchContent) =>
  ({ contentHash: await contentHash(content) }) as Parameters<typeof prepareOperations>[1]['base'];
const propose = async (content: ResearchContent, ...batches: ResearchEdit[][]) =>
  prepareOperations(
    kind,
    { content, base: await baseOf(content) },
    {
      id: 'p',
      summary: '試験',
      operations: batches.map((edits) => editBatchRequest('research.edits', edits)),
      platform: 'test',
    },
  );
const reasonOf = async (work: () => unknown): Promise<string> => {
  try {
    await work();
    return '';
  } catch (error) {
    return (error as Error).message;
  }
};
const file = (artifact: object) => new File([JSON.stringify(artifact)], 'research.json');
const artifactOf = (content: ResearchContent) =>
  createArtifact('research', '調査', content) as Artifact<ResearchContent>;

/** `broken` is the same mistake already written into a file or a stored record. */
const refused: {
  name: string;
  reason: string;
  edits: ResearchEdit[];
  broken?: (content: ResearchContent) => void;
}[] = [
  {
    name: 'an answer outside the scale (K1)',
    reason: 'Q01',
    edits: [{ type: 'put', collection: 'responses', item: outOfScale }],
    broken: (c) =>
      c.responses.push({ ...outOfScale, id: certifiedId.response(outOfScale) } as never),
  },
  {
    name: 'an answer rewritten under its old ID (K2)',
    reason: 'IDが内容と一致しません',
    edits: [
      { type: 'remove', collection: 'responses', id: response.id },
      {
        type: 'put',
        collection: 'responses',
        item: { ...response, answers: [{ questionId: 'Q01', value: 5 }] },
      },
    ],
    broken: (c) => {
      c.responses[0]!.answers = [{ questionId: 'Q01', value: 5 }];
    },
  },
  {
    name: 'a published question with other words (K2)',
    reason: 'IDが内容と一致しません',
    edits: [
      {
        type: 'put',
        collection: 'questionSets',
        item: {
          ...set,
          questions: set.questions.map((q) => (q.id === 'Q03' ? { ...q, text: '別の質問' } : q)),
        },
      },
    ],
    broken: (c) => {
      c.questionSets[0]!.questions[2]!.text = '別の質問';
    },
  },
  {
    name: 'a finding with evidence that does not exist (K1)',
    reason: 'ev.none',
    edits: [
      {
        type: 'put',
        collection: 'findings',
        item: { ...base.findings[0]!, supportIds: ['ev.none'] },
      },
    ],
    broken: (c) => {
      c.findings[0]!.supportIds = ['ev.none'];
    },
  },
  {
    name: 'two conditions on one attribute (K1)',
    reason: '同じ属性の条件が2つ',
    edits: [
      {
        type: 'put',
        collection: 'namedViews',
        item: { ...base.namedViews[0]!, filters: twice() },
      },
    ],
    broken: (c) => {
      c.namedViews[0]!.filters = twice();
    },
  },
  {
    name: 'a confirmation written by put (T2)',
    reason: 'confirm',
    edits: [
      {
        type: 'put',
        collection: 'findings',
        item: { ...base.findings[2]!, confirmed: base.findings[0]!.confirmed ?? 'x' } as never,
      },
    ],
  },
  {
    name: 'new evidence on a replaced transcript (T1)',
    reason: '置き換えられた記録',
    edits: [
      {
        type: 'put',
        collection: 'evidence',
        item: {
          codeIds: [],
          note: '',
          source: {
            kind: 'segment',
            transcriptId: base.transcripts[1]!.id,
            segmentId: 's4',
            start: 0,
            end: 1,
            quote: '今',
          },
        },
      },
    ],
  },
  {
    name: 'a transcript removed without its interview (T3)',
    reason: '記録だけを削除できません',
    edits: [
      { type: 'remove', collection: 'transcripts', id: base.transcripts[4]!.id, detach: true },
    ],
  },
  {
    name: 'removal of an element in use (K4)',
    reason: '参照',
    edits: [{ type: 'remove', collection: 'evidence', id: e1.id }],
  },
];

describe('the same refusal at every entrance', () => {
  it.each(refused)('$name', async ({ reason, edits, broken }) => {
    const local = session();
    const before = canonicalJson(local.content);
    // The screen, and a Host that builds a command by itself.
    const shown = await reasonOf(() =>
      prepareResearchEdit(local.content as ResearchContent, edits),
    );
    expect(shown).toContain(reason);
    const built = await reasonOf(() =>
      local.execute(buildResearchEdit(local.content as ResearchContent, edits) as never),
    );
    // K3 compares the start and end of a whole edit: a proposal is judged as one, a command is not.
    if (built) expect(built).toBe(shown);
    else local.undo();
    expect(canonicalJson(local.content)).toBe(before);

    const proposal = await propose(local.content as ResearchContent, edits);
    expect(proposal.status).toBe('refused');
    expect((proposal as { message: string }).message).toContain(reason);
    expect(canonicalJson(local.content)).toBe(before);

    if (!broken) return;
    const content = start();
    broken(content);
    const invalid = researchInvalidReason(content)!;
    expect(invalid).toContain(reason);
    expect(shown).toBe(invalid);
    expect(validContent('research', content)).toBe(false);
    expect(researchKind.validate(content)).toBe(false);
    const good = await commitVersion(artifactOf(start()), null, null);
    const badDraft = updateDraft(good, content);
    const badVersion = {
      ...good,
      versions: [{ ...good.versions[0]!, content, contentHash: await contentHash(content) }],
    };
    const context = { exists: () => false, references: references() };
    for (const bad of [badDraft, badVersion])
      expect(await reasonOf(() => readImportFiles([file(bad)], context))).toBe(invalid);
    const stored = (value: object) => ({ ...value, annotations: [] }) as unknown as StoredArtifact;
    expect(await reasonOf(() => openStoredRecord(stored(badDraft), references()))).toBe(invalid);
    expect(await reasonOf(() => openStoredRecord(stored(badVersion), references()))).toBe(
      'Invalid stored version',
    );
  });

  it('gives a CSV row the reason that the same answer gets elsewhere', async () => {
    const csv =
      'response_key,participant_id,question_set_id,question_id,value,missing,excluded_reason\r\n' +
      `R-13,P13,${set.id},Q01,9,,\r\n`;
    const content = start();
    const shown = await reasonOf(() =>
      prepareResearchEdit(content, parseResponsesCsv(content, csv)),
    );
    expect(shown).toBe(await reasonOf(() => prepareResearchEdit(content, refused[0]!.edits)));
    expect(shown).not.toBe('');
  });

  it('refuses two batches in one proposal, whatever they hold', async () => {
    const move: ResearchEdit = { type: 'order', collection: 'themes', ids: ['T3', 'T1', 'T2'] };
    const result = await propose(start(), [move], [rebind]);
    expect(result.status).toBe('refused');
    expect((result as { message: string }).message).toContain('one research.edits');
  });
});

const accepted: { name: string; edits: ResearchEdit[] }[] = [
  {
    name: 'moving a card',
    edits: [
      { type: 'put', collection: 'placements', item: { ...base.placements[0]!, themeId: 'T2' } },
    ],
  },
  { name: 'rebinding evidence', edits: [rebind] },
  {
    name: 'correcting an answer',
    edits: [
      { type: 'remove', collection: 'responses', id: base.responses[1]!.id },
      {
        type: 'put',
        collection: 'responses',
        item: {
          ...withoutId(base.responses[1]!),
          answers: base.responses[1]!.answers.map((a) =>
            a.questionId === 'Q01' ? { questionId: 'Q01', value: 3 } : a,
          ),
        },
      },
    ],
  },
  { name: 'confirming a finding', edits: [{ type: 'confirm', findingId: 'F2' }] },
  { name: 'merging themes', edits: [{ type: 'mergeThemes', from: 'T3', into: 'T1' }] },
];
describe('the same result at every entrance', () => {
  it.each(accepted)('$name, then Undo, save, export, import and open', async ({ edits }) => {
    const local = session();
    const before = canonicalJson(local.content);
    const prepared = prepareResearchEdit(local.content as ResearchContent, edits);
    local.execute(prepared.command as never);
    const after = canonicalJson(local.content);
    expect(after).toBe(canonicalJson(prepared.after));
    expect(after).not.toBe(before);
    expect(canonicalJson(local.undo())).toBe(before);
    expect(canonicalJson(local.redo())).toBe(after);

    const other = session();
    const proposal = await propose(other.content as ResearchContent, edits);
    if (proposal.status !== 'ready') throw new Error(proposal.message);
    const checked = await recheckPrepared(
      kind,
      proposal.record,
      {
        content: other.content as ResearchContent,
        base: await baseOf(other.content as ResearchContent),
      },
      'test',
    );
    expect(checked.ok).toBe(true);
    expect(canonicalJson(other.execute(proposal.command as never))).toBe(after);

    // V1 has the start, V2 the result; both come back unchanged, and V1 can be restored.
    const v1 = await commitVersion(artifactOf(start()), null, null);
    const v2 = await commitVersion(updateDraft(v1, local.content as ResearchContent), null, null);
    const [record] = await readImportFiles([new File([serializeArtifact(v2)], 'a.json')], {
      exists: () => false,
      references: references(),
    });
    expect(record!.versions.map((v) => v.contentHash)).toEqual(
      v2.versions.map((v) => v.contentHash),
    );
    expect(record!.versions.map((v) => canonicalJson(v.content))).toEqual([before, after]);
    const opened = await openStoredRecord(record!, references());
    expect(canonicalJson(opened.content)).toBe(after);
    const restored = createLocalSession(record!.versions[0]!.content);
    expect(canonicalJson(restored.content)).toBe(before);
  });
});

describe('a prepared edit after another change', () => {
  const themes: ResearchEdit = { type: 'order', collection: 'themes', ids: ['T3', 'T1', 'T2'] };
  const csvEdits = (content: ResearchContent) => {
    const source = responsesCsv(content);
    const [last] = content.responses.slice(-1);
    const removed = prepareResearchEdit(content, [
      { type: 'remove', collection: 'responses', id: last!.id, detach: true },
    ]).after;
    const lines = source.split('\r\n');
    const rows = [lines[0], ...lines.filter((l) => l.includes(last!.key)), ''].join('\r\n');
    return { removed, edits: parseResponsesCsv(removed, rows, { decodeFormulaGuard: true }) };
  };
  it('is refused from the screen, a CSV file and a proposal, and keeps the later change', async () => {
    const { removed, edits } = csvEdits(start());
    for (const [content, later] of [
      [start(), [rebind]],
      [removed, edits],
    ] as const) {
      const local = createLocalSession(content);
      const current = () => local.content as ResearchContent;
      const screen = prepareResearchEdit(current(), later).command;
      const proposal = await propose(current(), [...later]);
      if (proposal.status !== 'ready') throw new Error(proposal.message);

      local.execute(prepareResearchEdit(current(), [themes]).command as never);
      const kept = canonicalJson(local.content);
      expect(await reasonOf(() => local.execute(screen as never))).toBe(staleEdit);
      expect(await reasonOf(() => local.execute(proposal.command as never))).toContain(
        'not the version the proposal was prepared from',
      );
      // Restoring another version opens a session of its own; the old command does not fit there.
      const restored = createLocalSession(structuredClone(local.content));
      expect(await reasonOf(() => restored.execute(screen as never))).toBe(staleEdit);
      expect(canonicalJson(restored.content)).toBe(kept);
      const checked = await recheckPrepared(
        kind,
        proposal.record,
        { content: current(), base: await baseOf(current()) },
        'test',
      );
      expect(checked).toMatchObject({ ok: false, reason: 'stale-source' });
      expect(canonicalJson(local.content)).toBe(kept);
      expect(canonicalJson(local.undo())).toBe(canonicalJson(content));

      // One prepared again on what is shown now passes, and only once.
      const again = prepareResearchEdit(current(), later).command;
      local.execute(again as never);
      const done = canonicalJson(local.content);
      expect(await reasonOf(() => local.execute(again as never))).toBe(staleEdit);
      expect(canonicalJson(local.content)).toBe(done);
    }
  });
});
