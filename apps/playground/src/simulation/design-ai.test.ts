import { describe, expect, it } from 'vitest';
import {
  bracketDesignFixture,
  designRecordFixtures,
  parseRequirementDraft,
  proposerInput,
  ruleRequirementExtractor,
  validateProposal,
} from '@editor-platform/simulation-core';
import {
  aiDesignProposer,
  aiRequirementExtractor,
  designAiClient,
  designAiLabel,
  designAiName,
  measuredProposal,
  quoteSpan,
  quotedRequirementDraft,
  readDesignAiStatus,
} from './design-ai';
import { designAiOptions } from './design-ai-options';

const text = bracketDesignFixture('demo').record.requirement.sourceText;
/** What a model answers for the demo text: quotes, no positions. */
const modelDraft = {
  objective: { metric: 'mass', sense: 'minimize', quote: 'できるだけ軽く' },
  constraints: [
    { metric: 'max-displacement', bound: 'max', value: 0.5, unit: 'mm', quote: '0.5 mm以下' },
    { metric: 'yield-safety-factor', bound: 'min', value: 2, unit: '', quote: '2以上' },
  ],
  loads: [
    { role: 'load-face', value: 500, unit: 'N', direction: { x: 1, y: 0, z: 0 }, quote: '500 N' },
  ],
  fixtures: [{ role: 'mount-face', quote: '取付面をボルトで固定し' }],
  material: {
    name: 'A6061-T6相当',
    youngsModulus: null,
    poissonsRatio: null,
    density: null,
    yield: null,
    strengthSource: null,
    conditions: null,
  },
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

describe('design AI service, the Playground side', () => {
  it('places a quote only where the text has it exactly once (code points)', () => {
    expect(quoteSpan('𠮷は500 N、他は5 N', '500 N')).toEqual([2, 7]);
    expect(quoteSpan('5 Nと5 N', '5 N')).toBeUndefined();
    expect(quoteSpan('500 N', '600 N')).toBeUndefined();
    expect(quoteSpan('500 N', '')).toBeUndefined();
    expect(quoteSpan('500 N', 5)).toBeUndefined();
  });

  it("reads a model's answer for the demo text as the rule reader reads the text", async () => {
    const viaAi = parseRequirementDraft(text, quotedRequirementDraft(text, modelDraft));
    const viaRule = parseRequirementDraft(text, await ruleRequirementExtractor()(text));
    expect(viaAi.issues).toEqual([]);
    expect(viaAi.draft?.objective).toEqual({ metric: 'mass', sense: 'minimize' });
    expect(viaAi.draft?.constraints.map((c) => [c.metric, c.bound, c.value])).toEqual(
      viaRule.draft?.constraints.map((c) => [c.metric, c.bound, c.value]),
    );
    expect(viaAi.draft?.loads.map((l) => [l.role, l.magnitudeN, l.direction])).toEqual([
      ['load-face', 500, [1, 0, 0]],
    ]);
    expect(viaAi.draft?.fixtures.map((f) => [f.role, f.kind])).toEqual([['mount-face', 'fixed']]);
    // The material's values are not in the text: the model's name brings none with it.
    expect(viaAi.draft?.material.yieldMPa).toBeNull();
    expect(viaAi.draft?.open).toEqual([]);
  });

  it('keeps nothing of an answer the text does not carry', () => {
    const invented = {
      ...modelDraft,
      constraints: [
        // A number that is not in its quote, and a quote that is not in the text.
        { metric: 'max-displacement', bound: 'max', value: 0.3, unit: 'mm', quote: '0.5 mm以下' },
        { metric: 'yield-safety-factor', bound: 'min', value: 3, unit: '', quote: '3以上' },
      ],
      material: {
        ...modelDraft.material,
        yield: { value: 275, unit: 'MPa', quote: '耐力275 MPa' },
      },
    };
    const { draft, issues } = parseRequirementDraft(text, quotedRequirementDraft(text, invented));
    expect(issues).toEqual([]);
    expect(draft?.constraints.map((c) => c.value)).toEqual([null, null]);
    expect(draft?.material.yieldMPa).toBeNull();
    expect(draft?.open.map((o) => [o.field, o.kind])).toEqual([
      ['constraints[0].value', 'conflict'],
      ['constraints[1].value', 'ambiguous'],
      ['material.yieldMPa', 'ambiguous'],
    ]);
    // An objective whose quote the text does not have (or has twice) is not taken.
    for (const quote of ['軽量化を最優先', '面'])
      expect(
        parseRequirementDraft(
          text,
          quotedRequirementDraft(text, {
            ...modelDraft,
            objective: { ...modelDraft.objective, quote },
          }),
        ).draft?.objective,
      ).toBeNull();
    // An answer of another shape is refused whole.
    expect(
      parseRequirementDraft(text, quotedRequirementDraft(text, { ...modelDraft, limits: {} }))
        .draft,
    ).toBeUndefined();
    expect(parseRequirementDraft(text, quotedRequirementDraft(text, 'ok')).draft).toBeUndefined();
  });

  it("takes the unmet constraints from the measured parent, not from the model's answer", () => {
    const { record, resolved } = designRecordFixtures({ solved: true });
    const input = proposerInput(record, resolved);
    const parent = input.generations.find((g) => g.state === 'evaluated' && g.verdict === 'fail')!;
    const variable = input.variables[0]!;
    const to = Number(((variable.min + variable.max) / 2 + 0.137).toFixed(3));
    const answer = {
      parent: parent.id,
      changes: [{ parameterId: variable.parameterId, to, reason: '変位が上限を超えているため' }],
      unmet: ['made-up'],
      rationale: '剛性を上げる。',
      predicted: { mass: null, 'max-displacement': 0.4, 'yield-safety-factor': null },
    };
    const raw = measuredProposal(input, answer) as Record<string, unknown>;
    expect(raw.unmet).toEqual(parent.unmet);
    expect(raw.predicted).toEqual({ 'max-displacement': 0.4 });
    const checked = validateProposal(record, resolved, raw);
    expect(checked.ok && checked.proposal.unmet).toEqual(parent.unmet);
    // What the model may not say is still refused by the shared check.
    const forbidden = validateProposal(
      record,
      resolved,
      measuredProposal(input, { ...answer, verdict: 'pass' }),
    );
    expect(forbidden).toMatchObject({ ok: false, reasons: ['forbidden-key'] });
    const outside = validateProposal(
      record,
      resolved,
      measuredProposal(input, {
        ...answer,
        changes: [{ parameterId: variable.parameterId, to: variable.max + 1, reason: '' }],
      }),
    );
    expect(outside).toMatchObject({ ok: false, reasons: ['out-of-range'] });
  });

  it('asks the one service for both tasks and reports a failure as a failure', async () => {
    const calls: { url: string; body?: unknown }[] = [];
    const answers: Response[] = [
      json({ available: true, kind: 'ai', provider: 'anthropic', model: 'claude-opus-5-6' }),
      json({ kind: 'ai', provider: 'anthropic', model: 'claude-opus-5-6', output: modelDraft }),
      json({
        kind: 'ai',
        provider: 'anthropic',
        model: 'claude-opus-5-6',
        output: { parent: 'G9' },
      }),
      json({ error: 'provider-failed', code: 'refusal' }, 502),
      new Response('<html>', { status: 200, headers: { 'Content-Type': 'text/html' } }),
    ];
    const client = designAiClient(async (url, init) => {
      calls.push({
        url: String(url),
        ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
      });
      return answers.shift()!;
    }, '/ai');
    expect(await client.status()).toEqual({
      available: true,
      kind: 'ai',
      provider: 'anthropic',
      model: 'claude-opus-5-6',
    });
    const draft = parseRequirementDraft(text, await aiRequirementExtractor(client)(text));
    expect(draft.draft?.loads[0]?.magnitudeN).toBe(500);
    const { record, resolved } = designRecordFixtures({ solved: true });
    const input = proposerInput(record, resolved);
    expect(await aiDesignProposer(client)(input)).toEqual({ parent: 'G9' });
    await expect(aiDesignProposer(client)(input)).rejects.toThrow('design-ai-refusal');
    // A static build answers the path with a page: there is no service.
    expect(await client.status()).toEqual({ available: false, reason: 'no-service' });
    expect(calls.map((c) => c.url)).toEqual([
      '/ai/status',
      '/ai/complete',
      '/ai/complete',
      '/ai/complete',
      '/ai/status',
    ]);
    expect(calls[1]!.body).toMatchObject({ task: 'extract', input: { text } });
    expect(calls[2]!.body).toMatchObject({
      task: 'propose',
      input: { proposalsMade: input.proposalsMade },
    });
  });

  it('names a model, a replay and a missing service apart', () => {
    const client = designAiClient(async () => json({}));
    const ai = readDesignAiStatus({
      available: true,
      kind: 'ai',
      provider: 'anthropic',
      model: 'claude-opus-5-6',
    });
    const replay = readDesignAiStatus({
      available: true,
      kind: 'recorded',
      provider: 'recorded',
      model: 'bracket-demo',
    });
    if (!ai.available || !replay.available) throw Error('status');
    expect([designAiName(ai), designAiLabel(ai)]).toEqual([
      'ai:anthropic/claude-opus-5-6',
      'AI（claude-opus-5-6）',
    ]);
    expect([designAiName(replay), designAiLabel(replay)]).toEqual([
      'recorded:bracket-demo',
      '記録の再生（AI を呼ばない。bracket-demo）',
    ]);
    // A recording may be named in any script.
    expect(
      readDesignAiStatus({
        available: true,
        kind: 'recorded',
        provider: 'recorded',
        model: 'ブラケット検証',
      }),
    ).toMatchObject({ available: true, model: 'ブラケット検証' });
    // A status that is not well formed is no service; so is a name that could carry markup.
    expect(readDesignAiStatus({ available: true, kind: 'ai', provider: 'x' }).available).toBe(
      false,
    );
    expect(
      readDesignAiStatus({ available: true, kind: 'ai', provider: 'x', model: '<b>' }).available,
    ).toBe(false);
    expect(readDesignAiStatus(null)).toEqual({ available: false, reason: 'no-service' });

    const withAi = designAiOptions(ai, client);
    expect(withAi.proposers.map((p) => [p.id, p.origin, p.name, !!p.propose])).toEqual([
      ['rule', 'rule-proposal', 'rule', true],
      ['ai', 'ai-proposal', 'ai:anthropic/claude-opus-5-6', true],
    ]);
    expect(Object.keys(withAi.extractors)).toEqual(['rule', 'ai']);
    expect(withAi.extractors.ai!.unavailable).toBeUndefined();
    const none = designAiOptions({ available: false, reason: 'no-key' }, client);
    expect(none.proposers[1]).toMatchObject({
      id: 'ai',
      unavailable: 'AI: AI を呼ぶサービスに鍵が設定されていません。',
    });
    expect(none.proposers[1]!.propose).toBeUndefined();
    expect(none.extractors.ai!.unavailable).toBe(none.proposers[1]!.unavailable);
    // The rule ways are there whatever the service says.
    expect(none.proposers[0]!.propose).toBeDefined();
    expect(designAiOptions(undefined, client).proposers[1]!.unavailable).toContain(
      '確かめています',
    );
  });
});
