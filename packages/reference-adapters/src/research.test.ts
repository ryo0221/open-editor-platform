import { describe, expect, it } from 'vitest';
import { contentHash } from '@editor-platform/artifact-core';
import {
  ReferenceError,
  ReferenceResolver,
  type ReferenceSnapshot,
  type ReferenceTarget,
} from '@editor-platform/artifact-references';
import { sampleResearch } from '@editor-platform/research-core/sample';
import { isResearchContent, type ResearchContent } from '@editor-platform/research-core';
import { researchReferenceAdapter as adapter } from './research';

const snapshotOf = (content: ResearchContent): ReferenceSnapshot => ({
  artifactId: 'study',
  domain: 'research',
  versionId: 'v1',
  revision: 1,
  contentHash: 'hash',
  content,
  dependencies: [],
});
const draw = (target: ReferenceTarget, content = sampleResearch()) => {
  const snapshot = snapshotOf(content);
  adapter.validate(snapshot);
  const { src } = adapter.project(snapshot, target) as { src: string };
  const svg = Buffer.from(src.slice(src.indexOf(',') + 1), 'base64').toString();
  return svg.replace(/(<[^>]*>)+/g, '|');
};
const refusal = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return (error as { status?: string }).status;
  }
  return 'drawn';
};

describe('research references (R12, R25)', () => {
  it('draws a named view with every count and its denominator', () => {
    const plain = draw({ kind: 'research-aggregate', viewId: 'V1' });
    for (const text of ['満足度の分布', '対象 n=12・有効 n=10・欠損 n=2・除外 n=0', '30.0%', '3.0'])
      expect(plain).toContain(text);
    expect(draw({ kind: 'research-aggregate', viewId: 'V2' })).toContain('（属性なし）');
  });

  it('draws the findings with their derived state and the rated and unrated actions', () => {
    const findings = draw({ kind: 'research-findings', viewId: 'findings' });
    for (const text of ['根拠で支持', '要再確認', '仮説']) expect(findings).toContain(text);
    expect(draw({ kind: 'research-priority', viewId: 'actions' })).toContain('未評価');
  });

  it('shows a dash, not a zero, where nothing can be calculated', () => {
    const content = sampleResearch();
    content.exclusions = content.responses
      .filter((r) => r.answers.some((a) => a.questionId === 'Q06'))
      .map((r, i) => ({ id: `N${i}`, responseId: r.id, questionId: 'Q06', reason: '試験' }));
    const { crossBy: _, ...view } = content.namedViews[0]!;
    content.namedViews.push({ ...view, id: 'V3', lineageId: 'Q06-line' });
    const text = draw({ kind: 'research-aggregate', viewId: 'V3' }, content);
    expect(text).toContain('有効 n=0');
    expect(text).toContain('|—|');
  });

  it('refuses missing views, other targets, an unsound version and results that do not exist', () => {
    expect(adapter.modes).toEqual(['fixed']);
    expect(refusal(() => draw({ kind: 'research-aggregate', viewId: 'none' }))).toBe(
      'missing-target',
    );
    expect(refusal(() => draw({ kind: 'table', viewId: 'V1' }))).toBe('unsupported');
    expect(refusal(() => draw({ kind: 'research-findings', viewId: 'F1' }))).toBe('unsupported');
    expect(
      refusal(() => draw({ kind: 'research-priority', viewId: 'actions', rowIds: ['A1'] })),
    ).toBe('unsupported');
    const broken = sampleResearch();
    broken.placements[0]!.themeId = 'none';
    expect(refusal(() => draw({ kind: 'research-findings', viewId: 'findings' }, broken))).toBe(
      'error',
    );
  });

  it('works with the shared resolver: fixed only, up to its size, and hidden without access', async () => {
    let content = sampleResearch();
    let allowed = true;
    const resolver = new ReferenceResolver(
      {
        list: async () => [],
        subscribe: () => () => {},
        checkAccess: () => {
          if (!allowed) throw new ReferenceError('forbidden', '参照権限がありません');
        },
        read: async () => ({ ...snapshotOf(content), contentHash: await contentHash(content) }),
      },
      [adapter],
    );
    const source = {
      artifactId: 'study',
      domain: 'research',
      target: { kind: 'research-aggregate', viewId: 'V1' },
    };
    const reference = await resolver.create(source, 'fixed');
    const drawn = await resolver.refresh(reference);
    expect(drawn.status).toBe('ready');
    await expect(resolver.create(source, 'follow')).rejects.toMatchObject({
      status: 'unsupported',
    });

    // The kept version draws the same picture after the named view is gone from the source.
    content = { ...content, namedViews: [], findings: [] };
    expect((await resolver.refresh(reference)).projection).toEqual(drawn.projection);
    await expect(resolver.create(source, 'fixed')).rejects.toBeInstanceOf(ReferenceError);

    allowed = false;
    const lost = await resolver.refresh(reference);
    expect(lost).toEqual({ status: 'forbidden', message: '参照権限がありません' });
    allowed = true;
    content = sampleResearch();
    for (let i = 0; i < 800; i++)
      content.participants.push({ id: `Z${i}`, pseudonym: 'あ'.repeat(1000), attributes: {} });
    expect(isResearchContent(content)).toBe(true);
    await expect(resolver.create(source, 'fixed')).rejects.toThrow('資源上限超過');
  });
});
