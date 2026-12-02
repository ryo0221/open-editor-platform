import { canonicalJson, clone, deepFreeze } from '@editor-platform/artifact-core';
import {
  assertJson,
  CalculationError,
  identifier,
  record,
} from '@editor-platform/calculation-core';
import { type FinanceContent } from './model';
import { verifyFinanceRun, type FinanceRun } from './run';
import {
  assertPublishableResult,
  assertPublicationPolicy,
  type FinancePublicationPolicy,
} from './publication';

export interface FinanceRunLibrary {
  schemaVersion: 1;
  publishedRuns: ({ id: string; allowEstimated?: true } & Omit<FinanceRun, 'inputs'>)[];
  runInputsByHash: Record<string, FinanceContent>;
}
export function createFinanceRunLibrary(): FinanceRunLibrary {
  return { schemaVersion: 1, publishedRuns: [], runInputsByHash: {} };
}

/** Check each retained run and the entire JSON budget before admitting a publication. */
export async function inspectFinanceRunLibrary(raw: unknown) {
  assertJson(raw);
  const snapshot = clone(raw);
  const content = record(snapshot, ['schemaVersion', 'publishedRuns', 'runInputsByHash']);
  if (
    content.schemaVersion !== 1 ||
    !Array.isArray(content.publishedRuns) ||
    content.publishedRuns.length > 64
  )
    throw new CalculationError('invalid-run-library');
  const keys = content.runInputsByHash;
  if (!keys || typeof keys !== 'object' || Array.isArray(keys))
    throw new CalculationError('invalid-run-input-table');
  const table = keys as Record<string, unknown>;
  const used = new Set<string>();
  const ids = new Set<string>();
  const unverifiedRunIds: string[] = [];
  for (const item of content.publishedRuns) {
    const run = record(
      item,
      ['id', 'engineVersion', 'inputSnapshotHash', 'basisHash', 'resultHash', 'values'],
      ['allowEstimated'],
    );
    identifier(run.id);
    if (ids.has(run.id)) throw new CalculationError('duplicate-run-id', run.id);
    ids.add(run.id);
    const hash = run.inputSnapshotHash;
    if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash) || !Object.hasOwn(table, hash))
      throw new CalculationError('missing-run-inputs', run.id);
    used.add(hash);
    const { id, allowEstimated, ...summary } = run;
    if (allowEstimated !== undefined && allowEstimated !== true)
      throw new CalculationError('invalid-publication-policy');
    try {
      const verified = await verifyFinanceRun({ ...summary, inputs: table[hash] });
      assertPublishableResult(verified.values, allowEstimated ? { allowEstimated } : {});
    } catch (error) {
      if (!(error instanceof CalculationError) || error.code !== 'engine-unavailable') throw error;
      unverifiedRunIds.push(id as string);
    }
  }
  if (Object.keys(table).some((key) => !used.has(key)))
    throw new CalculationError('unreferenced-run-inputs');
  return deepFreeze({ library: snapshot as FinanceRunLibrary, unverifiedRunIds });
}

export async function verifyFinanceRunLibrary(raw: unknown): Promise<FinanceRunLibrary> {
  return (await inspectFinanceRunLibrary(raw)).library;
}

/** Idempotent when the same run and ID are submitted again. */
export async function retainFinanceRun(
  library: unknown,
  id: string,
  rawRun: unknown,
  policy: FinancePublicationPolicy = {},
) {
  identifier(id);
  assertPublicationPolicy(policy);
  const admission = policy.allowEstimated ? { allowEstimated: true as const } : {};
  const [base, run] = await Promise.all([
    verifyFinanceRunLibrary(library),
    verifyFinanceRun(rawRun),
  ]);
  assertPublishableResult(run.values, admission);
  const { inputs, ...summary } = run;
  const row = { id, ...summary, ...admission };
  const previous = base.publishedRuns.find((item) => item.id === id);
  if (previous) {
    if (canonicalJson(previous) !== canonicalJson(row))
      throw new CalculationError('duplicate-run-id', id);
    return base;
  }
  return verifyFinanceRunLibrary({
    schemaVersion: 1,
    publishedRuns: [...base.publishedRuns, row],
    runInputsByHash: { ...base.runInputsByHash, [row.inputSnapshotHash]: inputs },
  });
}
