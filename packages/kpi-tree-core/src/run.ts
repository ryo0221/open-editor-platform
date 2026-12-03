import {
  canonicalJson,
  clone,
  contentHash,
  deepFreeze,
  type Artifact,
} from '@editor-platform/artifact-core';
import {
  assertJson,
  CalculationError,
  identifier,
  record,
} from '@editor-platform/calculation-core';
import { assertKpiHistory } from './commands';
import { createKpiEvaluator } from './evaluate';
import { kpiEngineVersion, kpiSlotKey, type KpiContent, type KpiSlot } from './model';
import { assertKpiContent, kpiMonth, kpiPeriod } from './validation';

const canonicalizationVersion = 1;
export const kpiRunSelectionLimit = 200;

export interface KpiRunSelection extends KpiSlot {
  metricId: string;
  calendarId: string;
  timezone: string;
}

export interface KpiRunSource {
  kind: 'kpi-tree';
  artifactId: string;
  versionId: string;
  contentHash: string;
}

const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const byId = (a: { id: string }, b: { id: string }) => compareText(a.id, b.id);

export function kpiRunSelectionKey(selection: KpiRunSelection) {
  return JSON.stringify([
    selection.metricId,
    selection.calendarId,
    selection.timezone,
    kpiSlotKey(selection),
  ]);
}

export function readKpiRunSelections(
  raw: unknown,
  limit = kpiRunSelectionLimit,
): KpiRunSelection[] {
  assertJson(raw);
  if (!Array.isArray(raw) || !raw.length || raw.length > limit)
    throw new CalculationError('invalid-run-selections');
  const selections = clone(raw);
  const keys = new Set<string>();
  for (const entry of selections) {
    const row = record(
      entry,
      ['metricId', 'definitionId', 'periodKey', 'series', 'coverageKey', 'calendarId', 'timezone'],
      ['scenarioId'],
    );
    for (const key of ['metricId', 'definitionId', 'coverageKey', 'calendarId', 'timezone'])
      identifier(row[key]);
    kpiMonth(row.periodKey);
    if (row.series !== 'actual' && row.series !== 'target' && row.series !== 'forecast')
      throw new CalculationError('invalid-series');
    if (Object.hasOwn(row, 'scenarioId')) {
      identifier(row.scenarioId);
      if (row.series !== 'forecast') throw new CalculationError('invalid-scenario-slot');
    }
    const key = kpiRunSelectionKey(entry as KpiRunSelection);
    if (keys.has(key)) throw new CalculationError('duplicate-run-selection', key);
    keys.add(key);
  }
  return (selections as KpiRunSelection[]).sort((a, b) =>
    compareText(kpiRunSelectionKey(a), kpiRunSelectionKey(b)),
  );
}

function normalizeContent(content: KpiContent): KpiContent {
  return {
    ...content,
    displayLinks: [],
    hypotheses: [],
    initiativeLinks: [],
    metrics: content.metrics
      .map(({ id, activeDefinitionId, replacesMetricId }) => ({
        id,
        activeDefinitionId,
        name: id,
        description: '',
        role: 'kpi' as const,
        ...(replacesMetricId ? { replacesMetricId } : {}),
      }))
      .sort(byId),
    definitions: [...content.definitions].sort(byId),
    populations: content.populations
      .map((row) => ({ ...row, leafIds: [...row.leafIds].sort() }))
      .sort(byId),
    coverages: content.coverages
      .map((row) => ({ ...row, leafIds: [...row.leafIds].sort() }))
      .sort((a, b) => compareText(a.key, b.key)),
    equivalentDefinitions: [...content.equivalentDefinitions].sort(byId),
    observations: [...content.observations].sort(byId),
    evidence: [...content.evidence].sort(byId),
    scenarios: content.scenarios
      .map((row) => ({
        ...row,
        label: row.id,
        overrides: [...row.overrides].sort((a, b) =>
          compareText(
            kpiSlotKey({ ...a, series: 'forecast' }),
            kpiSlotKey({ ...b, series: 'forecast' }),
          ),
        ),
      }))
      .sort(byId),
  };
}

function localMonthStart(key: string) {
  // ISO 8601 expanded year is needed for the end of 9999-12.
  return key.length === 7 ? key + '-01' : '+0' + key + '-01';
}

async function calculate(
  source: KpiRunSource,
  runId: string,
  content: KpiContent,
  selections: KpiRunSelection[],
) {
  const inputs = { content: normalizeContent(content), selections };
  const evaluator = createKpiEvaluator(inputs.content);
  const definitions = new Map(inputs.content.definitions.map((entry) => [entry.id, entry]));
  const populations = new Map(inputs.content.populations.map((entry) => [entry.id, entry]));
  const coverages = new Map(inputs.content.coverages.map((entry) => [entry.key, entry]));
  const { calendar } = inputs.content;
  const results = selections.map((selection) => {
    const { metricId, calendarId, timezone, ...slot } = selection;
    if (calendarId !== calendar.id || timezone !== calendar.timezone)
      throw new CalculationError('calendar-mismatch');
    const definition = definitions.get(slot.definitionId);
    if (!definition || definition.metricId !== metricId)
      throw new CalculationError('metric-definition-mismatch', metricId);
    const value = evaluator.month(slot);
    const coverage = coverages.get(slot.coverageKey)!;
    const population = populations.get(coverage.populationId)!;
    return {
      selection,
      period: {
        calendarId,
        timezone,
        grain: 'month' as const,
        startInclusive: localMonthStart(slot.periodKey),
        endExclusive: localMonthStart(kpiPeriod(kpiMonth(slot.periodKey) + 1)),
      },
      scope: {
        populationId: population.id,
        definitionVersion: population.definitionVersion,
        leafIds: coverage.leafIds,
      },
      unit: definition.unit,
      meaning: definition.meaning,
      value,
    };
  });
  const inputSnapshotHash = await contentHash(inputs);
  const header = {
    schemaVersion: 1 as const,
    canonicalizationVersion,
    engineVersion: kpiEngineVersion,
    source,
    runId,
  };
  const basisHash = await contentHash({ ...header, inputSnapshotHash });
  const resultHash = await contentHash({ basisHash, results });
  const run = { ...header, inputSnapshotHash, basisHash, resultHash, inputs, results };
  assertJson(run);
  return deepFreeze(run);
}

