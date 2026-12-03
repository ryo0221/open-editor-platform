import { canonicalJson, clone, deepFreeze } from '@editor-platform/artifact-core';
import {
  assertJson,
  CalculationError,
  identifier,
  record,
} from '@editor-platform/calculation-core';
import { verifyKpiRun, type KpiRun } from './run';

export interface KpiRunHistory {
  schemaVersion: 1;
  runs: Omit<KpiRun, 'inputs'>[];
  inputsByHash: Record<string, KpiRun['inputs']>;
}

const maxRuns = 64;

export function createKpiRunHistory(): KpiRunHistory {
  return { schemaVersion: 1, runs: [], inputsByHash: {} };
}

export async function inspectKpiRunHistory(raw: unknown) {
  assertJson(raw);
  const snapshot = clone(raw);
  const value = record(snapshot, ['schemaVersion', 'runs', 'inputsByHash']);
  if (value.schemaVersion !== 1 || !Array.isArray(value.runs) || value.runs.length > maxRuns)
    throw new CalculationError('invalid-run-history');
  const inputs = value.inputsByHash;
  if (!inputs || typeof inputs !== 'object' || Array.isArray(inputs))
    throw new CalculationError('invalid-run-input-table');
  const table = inputs as Record<string, unknown>;
  const seen = new Set<string>();
  const used = new Set<string>();
  const unavailableRunIds: string[] = [];
  for (const entry of value.runs) {
    const row = record(entry, [
      'schemaVersion',
      'canonicalizationVersion',
      'engineVersion',
      'source',
      'runId',
      'inputSnapshotHash',
      'basisHash',
      'resultHash',
      'results',
    ]);
    identifier(row.runId);
    if (seen.has(row.runId)) throw new CalculationError('duplicate-run-id', row.runId);
    seen.add(row.runId);
    const hash = row.inputSnapshotHash;
    if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash) || !Object.hasOwn(table, hash))
      throw new CalculationError('missing-run-inputs', row.runId);
    used.add(hash);
    try {
      await verifyKpiRun({ ...row, inputs: table[hash] });
    } catch (error) {
      if (!(error instanceof CalculationError) || error.code !== 'engine-unavailable') throw error;
      unavailableRunIds.push(row.runId);
    }
  }
  if (Object.keys(table).some((hash) => !used.has(hash)))
    throw new CalculationError('unreferenced-run-inputs');
  return deepFreeze({ history: snapshot as KpiRunHistory, unavailableRunIds });
}

/** Retain verified diagnostics and results. Reissuing an ID with different content is rejected. */
export async function retainKpiRun(rawHistory: unknown, rawRun: unknown): Promise<KpiRunHistory> {
  const [{ history }, run] = await Promise.all([
    inspectKpiRunHistory(rawHistory),
    verifyKpiRun(rawRun),
  ]);
  const { inputs, ...summary } = run;
  const existing = history.runs.find(({ runId }) => runId === run.runId);
  if (existing) {
    if (canonicalJson(existing) !== canonicalJson(summary))
      throw new CalculationError('duplicate-run-id', run.runId);
    return history;
  }
  if (history.runs.length >= maxRuns) throw new CalculationError('run-history-limit');
  const next: KpiRunHistory = {
    schemaVersion: 1,
    runs: [...history.runs, summary],
    inputsByHash: { ...history.inputsByHash, [run.inputSnapshotHash]: inputs },
  };
  assertJson(next);
  return deepFreeze(next);
}
