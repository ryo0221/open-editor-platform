import {
  commitVersion,
  contentHash,
  createArtifact,
  updateDraft,
} from '@editor-platform/artifact-core';
import { describe, expect, it } from 'vitest';
import {
  assertKpiHistory,
  createKpiRunHistory,
  emptyKpiContent,
  inspectKpiRunHistory,
  prepareKpiPublication,
  prepareSavedKpiRun,
  retainKpiRun,
  verifyKpiRun,
  verifySavedKpiRun,
  type KpiContent,
  type KpiRun,
  type KpiRunSelection,
} from './index';

const currency = 'currency:JPY:0';
const periodKey = '2026-06';
const scope = 'whole';
const proof = 'monthly-report';

const margin: KpiRunSelection = {
  metricId: 'margin',
  definitionId: 'margin/1',
  calendarId: 'calendar-v1',
  timezone: 'Asia/Tokyo',
  periodKey,
  coverageKey: scope,
  series: 'actual',
};

function kpiInputs() {
  const doc = emptyKpiContent({
    id: margin.calendarId,
    timezone: margin.timezone,
    firstMonth: periodKey,
    monthCount: 2,
  });
  doc.evidence = [{ id: proof, kind: 'manual', note: 'Synthetic period report' }];
  doc.populations = [
    { id: 'org', definitionVersion: 'org/1', filterEvidenceId: proof, leafIds: ['b', 'a'] },
  ];
  doc.coverages = [
    { key: scope, populationId: 'org', leafIds: ['b', 'a'], partitionEvidenceId: proof },
  ];
  doc.metrics = ['margin', 'profit', 'sales'].map((id) => ({
    id,
    activeDefinitionId: id + '/1',
    role: 'kgi',
    name: id,
    description: 'Shown only in the editor',
  }));
  doc.definitions = doc.metrics.map(({ id, activeDefinitionId }) => ({
    id: activeDefinitionId,
    metricId: id,
    meaning: id,
    populationId: 'org',
    direction: 'higher',
    valueKind: id === 'margin' ? 'ratio' : 'flow',
    unit: id === 'margin' ? 'dimensionless' : currency,
    rollup:
      id === 'margin'
        ? { kind: 'ratio', numeratorId: 'profit/1', denominatorId: 'sales/1' }
        : { kind: 'sum' },
  }));
  doc.observations = [
    ['profit', '150000'],
    ['sales', '3000000'],
  ].flatMap(([id, value]) =>
    (['actual', 'forecast'] as const).map((series) => ({
      id: id + '/' + series,
      definitionId: id + '/1',
      coverageKey: scope,
      periodKey,
      series,
      datum: {
        state: 'known' as const,
        decimal: value,
        quality: series === 'actual' ? ('observed' as const) : ('planned' as const),
        evidenceId: proof,
      },
    })),
  );
  doc.scenarios = [
    {
      id: 'improve',
      label: 'Improve',
      purpose: 'reduce-expense-processing-time',
      overrides: [
        {
          definitionId: 'profit/1',
          coverageKey: scope,
          periodKey,
          datum: { state: 'known', decimal: '270000', quality: 'estimated', evidenceId: proof },
        },
      ],
    },
  ];
  return doc;
}

async function save(doc = kpiInputs()) {
  return commitVersion(createArtifact('kpi-tree', 'Synthetic KPI tree', doc), null, null);
}

async function run(doc?: KpiContent, selections: KpiRunSelection[] = [margin], id = 'june-run') {
  const artifact = await save(doc);
  return prepareSavedKpiRun(artifact, artifact.versions[0].versionId, id, selections);
}

function storedVersion(artifact: Awaited<ReturnType<typeof save>>) {
  return artifact.versions[artifact.versions.length - 1].versionId;
}

async function rehash(current: KpiRun, engineVersion = current.engineVersion) {
  const { inputs, results, basisHash: _basis, resultHash: _result, ...header } = current;
  const next = { ...header, engineVersion, inputSnapshotHash: await contentHash(inputs) };
  const basisHash = await contentHash(next);
  return {
    ...next,
    inputs,
    results,
    basisHash,
    resultHash: await contentHash({ basisHash, results }),
  };
}

