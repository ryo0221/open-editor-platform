import {
  canonicalEqual,
  canonicalJson,
  clone,
  commitVersion,
  contentHash,
  createArtifact,
  deepFreeze,
  type Artifact,
} from '@editor-platform/artifact-core';
import {
  financeCurrency,
  prepareFinanceRun,
  selectFinancePublicationValues,
  type FinanceContent,
  type FinancePublicationTarget,
  type ProcessBoundInput,
} from '@editor-platform/business-finance-core';
import { verifyAdoptedProcessValue } from '@editor-platform/business-process-core';
import {
  assertJson,
  CalculationError,
  identifier,
  record,
} from '@editor-platform/calculation-core';
import { isStructuredData, type StructuredData } from '@editor-platform/structured-data/model';

/**
 * Reference Host publication of fixed finance results as Data. The Data version is immutable and
 * readable through a reference only with a matching receipt, re-derived from the exact Finance
 * version and every process value it adopted. Product Hosts own authorization and revocation.
 */
export const financePublicationPolicy = 'finance-dependent-data/1';
export const financePublicationPrefix = 'finance-data-';
const valueFieldId = 'decimal';

export const financeMetricLabels: Record<FinancePublicationTarget['metricId'], string> = {
  revenue: '売上',
  variableCost: '変動費',
  fixedCost: '固定費',
  depreciation: '減価償却費',
  operatingProfit: '営業利益',
  cashIn: '入金',
  cashOut: '出金',
  netCash: '純収支',
  closingCash: '月末資金残高',
};

export interface FinancePublicationRequest {
  source: { artifactId: string; versionId: string; contentHash: string };
  /** Null for the base plan. */
  scenarioId: string | null;
  targets: FinancePublicationTarget[];
  /** Explicit approval to publish estimated values. */
  allowEstimated: boolean;
}

type Read = (artifactId: string) => Artifact<unknown> | undefined;

function assertRequest(raw: unknown): asserts raw is FinancePublicationRequest {
  assertJson(raw);
  const request = record(raw, ['source', 'scenarioId', 'targets', 'allowEstimated']);
  const source = record(request.source, ['artifactId', 'versionId', 'contentHash']);
  identifier(source.artifactId);
  identifier(source.versionId);
  if (typeof source.contentHash !== 'string' || !/^[a-f0-9]{64}$/.test(source.contentHash))
    throw new CalculationError('invalid-publication-source');
  if (request.scenarioId !== null) identifier(request.scenarioId);
  if (typeof request.allowEstimated !== 'boolean')
    throw new CalculationError('invalid-publication-policy');
  if (!Array.isArray(request.targets) || !request.targets.length || request.targets.length > 100)
    throw new CalculationError('invalid-publication-targets');
}

/** Stable ID: the same request always names the same Data artifact. */
export async function financePublicationId(request: FinancePublicationRequest) {
  assertRequest(request);
  return financePublicationPrefix + (await contentHash(request));
}

/** Process values adopted by the run, verified against their retained source versions. */
async function upstreamOf(inputs: FinanceContent, read: Read) {
  const rows: {
    driverId: string;
    periodKey: string;
    value: ProcessBoundInput;
  }[] = [];
  for (const driver of inputs.drivers)
    for (const { periodKey, value } of driver.inputs)
      if ('processBinding' in value) rows.push({ driverId: driver.id, periodKey, value });
  const upstream = [];
  for (const row of rows) {
    const key = `${row.driverId}/${row.periodKey}`;
    const artifact = read(row.value.processBinding.pin.artifactId);
    try {
      if (!artifact) throw new CalculationError('source-version-unavailable');
      await verifyAdoptedProcessValue(artifact, row.value);
    } catch (error) {
      const code = error instanceof CalculationError ? error.code : 'unknown';
      throw new CalculationError(
        'publication-upstream-unavailable',
        key,
        `publication-upstream-unavailable: ${code}`,
      );
    }
    const { pin, selector, basis } = row.value.processBinding;
    upstream.push({ driverId: row.driverId, periodKey: row.periodKey, pin, selector, basis });
  }
  return upstream;
}

