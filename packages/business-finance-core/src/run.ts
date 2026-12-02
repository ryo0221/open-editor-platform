import { canonicalJson, clone, contentHash, deepFreeze } from '@editor-platform/artifact-core';
import {
  assertJson,
  CalculationError,
  identifier,
  record,
} from '@editor-platform/calculation-core';
import { evaluateFinance } from './evaluate';
import { financeEngineVersion, type FinanceContent } from './model';
import { assertFinanceContent } from './validation';

/** Calculation record for draft diagnosis. It can contain unknown or error values. */
export async function prepareFinanceRun(raw: unknown, scenarioId?: string) {
  assertFinanceContent(raw);
  const scenario = raw.scenarios.find((item) => item.id === scenarioId);
  if (scenarioId !== undefined && !scenario)
    throw new CalculationError('missing-scenario', scenarioId);
  const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const byId = <T extends { id: string }>(a: T, b: T) => byText(a.id, b.id);
  const inputs: FinanceContent = clone({
    ...raw,
    drivers: raw.drivers
      .map((d) => ({
        ...d,
        inputs: [...d.inputs].sort((a, b) => byText(a.periodKey, b.periodKey)),
      }))
      .sort(byId),
    formulas: raw.formulas.map((f) => ({ ...f, reads: [...f.reads].sort(byId) })).sort(byId),
    accounts: [...raw.accounts].sort(byId),
    timing: [...raw.timing].sort((a, b) => byText(a.accountId, b.accountId)),
    openingSettlements: [...raw.openingSettlements].sort(byId),
    capitalEvents: [...raw.capitalEvents].sort(byId),
    scenarios: scenario
      ? [
          {
            ...scenario,
            overrides: [...scenario.overrides].sort(
              (a, b) => byText(a.driverId, b.driverId) || byText(a.periodKey, b.periodKey),
            ),
          },
        ]
      : [],
    retiredIds: [],
  });
  const values = evaluateFinance(inputs, scenarioId);
  const inputSnapshotHash = await contentHash(inputs);
  const basisHash = await contentHash({ inputSnapshotHash, engineVersion: financeEngineVersion });
  const resultHash = await contentHash({ basisHash, values });
  const run = {
    engineVersion: financeEngineVersion,
    inputSnapshotHash,
    basisHash,
    resultHash,
    inputs,
    values,
  };
  assertJson(run);
  return deepFreeze(run);
}

export type FinanceRun = Awaited<ReturnType<typeof prepareFinanceRun>>;

/** Verify integrity from the retained inputs alone. Host authorization is a separate boundary. */
export async function verifyFinanceRun(raw: unknown): Promise<FinanceRun> {
  assertJson(raw);
  const snapshot = clone(raw);
  const header = record(
    snapshot,
    ['engineVersion', 'inputSnapshotHash', 'basisHash', 'resultHash', 'values'],
    ['inputs'],
  );
  if (!Object.hasOwn(header, 'inputs')) throw new CalculationError('missing-run-inputs');
  identifier(header.engineVersion);
  const inputSnapshotHash = await contentHash(header.inputs);
  if (inputSnapshotHash !== header.inputSnapshotHash)
    throw new CalculationError('input-hash-mismatch');
  const basisHash = await contentHash({ inputSnapshotHash, engineVersion: header.engineVersion });
  if (basisHash !== header.basisHash) throw new CalculationError('basis-hash-mismatch');
  if ((await contentHash({ basisHash, values: header.values })) !== header.resultHash)
    throw new CalculationError('result-hash-mismatch');
  if (header.engineVersion !== financeEngineVersion)
    throw new CalculationError('engine-unavailable');
  assertFinanceContent(header.inputs);
  const expected = await prepareFinanceRun(header.inputs, header.inputs.scenarios[0]?.id);
  if (canonicalJson(expected) !== canonicalJson(snapshot))
    throw new CalculationError('result-verification-failed');
  return expected;
}