describe('saved KPI calculations', () => {
  it('uses the exact saved revision and reproduces it after draft changes and JSON round trip', async () => {
    const saved = await save();
    const oldVersionId = storedVersion(saved);
    const next = kpiInputs();
    const profit = next.observations.find(({ id }) => id === 'profit/actual')!;
    profit.datum = { state: 'known', decimal: '900000', quality: 'observed', evidenceId: proof };
    const edited = updateDraft(saved, next);
    const oldRun = await prepareSavedKpiRun(edited, oldVersionId, 'june-run', [margin]);
    expect(oldRun.source).toEqual({
      kind: 'kpi-tree',
      artifactId: saved.id,
      versionId: oldVersionId,
      contentHash: saved.versions[0].contentHash,
    });
    expect(oldRun.results[0]).toMatchObject({
      period: {
        grain: 'month',
        calendarId: margin.calendarId,
        timezone: margin.timezone,
        startInclusive: '2026-06-01',
        endExclusive: '2026-07-01',
      },
      scope: { populationId: 'org', definitionVersion: 'org/1', leafIds: ['a', 'b'] },
      unit: 'dimensionless',
      value: { state: 'known', decimal: '0.05', quality: 'observed' },
    });
    expect(await verifyKpiRun(JSON.parse(JSON.stringify(oldRun)))).toEqual(oldRun);
    const newSaved = await commitVersion(edited, null, null);
    const newRun = await prepareSavedKpiRun(newSaved, storedVersion(newSaved), 'updated-run', [
      margin,
    ]);
    expect(newRun.basisHash).not.toBe(oldRun.basisHash);
    expect(newRun.results[0].value).toMatchObject({ decimal: '0.3' });
  });

  it('checks source kind, identity and hash before reading a version', async () => {
    const artifact = await save();
    const target = storedVersion(artifact);
    await expect(
      prepareSavedKpiRun({ ...artifact, kind: 'data' }, target, 'run', [margin]),
    ).rejects.toThrow('wrong-artifact-kind');
    await expect(prepareSavedKpiRun(artifact, 'missing', 'run', [margin])).rejects.toThrow(
      'missing-version',
    );
    await expect(
      prepareSavedKpiRun({ ...artifact, id: 'elsewhere' }, target, 'run', [margin]),
    ).rejects.toThrow('wrong-artifact');
    const bad = structuredClone(artifact);
    bad.versions[0].content.metrics[0].name = 'Tampered';
    await expect(prepareSavedKpiRun(bad, target, 'run', [margin])).rejects.toThrow(
      'source-hash-mismatch',
    );
  });

  it('requires matching calendar, metric, scope and unique selectors', async () => {
    await expect(run(undefined, [{ ...margin, timezone: 'UTC' }])).rejects.toThrow(
      'calendar-mismatch',
    );
    await expect(run(undefined, [{ ...margin, calendarId: 'calendar-v2' }])).rejects.toThrow(
      'calendar-mismatch',
    );
    await expect(run(undefined, [{ ...margin, metricId: 'sales' }])).rejects.toThrow(
      'metric-definition-mismatch',
    );
    await expect(run(undefined, [{ ...margin, coverageKey: 'not-present' }])).rejects.toThrow(
      'missing-coverage',
    );
    await expect(run(undefined, [{ ...margin, scenarioId: 'improve' }])).rejects.toThrow(
      'invalid-scenario-slot',
    );
    await expect(run(undefined, [margin, margin])).rejects.toThrow('duplicate-run-selection');
  });

  it('uses canonical ordering and ignores presentation fields in the calculation snapshot', async () => {
    const original = kpiInputs();
    const revised = structuredClone(original);
    revised.observations.reverse();
    revised.definitions.reverse();
    revised.metrics[0].name = 'Renamed';
    revised.metrics[0].ownerRef = 'staff';
    revised.displayLinks.push({
      id: 'visible-only',
      parentId: 'margin',
      childId: 'profit',
      order: 0,
    });
    const target = { ...margin, series: 'forecast' as const };
    const a = await run(original, [target, margin]);
    const b = await run(revised, [margin, target]);
    expect(b.inputSnapshotHash).toBe(a.inputSnapshotHash);
    expect(b.results).toEqual(a.results);
  });

  it('rejects silent calendar migration of existing observations while allowing horizon extension', () => {
    const prior = kpiInputs();
    const next = structuredClone(prior);
    next.calendar.monthCount += 1;
    expect(() => assertKpiHistory(next, [{ content: prior }])).not.toThrow();
    next.calendar.id = 'calendar-v2';
    next.calendar.timezone = 'UTC';
    expect(() => assertKpiHistory(next, [{ content: prior }])).toThrow('issued-id-meaning-change');
    next.observations = next.observations.map((value) => ({
      ...value,
      id: value.id + '/migrated',
    }));
    expect(() => assertKpiHistory(next, [{ content: prior }])).toThrow('issued-id-meaning-change');
    next.scenarios[0].id = 'improve-migrated';
    expect(() => assertKpiHistory(next, [{ content: prior }])).not.toThrow();
  });

  it('distinguishes missing or corrupted inputs, unavailable engines, and non-reproducible results', async () => {
    const current = await run();
    const { inputs: _inputs, ...missing } = current;
    await expect(verifyKpiRun(missing)).rejects.toThrow('missing-run-inputs');
    const changed = structuredClone(current);
    changed.inputs.content.calendar.monthCount += 1;
    await expect(verifyKpiRun(changed)).rejects.toThrow('input-hash-mismatch');
    await expect(verifyKpiRun({ ...current, runId: 'another-run' })).rejects.toThrow(
      'basis-hash-mismatch',
    );
    await expect(verifyKpiRun({ ...current, resultHash: '0'.repeat(64) })).rejects.toThrow(
      'result-hash-mismatch',
    );
    await expect(verifyKpiRun({ ...current, engineVersion: 'kpi-tree/old' })).rejects.toThrow(
      'basis-hash-mismatch',
    );
    await expect(verifyKpiRun(await rehash(current, 'kpi-tree/old'))).rejects.toThrow(
      'engine-unavailable',
    );
    const forged = structuredClone(current);
    forged.results[0].value = {
      state: 'known',
      decimal: '1',
      quality: 'observed',
      evidenceIds: [proof],
    };
    await expect(verifyKpiRun(await rehash(forged))).rejects.toThrow('result-verification-failed');
  });
});