export type KpiRun = Awaited<ReturnType<typeof calculate>>;

async function readSavedKpiContent(artifact: Artifact<unknown>, versionId: string) {
  identifier(versionId);
  if (artifact.kind !== 'kpi-tree') throw new CalculationError('wrong-artifact-kind');
  identifier(artifact.id);
  const matches = artifact.versions.filter((entry) => entry.versionId === versionId);
  if (!matches.length) throw new CalculationError('missing-version', versionId);
  if (matches.length !== 1) throw new CalculationError('duplicate-version', versionId);
  const version = matches[0];
  if (version.artifactId !== artifact.id) throw new CalculationError('wrong-artifact');
  assertKpiHistory(version.content, artifact.versions);
  const captured = clone(version);
  const source: KpiRunSource = {
    kind: 'kpi-tree',
    artifactId: captured.artifactId,
    versionId,
    contentHash: captured.contentHash,
  };
  if ((await contentHash(captured.content)) !== source.contentHash)
    throw new CalculationError('source-hash-mismatch');
  assertKpiContent(captured.content);
  return { source, content: captured.content };
}

/** Read only the requested saved version. The Host verifies identity and access to its sources. */
export async function prepareSavedKpiRun(
  artifact: Artifact<unknown>,
  versionId: string,
  runId: string,
  targets: readonly KpiRunSelection[],
): Promise<KpiRun> {
  identifier(runId);
  const selections = readKpiRunSelections(targets);
  const { source, content } = await readSavedKpiContent(artifact, versionId);
  return calculate(source, runId, content, selections);
}

/** Retained hashes verify the record itself. They do not authorize a caller. */
export async function verifyKpiRun(raw: unknown): Promise<KpiRun> {
  assertJson(raw);
  const snapshot = clone(raw);
  const row = record(
    snapshot,
    [
      'schemaVersion',
      'canonicalizationVersion',
      'engineVersion',
      'source',
      'runId',
      'inputSnapshotHash',
      'basisHash',
      'resultHash',
      'results',
    ],
    ['inputs'],
  );
  if (row.schemaVersion !== 1) throw new CalculationError('unsupported-run-schema');
  if (!Object.hasOwn(row, 'inputs')) throw new CalculationError('missing-run-inputs');
  if (
    typeof row.canonicalizationVersion !== 'number' ||
    !Number.isSafeInteger(row.canonicalizationVersion) ||
    row.canonicalizationVersion < 1
  )
    throw new CalculationError('invalid-canonicalization-version');
  const data = record(row.inputs, ['content', 'selections']);
  const selections = readKpiRunSelections(data.selections);
  if (!Array.isArray(row.results) || row.results.length !== selections.length)
    throw new CalculationError('invalid-run-results');
  const source = record(row.source, ['kind', 'artifactId', 'versionId', 'contentHash']);
  if (source.kind !== 'kpi-tree') throw new CalculationError('wrong-artifact-kind');
  identifier(row.runId);
  for (const id of [row.engineVersion, source.artifactId, source.versionId]) identifier(id);
  for (const hash of [source.contentHash, row.inputSnapshotHash, row.basisHash, row.resultHash])
    if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash))
      throw new CalculationError('invalid-run-hash');
  if ((await contentHash(row.inputs)) !== row.inputSnapshotHash)
    throw new CalculationError('input-hash-mismatch');
  const { inputs: _inputs, results, resultHash, basisHash: declaredBasis, ...basis } = row;
  const basisHash = await contentHash(basis);
  if (basisHash !== declaredBasis) throw new CalculationError('basis-hash-mismatch');
  if ((await contentHash({ basisHash, results })) !== resultHash)
    throw new CalculationError('result-hash-mismatch');
  if (
    row.engineVersion !== kpiEngineVersion ||
    row.canonicalizationVersion !== canonicalizationVersion
  )
    throw new CalculationError('engine-unavailable');
  assertKpiContent(data.content);
  const expected = await calculate(
    source as unknown as KpiRunSource,
    row.runId,
    data.content,
    selections,
  );
  if (canonicalJson(expected) !== canonicalJson(snapshot))
    throw new CalculationError('result-verification-failed');
  return expected;
}

/** Verify the retained inputs against a fresh, authorized saved source supplied by the Host. */
export async function verifySavedKpiRun(
  rawRun: unknown,
  artifact: Artifact<unknown>,
): Promise<KpiRun> {
  const run = await verifyKpiRun(rawRun);
  const { source, content } = await readSavedKpiContent(artifact, run.source.versionId);
  if (canonicalJson(source) !== canonicalJson(run.source))
    throw new CalculationError('run-source-mismatch');
  const inputs = { content: normalizeContent(content), selections: run.inputs.selections };
  if ((await contentHash(inputs)) !== run.inputSnapshotHash)
    throw new CalculationError('run-input-source-mismatch');
  return run;
}
