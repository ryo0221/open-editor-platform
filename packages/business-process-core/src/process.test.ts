import { describe, expect, it } from 'vitest';
import {
  commitVersion,
  contentHash,
  createArtifact,
  updateDraft,
} from '@editor-platform/artifact-core';
import { EditorSession } from '@editor-platform/editor-core';
import {
  assertProcessComparisonHistory,
  evaluateComparison,
  expenseProcessExample,
  prepareProcessComparison,
  prepareProcessEdit,
  prepareSavedProcessComparison,
  readProcessMetric,
  verifyProcessComparison,
  type Activity,
  type Amount,
  type ProcessContent,
  type ProcessVariant,
} from './index';

const comparisonId = 'expense-comparison';
const selector = { comparisonId, periodKey: '2026-06', metricId: 'avoidable-labor-cost' } as const;

describe('business process comparison', () => {
  it.each([
    [600, '1', '50', '150000'],
    [480, '1', '40', '120000'],
    [600, '0.5', '50', '75000'],
    [600, '0', '50', '0'],
  ])(
    'separates labor savings and avoidable cash at %s cases and share %s',
    async (cases, share, hours, cost) => {
      const record = await prepareProcessComparison(
        expenseProcessExample(cases, share),
        comparisonId,
      );
      expect(record.result.metrics).toContainEqual({
        metricId: 'saved-labor-hours',
        decimal: hours,
        state: 'observed',
        unit: 'person-hour',
      });
      expect(await readProcessMetric(JSON.parse(JSON.stringify(record)), selector)).toEqual({
        metricId: selector.metricId,
        decimal: cost,
        state: 'estimated',
        unit: 'currency:JPY:0',
        basisHash: record.basisHash,
      });
    },
  );

  it('fails closed on invalid periods, denominators and route counts while retaining unknown rates', async () => {
    const model = expenseProcessExample();
    model.comparisons[0].inputs.candidate.periodKey = '2026-07';
    expect(() => evaluateComparison(model, comparisonId)).toThrow('comparison-period-mismatch');
    model.comparisons[0].inputs.candidate.periodKey = '2026-06';
    model.comparisons[0].inputs.candidate.totalCases = 500;
    expect(() => evaluateComparison(model, comparisonId)).toThrow(
      'comparison-denominator-mismatch',
    );
    model.comparisons[0].inputs.candidate.totalCases = 600;
    model.comparisons[0].inputs.candidate.counts[0].cases = 500;
    expect(() => evaluateComparison(model, comparisonId)).toThrow('case-count-mismatch');
    model.comparisons[0].inputs.candidate.counts[0].cases = 600;
    model.comparisons[0].inputs.avoidance = { state: 'unconfirmed' };
    expect(evaluateComparison(model, comparisonId).metrics).toContainEqual({
      metricId: selector.metricId,
      state: 'unknown',
      unit: 'currency:JPY:0',
    });
    const pending = await prepareProcessComparison(model, comparisonId);
    await expect(readProcessMetric(pending, selector)).rejects.toThrow('metric-not-calculable');
    model.comparisons[0].mode = 'observed-delta';
    expect(evaluateComparison(model, comparisonId).metrics).toEqual([]);
  });

  it.each(['observed', 'estimated'] as const)(
    'retains %s provenance for zero resource cost without an hourly rate',
    async (state) => {
      const model = expenseProcessExample();
      const resource = model.variants[1].nodes[1].activity!.resources[0];
      resource.activeMinutes = { state, decimal: '0' };
      resource.hourlyRate = { state: 'unknown' };
      const { result } = await prepareProcessComparison(model, comparisonId);
      expect(result.candidate.humanMinutes).toEqual({ state, decimal: '0', unit: 'person-minute' });
      expect(result.candidate.cost).toEqual({ state, decimal: '0', unit: 'currency:JPY:0' });
    },
  );

  it('pins calculation inputs, tolerates presentation edits, and rejects tampering', async () => {
    const model = expenseProcessExample();
    const prior = await prepareProcessComparison(model, comparisonId);
    model.variants[0].title = 'Updated label';
    model.variants[0].nodes.reverse();
    expect((await prepareProcessComparison(model, comparisonId)).basisHash).toBe(prior.basisHash);
    const changed = await prepareProcessComparison(expenseProcessExample(480), comparisonId);
    expect(changed.basisHash).not.toBe(prior.basisHash);
    expect(await verifyProcessComparison(JSON.parse(JSON.stringify(prior)))).toEqual(prior);
    await expect(verifyProcessComparison({ ...prior, resultHash: '0'.repeat(64) })).rejects.toThrow(
      'result-hash-mismatch',
    );
    await expect(readProcessMetric(prior, { ...selector, periodKey: '2026-07' })).rejects.toThrow(
      'missing-metric-target',
    );
  });

  it('applies an edit through native Undo/Redo and rejects stale or reused comparison IDs', () => {
    const model = expenseProcessExample();
    const cmd = prepareProcessEdit(model, [
      { type: 'putComparison', comparison: expenseProcessExample(480).comparisons[0] },
    ]);
    const session = new EditorSession(model);
    session.execute(cmd);
    expect(session.content.comparisons[0].inputs.baseline.totalCases).toBe(480);
    session.undo();
    expect(session.content.comparisons[0].inputs.baseline.totalCases).toBe(600);
    session.redo();
    expect(session.content.comparisons[0].inputs.baseline.totalCases).toBe(480);
    expect(() => cmd.apply(session.content)).toThrow('stale-edit');
    expect(() =>
      prepareProcessEdit(model, [
        { type: 'putComparison', comparison: { ...model.comparisons[0], mode: 'observed-delta' } },
      ]),
    ).toThrow('comparison-identity-change');
    expect(() =>
      prepareProcessEdit(model, [
        { type: 'removeComparison', id: comparisonId },
        { type: 'putComparison', comparison: model.comparisons[0] },
      ]),
    ).toThrow('duplicate-or-retired-id');
  });

  it('uses immutable saved history to reject an Undo branch that changes a previously issued comparison ID', async () => {
    const original = expenseProcessExample();
    const comparison = original.comparisons[0];
    const empty: ProcessContent = { ...original, comparisons: [] };
    const session = new EditorSession(empty);
    session.execute(prepareProcessEdit(empty, [{ type: 'putComparison', comparison }]));
    const source = createArtifact('business-process', 'Expenses', empty);
    const saved = await commitVersion(updateDraft(source, session.content), null, null);
    const versionId = saved.versions[0].versionId;
    const fixed = await prepareSavedProcessComparison(saved, versionId, comparisonId);
    session.undo();
    expect(session.content.comparisons).toHaveLength(0);
    const conflicting = {
      ...comparison,
      candidateVariantId: comparison.baselineVariantId,
      baselineVariantId: comparison.candidateVariantId,
      inputs: {
        ...comparison.inputs,
        baseline: comparison.inputs.candidate,
        candidate: comparison.inputs.baseline,
      },
    };
    const edit = { type: 'putComparison', comparison: conflicting };
    expect(() => prepareProcessEdit(session.content, [edit], saved.versions)).toThrow(
      'comparison-identity-change',
    );
    // Even a draft made with a history-free caller fails the authoritative save preflight.
    const badDraft = prepareProcessEdit(session.content, [edit]).apply(session.content);
    expect(() => assertProcessComparisonHistory(badDraft, saved.versions)).toThrow(
      'comparison-identity-change',
    );
    const badVersion = await commitVersion(updateDraft(saved, badDraft), null, null);
    await expect(
      prepareSavedProcessComparison(badVersion, badVersion.versions[1].versionId, comparisonId),
    ).rejects.toThrow('comparison-identity-change');
    expect(
      await prepareSavedProcessComparison(updateDraft(saved, badDraft), versionId, comparisonId),
    ).toEqual(fixed);
    const restored = prepareProcessEdit(
      session.content,
      [{ type: 'putComparison', comparison }],
      saved.versions,
    );
    expect(() =>
      assertProcessComparisonHistory(restored.apply(session.content), saved.versions),
    ).not.toThrow();
  });

  it('checks zero-case assigned routes and labels each side of an observed comparison', async () => {
    const model = expenseProcessExample();
    const candidate = model.variants[1];
    candidate.routes.push({ id: 'zero-case-route', steps: [{ edgeId: 'to-be-exit' }] });
    // Unassigned routes can remain in a draft without entering the evaluation.
    expect(() => evaluateComparison(model, comparisonId)).not.toThrow();
    model.comparisons[0].inputs.candidate.counts.push({ routeId: 'zero-case-route', cases: 0 });
    await expect(prepareProcessComparison(model, comparisonId)).rejects.toThrow('route-start');
    model.comparisons[0].inputs.candidate.counts.pop();

    const comparison = model.comparisons[0];
    comparison.mode = 'observed-delta';
    comparison.inputs.candidate = {
      ...comparison.inputs.candidate,
      periodKey: '2026-07',
      totalCases: 480,
      counts: [{ routeId: 'to-be-route', cases: 480 }],
    };
    const result = evaluateComparison(model, comparisonId);
    expect(result).not.toHaveProperty('periodKey');
    expect(result.baseline).toMatchObject({
      periodKey: '2026-06',
      cases: 600,
      aggregation: 'case-weighted-total',
    });
    expect(result.candidate).toMatchObject({
      periodKey: '2026-07',
      cases: 480,
      aggregation: 'case-weighted-total',
    });
  });

  it('rejects tampered engine declarations before classifying an intact older engine', async () => {
    const current = await prepareProcessComparison(expenseProcessExample(), comparisonId);
    const engineVersion = 'business-process/1';
    await expect(verifyProcessComparison({ ...current, engineVersion })).rejects.toThrow(
      'basis-hash-mismatch',
    );
    const basisHash = await contentHash({ engineVersion, basis: current.basis });
    const resultHash = await contentHash({ basisHash, result: current.result });
    await expect(
      verifyProcessComparison({ ...current, engineVersion, basisHash, resultHash }),
    ).rejects.toThrow('engine-unavailable');
    await expect(verifyProcessComparison({ ...current, engineVersion, basisHash })).rejects.toThrow(
      'result-hash-mismatch',
    );
  });

  it('sums resource work but uses the longest parallel elapsed branch', async () => {
    const model = expenseProcessExample(1);
    const observed = (value: string): Amount => ({ state: 'observed', decimal: value });
    const activity = (elapsed: string, extraKind: 'ai' | 'equipment', extra: string): Activity => ({
      elapsedMinutes: observed(elapsed),
      waitMinutes: observed('0'),
      variableCost: observed('0'),
      resources: [
        {
          kind: 'human',
          resourceId: 'staff',
          count: 1,
          activeMinutes: observed(elapsed),
          hourlyRate: observed('60'),
        },
        {
          kind: extraKind,
          resourceId: extraKind,
          count: 1,
          activeMinutes: observed(extra),
          hourlyRate: observed('0'),
        },
      ],
    });
    const candidate: ProcessVariant = {
      id: 'to-be',
      title: 'Candidate',
      lanes: [],
      nodes: [
        { id: 'p-start', lineageId: 'start', title: 'Start', kind: 'start' },
        { id: 'split', lineageId: 'split', title: 'Split', kind: 'andSplit' },
        {
          id: 'task-a',
          lineageId: 'a',
          title: 'A',
          kind: 'task',
          activity: activity('7', 'ai', '4'),
        },
        {
          id: 'task-b',
          lineageId: 'b',
          title: 'B',
          kind: 'task',
          activity: activity('9', 'equipment', '3'),
        },
        { id: 'join', lineageId: 'join', title: 'Join', kind: 'andJoin' },
        { id: 'p-end', lineageId: 'end', title: 'End', kind: 'end' },
      ],
      edges: [
        ['s', 'p-start', 'split'],
        ['a', 'split', 'task-a'],
        ['b', 'split', 'task-b'],
        ['aj', 'task-a', 'join'],
        ['bj', 'task-b', 'join'],
        ['e', 'join', 'p-end'],
      ].map(([id, from, to]) => ({ id, from, to, kind: 'normal' })),
      routes: [
        {
          id: 'to-be-route',
          steps: [
            { edgeId: 's' },
            {
              joinId: 'join',
              branches: [
                [{ edgeId: 'a' }, { edgeId: 'aj' }],
                [{ edgeId: 'b' }, { edgeId: 'bj' }],
              ],
            },
            { edgeId: 'e' },
          ],
        },
      ],
    };
    const parallel: ProcessContent = { ...model, variants: [model.variants[0], candidate] };
    const result = evaluateComparison(parallel, comparisonId).candidate;
    expect(result).toMatchObject({
      periodKey: '2026-06',
      cohortId: 'expense-claims',
      cases: 1,
      aggregation: 'case-weighted-total',
    });
    expect(
      [
        result.humanMinutes,
        result.aiMinutes,
        result.equipmentMinutes,
        result.elapsedMinutes,
        result.cost,
      ].map((m) => ('decimal' in m ? m.decimal : null)),
    ).toEqual(['16', '4', '3', '9', '16']);
    const split = candidate.routes[0].steps[1];
    if ('branches' in split) {
      const first = await prepareProcessComparison(parallel, comparisonId);
      split.branches.reverse();
      expect((await prepareProcessComparison(parallel, comparisonId)).basisHash).toBe(
        first.basisHash,
      );
      split.branches[1] = split.branches[0];
    }
    expect(() => evaluateComparison(parallel, comparisonId)).toThrow('duplicate-parallel-edge');
  });
});