describe('KPI run history and publication candidates', () => {
  it('keeps run inputs once, makes retries idempotent, and refuses run-ID reuse', async () => {
    const src = await save();
    const version = storedVersion(src);
    const first = await prepareSavedKpiRun(src, version, 'first', [margin]);
    const second = await prepareSavedKpiRun(src, version, 'second', [margin]);
    const history = await retainKpiRun(createKpiRunHistory(), first);
    expect(await retainKpiRun(history, first)).toEqual(history);
    const extended = await retainKpiRun(history, second);
    expect(extended.runs).toHaveLength(2);
    expect(Object.keys(extended.inputsByHash)).toEqual([first.inputSnapshotHash]);
    const replacement = await prepareSavedKpiRun(src, version, 'first', [
      { ...margin, periodKey: '2026-07' },
    ]);
    await expect(retainKpiRun(extended, replacement)).rejects.toThrow('duplicate-run-id');
    await expect(inspectKpiRunHistory({ ...extended, inputsByHash: {} })).rejects.toThrow(
      'missing-run-inputs',
    );
  });

  it('keeps intact old-engine history when adding a new verified run', async () => {
    const current = await run(undefined, [margin], 'current');
    const previous = await rehash(await run(undefined, [margin], 'previous'), 'kpi-tree/old');
    const { inputs, ...oldRow } = previous;
    const older = {
      schemaVersion: 1,
      runs: [oldRow],
      inputsByHash: { [oldRow.inputSnapshotHash]: inputs },
    };
    expect((await inspectKpiRunHistory(older)).unavailableRunIds).toEqual(['previous']);
    const expanded = await retainKpiRun(older, current);
    expect(expanded.runs[0]).toEqual(oldRow);
    await expect(prepareKpiPublication(await save(), previous, [margin])).rejects.toThrow(
      'engine-unavailable',
    );
  });

  it('selects only known results, carries diagnostics in history, and requires explicit estimation allowance', async () => {
    const forecast: KpiRunSelection = { ...margin, series: 'forecast', scenarioId: 'improve' };
    const missing = { ...margin, periodKey: '2026-07' };
    const artifact = await save();
    const calculated = await prepareSavedKpiRun(artifact, storedVersion(artifact), 'june-run', [
      forecast,
      missing,
      margin,
    ]);
    expect((await retainKpiRun(createKpiRunHistory(), calculated)).runs).toHaveLength(1);
    await expect(prepareKpiPublication(artifact, calculated, [forecast])).rejects.toThrow(
      'estimate-approval-required',
    );
    await expect(prepareKpiPublication(artifact, calculated, [missing])).rejects.toThrow(
      'unpublishable-value',
    );
    await expect(
      prepareKpiPublication(artifact, calculated, [{ ...margin, timezone: 'UTC' }]),
    ).rejects.toThrow('missing-run-selection');
    const candidate = await prepareKpiPublication(artifact, calculated, [forecast, margin], {
      allowEstimated: true,
    });
    expect(candidate.source).toEqual(calculated.source);
    expect(candidate.basisHash).toBe(calculated.basisHash);
    expect(candidate.values.map((row) => row.value)).toContainEqual(
      expect.objectContaining({ decimal: '0.09', quality: 'estimated' }),
    );
    expect(
      await prepareKpiPublication(artifact, calculated, [margin, forecast], {
        allowEstimated: true,
      }),
    ).toEqual(candidate);
    const broken = kpiInputs();
    const sales = broken.observations.find(({ id }) => id === 'sales/actual')!;
    sales.datum = { state: 'known', decimal: '0', quality: 'observed', evidenceId: proof };
    const brokenArtifact = await save(broken);
    const brokenRun = await prepareSavedKpiRun(
      brokenArtifact,
      storedVersion(brokenArtifact),
      'broken',
      [margin],
    );
    await expect(prepareKpiPublication(brokenArtifact, brokenRun, [margin])).rejects.toThrow(
      'unpublishable-value',
    );
  });

  it('requires the calculation snapshot to match the saved source even if the internal hashes are valid', async () => {
    const artifact = await save();
    const savedId = storedVersion(artifact);
    const current = await prepareSavedKpiRun(artifact, savedId, 'current', [margin]);
    const altered = kpiInputs();
    const profit = altered.observations.find(({ id }) => id === 'profit/actual')!;
    profit.datum = { state: 'known', decimal: '300000', quality: 'observed', evidenceId: proof };
    const alternate = await run(altered);
    const forged = await rehash({ ...alternate, source: current.source });
    await expect(verifyKpiRun(forged)).resolves.toEqual(forged);
    await expect(verifySavedKpiRun(forged, artifact)).rejects.toThrow('run-input-source-mismatch');
    await expect(prepareKpiPublication(artifact, forged, [margin])).rejects.toThrow(
      'run-input-source-mismatch',
    );
  });

  it('accepts a 100-row selection and refuses a 101-row selection before publication', async () => {
    const doc = emptyKpiContent({ ...kpiInputs().calendar, monthCount: 36, firstMonth: '2025-01' });
    const base = kpiInputs();
    doc.evidence = base.evidence;
    doc.coverages = base.coverages;
    doc.populations = base.populations;
    doc.metrics = base.metrics.filter(({ id }) => id !== 'margin');
    doc.definitions = base.definitions.filter(({ metricId }) => metricId !== 'margin');
    const selections: KpiRunSelection[] = [];
    for (const definition of doc.definitions) {
      for (const series of ['target', 'actual', 'forecast'] as const) {
        for (let month = 0; month < 18; month++) {
          const periodKey =
            String(2025 + Math.floor(month / 12)) + '-' + String(1 + (month % 12)).padStart(2, '0');
          const { id, metricId } = definition;
          const selection = { ...margin, metricId, definitionId: id, periodKey, series };
          selections.push(selection);
          const { calendarId: _calendar, timezone: _zone, metricId: _metric, ...slot } = selection;
          doc.observations.push({
            ...slot,
            id: [id, periodKey, series].join('/'),
            datum: {
              state: 'known',
              decimal: '100',
              quality: series === 'actual' ? 'observed' : 'planned',
              evidenceId: proof,
            },
          });
        }
      }
    }
    const artifact = await save(doc);
    const calculated = await prepareSavedKpiRun(
      artifact,
      storedVersion(artifact),
      'many-rows',
      selections,
    );
    expect(
      (await prepareKpiPublication(artifact, calculated, selections.slice(0, 100))).values,
    ).toHaveLength(100);
    await expect(
      prepareKpiPublication(artifact, calculated, selections.slice(0, 101)),
    ).rejects.toThrow('invalid-run-selections');
  });
});