/** Re-derive the publication from the exact saved Finance version. Fails closed. */
async function derive(read: Read, raw: FinancePublicationRequest) {
  assertRequest(raw);
  const request = clone(raw);
  const finance = read(request.source.artifactId);
  if (!finance || finance.kind !== 'business-finance')
    throw new CalculationError('publication-source-unavailable');
  const index = finance.versions.findIndex(
    (version) => version.versionId === request.source.versionId,
  );
  const version = finance.versions[index];
  if (!version || version.contentHash !== request.source.contentHash)
    throw new CalculationError('publication-source-unavailable');
  const captured = clone(version.content);
  if ((await contentHash(captured)) !== request.source.contentHash)
    throw new CalculationError('source-hash-mismatch');
  const run = await prepareFinanceRun(captured, request.scenarioId ?? undefined);
  const selected = await selectFinancePublicationValues(run, request.targets, {
    allowEstimated: request.allowEstimated,
  });
  const upstream = await upstreamOf(run.inputs, read);
  const unit = financeCurrency(run.inputs.money);
  const revision = index + 1;
  const columns = {
    metric: '指標',
    metricId: '指標ID',
    month: '対象月',
    scenario: 'シナリオ',
    [valueFieldId]: '値（十進文字列）',
    unit: '単位',
    quality: '品質',
    source: '引用元（収支の版）',
    basis: '計算根拠',
    upstream: '採用した業務プロセスの版',
  };
  const upstreamText = upstream.length
    ? upstream
        .map(
          (row) =>
            `${row.periodKey} ${row.selector.metricId} ← ${row.pin.artifactId} 版 ${row.pin.revision}`,
        )
        .join(' / ')
    : 'なし';
  const table: StructuredData = {
    schemaVersion: 2,
    columns: Object.entries(columns).map(([id, name]) => ({ id, name, type: 'text' })),
    rows: selected.values.map(({ periodKey, metricId, value }, rowIndex) => ({
      id: 'result-' + (rowIndex + 1),
      values: {
        metric: financeMetricLabels[metricId],
        metricId,
        month: periodKey,
        scenario: request.scenarioId ?? '基準',
        [valueFieldId]: value.decimal,
        unit,
        quality: value.state,
        source: `${finance.id} 版 ${revision}`,
        basis: selected.basisHash,
        upstream: upstreamText,
      },
    })),
  };
  if (!isStructuredData(table)) throw new CalculationError('invalid-publication-data');
  return {
    request,
    table,
    revision,
    basis: {
      engineVersion: run.engineVersion,
      inputSnapshotHash: run.inputSnapshotHash,
      basisHash: selected.basisHash,
      resultHash: selected.resultHash,
    },
    upstream,
  };
}

type Derived = Awaited<ReturnType<typeof derive>>;

function receiptFor(derived: Derived, target: Artifact<StructuredData>) {
  const version = target.versions[0];
  return {
    schemaVersion: 1 as const,
    policyVersion: financePublicationPolicy,
    request: derived.request,
    source: { ...derived.request.source, revision: derived.revision },
    basis: derived.basis,
    upstream: derived.upstream,
    target: {
      kind: 'data' as const,
      artifactId: version.artifactId,
      versionId: version.versionId,
      contentHash: version.contentHash,
    },
    rows: derived.request.targets.map((selection, index) => ({
      rowId: version.content.rows[index].id,
      fieldId: valueFieldId,
      selection,
    })),
  };
}

export type FinancePublicationReceipt = ReturnType<typeof receiptFor>;

/** Required dependency edges, recovered from the receipt: Finance → Data and Process → Finance. */
export function financePublicationEdges(receipt: FinancePublicationReceipt) {
  return [
    ...receipt.rows.map((row) => ({
      kind: 'finance-to-data' as const,
      policyVersion: receipt.policyVersion,
      source: receipt.source,
      basis: receipt.basis,
      target: receipt.target,
      ...row,
    })),
    ...receipt.upstream.map((row) => ({
      kind: 'process-to-finance' as const,
      policyVersion: receipt.policyVersion,
      source: row.pin,
      selector: row.selector,
      basis: row.basis,
      target: { ...receipt.source, driverId: row.driverId, periodKey: row.periodKey },
    })),
  ];
}

