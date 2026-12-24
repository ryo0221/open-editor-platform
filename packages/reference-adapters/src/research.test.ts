import { describe, expect, it } from 'vitest';
import { contentHash } from '@editor-platform/artifact-core';
import {
  ReferenceError,
  ReferenceResolver,
  type ReferenceSnapshot,
  type ReferenceTarget,
} from '@editor-platform/artifact-references';
import { sampleResearch } from '@editor-platform/research-core/sample';
import {
  emptyResearchContent,
  isResearchContent,
  prepareResearchEdit,
  type ResearchContent,
} from '@editor-platform/research-core';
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
const draw = (target: ReferenceTarget, content = sampleResearch(), raw = false) => {
  const snapshot = snapshotOf(content);
  adapter.validate(snapshot);
  const { src } = adapter.project(snapshot, target) as { src: string };
  const svg = Buffer.from(src.slice(src.indexOf(',') + 1), 'base64').toString();
  return raw ? svg : svg.replace(/(<[^>]*>)+/g, '|');
};
/** Every text with the box that clips it: the room it has, and the baseline of its last line. */
const clipped = (svg: string) =>
  [
    ...svg.matchAll(/<clipPath id="(text-[^"]+)">.*?<rect([^>]*)>.*?url\(#\1\)"[^>]*>(.*?)<\/g>/gs),
  ].map(([, , rect, inner]) => {
    const box = (name: string) => Number(new RegExp(` ${name}="([^"]+)"`).exec(rect!)![1]);
    const lines = [...inner!.matchAll(/<tspan x="[^"]+" y="([^"]+)"/g)].map((m) => Number(m[1]));
    return {
      text: inner!.replace(/<[^>]*>/g, ''),
      lines: lines.length,
      top: box('y'),
      bottom: box('y') + box('height'),
      last: Math.max(...lines),
    };
  });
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

  it('gives long option labels and crowded cells the height they need', () => {
    const label = '承認の状態が今どこで止まっているのか分からず毎回聞くこと・その';
    const options = ['一', '二', '三'].map((end, i) => ({ id: `o${i}`, label: label + end }));
    const question = {
      id: 'Q1',
      lineageId: 'Q1-line',
      text: '問い',
      required: false,
      hypothesisIds: [],
      type: 'multi' as const,
      options,
    };
    const set = { id: 'd', label: '', state: 'draft' as const, questions: [question] };
    const { after, moves } = prepareResearchEdit(emptyResearchContent('長い選択肢'), [
      { type: 'put', collection: 'questionSets', item: set },
      { type: 'publish', questionSetId: 'd' },
    ]);
    after.namedViews = [
      {
        id: 'V',
        label: '',
        lineageId: 'Q1-line',
        questionSetIds: [moves[0]!.to.elementId],
        filters: [],
        base: 'valid',
      },
    ];
    const texts = clipped(draw({ kind: 'research-aggregate', viewId: 'V' }, after, true));
    const labels = texts.filter((t) => t.text.startsWith('承認の状態'));
    expect(labels.map((t) => t.text)).toEqual(options.map((o) => o.label));
    labels.forEach((t, i) => {
      expect(t.lines).toBe(3);
      expect(t.last).toBeLessThan(t.bottom);
      if (i) expect(t.top).toBeGreaterThanOrEqual(labels[i - 1]!.bottom);
    });

    const content = sampleResearch();
    const [action] = content.actions;
    content.actions = Array.from({ length: 60 }, (_, i) => ({
      ...action!,
      id: `A${i}`,
      impact: 5,
      effort: 1,
      measures: [],
    }));
    const cell = clipped(
      draw({ kind: 'research-priority', viewId: 'actions' }, content, true),
    ).find((t) => t.text.startsWith('1・2・34・5・6'))!;
    expect(cell).toMatchObject({ lines: 20 });
    expect(cell.text.endsWith('58・59・60')).toBe(true);
    expect(cell.last).toBeLessThan(cell.bottom);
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

  it('refuses a result with two answers of one person, and more than 100 rows or 30 columns', () => {
    const content = sampleResearch();
    const [set] = content.questionSets;
    const drafted = prepareResearchEdit(content, [
      {
        type: 'put',
        collection: 'questionSets',
        item: { ...set!, id: 'd2', state: 'draft', supersedesId: set!.id },
      },
      { type: 'publish', questionSetId: 'd2' },
    ]);
    const second = drafted.moves[0]!.to.elementId;
    const { after: overlap } = prepareResearchEdit(drafted.after, [
      {
        type: 'put',
        collection: 'responses',
        item: { key: 'again', participantId: 'P05', questionSetId: second, answers: [] },
      },
      {
        type: 'put',
        collection: 'namedViews',
        item: { ...content.namedViews[0]!, questionSetIds: [set!.id, second] },
      },
    ]);
    const V1 = { kind: 'research-aggregate', viewId: 'V1' };
    expect(() => draw(V1, overlap)).toThrow('P05');
    expect(refusal(() => draw(V1, overlap))).toBe('error');

    const findings = (count: number) => {
      const c = sampleResearch();
      c.actions = [];
      c.findings = Array.from({ length: count }, (_, i) => ({
        ...sampleResearch().findings[2]!,
        id: `F${i}`,
      }));
      return () => draw({ kind: 'research-findings', viewId: 'findings' }, c);
    };
    expect(refusal(findings(100))).toBe('drawn');
    expect(findings(101)).toThrow('100行・30列');

    // One column for the attribute, one for the denominator, and one for each choice.
    const choices = (count: number) => {
      const c = emptyResearchContent('列の上限');
      c.study.attributes = [{ key: 'role', label: '役割' }];
      const question = {
        id: 'Q1',
        lineageId: 'Q1-line',
        text: '問い',
        required: false,
        hypothesisIds: [],
        type: 'multi' as const,
        options: Array.from({ length: count }, (_, i) => ({ id: `o${i}`, label: `${i}` })),
      };
      const { after, moves } = prepareResearchEdit(c, [
        {
          type: 'put',
          collection: 'questionSets',
          item: { id: 'd', label: '', state: 'draft', questions: [question] },
        },
        { type: 'publish', questionSetId: 'd' },
      ]);
      after.namedViews.push({
        id: 'V1',
        label: '',
        lineageId: 'Q1-line',
        questionSetIds: [moves[0]!.to.elementId],
        filters: [],
        crossBy: { attribute: 'role' },
        base: 'valid',
      });
      return () => draw(V1, after);
    };
    expect(refusal(choices(28))).toBe('drawn');
    expect(choices(29)).toThrow('100行・30列');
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