export interface FinancePublicationEntry {
  receipt: FinancePublicationReceipt;
  dependencies: ReturnType<typeof financePublicationEdges>;
}

/** Check a stored entry and its Data version against a fresh derivation. */
export async function verifyFinancePublication(
  read: Read,
  rawEntry: unknown,
  data: Artifact<unknown> | undefined,
) {
  assertJson(rawEntry);
  const entry = record(clone(rawEntry), ['receipt', 'dependencies']);
  const receipt = record(entry.receipt, [
    'schemaVersion',
    'policyVersion',
    'request',
    'source',
    'basis',
    'upstream',
    'target',
    'rows',
  ]) as unknown as FinancePublicationReceipt;
  if (receipt.schemaVersion !== 1 || receipt.policyVersion !== financePublicationPolicy)
    throw new CalculationError('invalid-publication-receipt');
  const derived = await derive(read, receipt.request);
  const id = await financePublicationId(derived.request);
  if (!data || data.id !== id || data.kind !== 'data' || receipt.target.artifactId !== id)
    throw new CalculationError('publication-target-mismatch');
  const version = data.versions.find((row) => row.versionId === receipt.target.versionId);
  if (
    !version ||
    version.contentHash !== receipt.target.contentHash ||
    !canonicalEqual(version.content, derived.table) ||
    (await contentHash(version.content)) !== version.contentHash
  )
    throw new CalculationError('publication-target-hash-mismatch');
  const expected = receiptFor(derived, {
    ...(data as Artifact<StructuredData>),
    versions: [version as Artifact<StructuredData>['versions'][number]],
  });
  if (!canonicalEqual(expected, receipt))
    throw new CalculationError('publication-receipt-mismatch');
  if (!canonicalEqual(entry.dependencies, financePublicationEdges(expected)))
    throw new CalculationError('publication-dependency-mismatch');
  return deepFreeze({ receipt: expected, version });
}

export interface FinancePublicationPorts {
  read: Read;
  ledger: {
    get(id: string): FinancePublicationEntry | undefined;
    set(id: string, entry: FinancePublicationEntry): void;
  };
  /** Atomically create the Data artifact if absent; return the stored artifact. */
  createData(artifact: Artifact<StructuredData>): Promise<Artifact<unknown>>;
}

/**
 * Publish once per request. A retry with the same request returns the same Data version; a
 * missing receipt is completed from the stored Data only when it re-derives exactly.
 */
export async function publishFinanceResult(
  ports: FinancePublicationPorts,
  request: FinancePublicationRequest,
) {
  const derived = await derive(ports.read, request);
  const id = await financePublicationId(derived.request);
  const existing = ports.ledger.get(id);
  if (existing) return verifyFinancePublication(ports.read, existing, ports.read(id));
  const draft = createArtifact('data', '収支の固定結果', derived.table);
  const created = await commitVersion({ ...draft, id }, null, 'Finance publication');
  const stored = await ports.createData(created as Artifact<StructuredData>);
  if (stored.id !== id || stored.kind !== 'data' || stored.versions.length < 1)
    throw new CalculationError('publication-target-mismatch');
  const first = stored.versions[0];
  if (canonicalJson(first.content) !== canonicalJson(derived.table))
    throw new CalculationError('publication-request-reused');
  const receipt = receiptFor(derived, {
    ...(stored as Artifact<StructuredData>),
    versions: [first as Artifact<StructuredData>['versions'][number]],
  });
  const entry = { receipt, dependencies: financePublicationEdges(receipt) };
  // Re-derive with every upstream once more just before the receipt becomes readable.
  await verifyFinancePublication(ports.read, entry, stored);
  ports.ledger.set(id, entry);
  return deepFreeze({ receipt, version: first });
}
