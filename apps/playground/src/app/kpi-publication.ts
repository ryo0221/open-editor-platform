import {
  canonicalEqual,
  clone,
  commitVersion,
  contentHash,
  createArtifact,
  deepFreeze,
  deserializeArtifact,
  type Artifact,
} from '@editor-platform/artifact-core';
import {
  assertJson,
  CalculationError,
  identifier,
  record,
} from '@editor-platform/calculation-core';
import {
  prepareKpiPublication,
  type KpiRun,
  type KpiRunSelection,
  type KpiRunSource,
} from '@editor-platform/kpi-tree-core';
import { isStructuredData, type StructuredData } from '@editor-platform/structured-data/model';

const policyVersion = 'kpi-dependent-data/1';
export const kpiPublicationStorageKey = (requestId: string) => 'ep-kpi-publication:v1:' + requestId;
const valueFieldId = 'decimal';
type Candidate = Awaited<ReturnType<typeof prepareKpiPublication>>;
type Operation = 'read' | 'publish' | 'publish-estimated';

export interface KpiPublicationRequest {
  requestId: string;
  source: KpiRunSource;
  runId: string;
  targets: readonly KpiRunSelection[];
  allowEstimated: boolean;
}

export interface KpiPublicationScope {
  source: KpiRunSource;
  targetArtifactId: string;
}

export interface LocalKpiPublicationAuthority {
  /** Authorize the scope, including source dependencies. Return a non-reused generation or null. */
  generation(scope: KpiPublicationScope, action: Operation): number | null;
  /** Read from the authority's saved source and immutable run ledger. */
  loadRun(
    source: KpiRunSource,
    runId: string,
  ): Promise<{ artifact: Artifact<unknown>; run: KpiRun } | undefined>;
}

interface LocalKpiPublicationOptions {
  authority: LocalKpiPublicationAuthority;
  storage: {
    getItem(key: string): string | null | Promise<string | null>;
    /** Recheck the publication and the exact run used to verify it against current storage. */
    assertCurrent(key: string, raw: string, run: KpiRun): Promise<void>;
    /** Commit the bundle against the verified run in the same storage transaction. */
    setItem(key: string, value: string, run: KpiRun, guard: () => void): void | Promise<void>;
  };
  /** Use one shared exclusive Web Lock per request key across tabs. */
  withLock<T>(key: string, task: () => Promise<T>): Promise<T>;
}

type DataPin = Receipt['target'];

function assertPin(raw: unknown, kind: 'kpi-tree' | 'data') {
  assertJson(raw);
  const pin = record(raw, ['kind', 'artifactId', 'versionId', 'contentHash']);
  identifier(pin.artifactId);
  identifier(pin.versionId);
  if (
    pin.kind !== kind ||
    typeof pin.contentHash !== 'string' ||
    !/^[a-f0-9]{64}$/.test(pin.contentHash)
  )
    throw new CalculationError('invalid-publication-pin');
}

function targetIdFor(requestId: string) {
  identifier(requestId);
  const artifactId = 'kpi-data:' + requestId;
  identifier(artifactId);
  return artifactId;
}

function sourceTable(candidate: Candidate): StructuredData {
  const headings = {
    metric: '指標ID',
    definition: '定義ID',
    month: '対象月',
    series: '系列',
    scenario: 'シナリオ',
    coverage: '対象範囲',
    calendar: '暦ID',
    timezone: 'タイムゾーン',
    start: '開始日',
    end: '終了日（排他的）',
    [valueFieldId]: '値（十進文字列）',
    unit: '単位',
    meaning: '意味',
    quality: '品質',
    evidence: '証拠ID',
    basis: '計算根拠',
  };
  return {
    schemaVersion: 2,
    columns: Object.entries(headings).map(([id, name]) => ({ id, name, type: 'text' })),
    rows: candidate.values.map(({ selection, period, unit, meaning, value }, index) => ({
      id: 'result-' + (index + 1),
      values: {
        metric: selection.metricId,
        definition: selection.definitionId,
        month: selection.periodKey,
        series: selection.series,
        scenario: selection.scenarioId ?? null,
        coverage: selection.coverageKey,
        calendar: period.calendarId,
        timezone: period.timezone,
        start: period.startInclusive,
        end: period.endExclusive,
        [valueFieldId]: value.decimal,
        unit,
        meaning,
        quality: value.quality,
        evidence: JSON.stringify(value.evidenceIds),
        basis: candidate.basisHash,
      },
    })),
  };
}

function receiptFor(
  requestId: string,
  candidate: Candidate,
  inputSnapshotHash: string,
  target: Artifact<StructuredData>,
) {
  const version = target.versions[0];
  return {
    schemaVersion: 1 as const,
    policyVersion,
    requestId,
    digest: candidate.requestDigest,
    source: candidate.source,
    target: {
      kind: 'data' as const,
      artifactId: version.artifactId,
      versionId: version.versionId,
      contentHash: version.contentHash,
    },
    runId: candidate.runId,
    allowEstimated: candidate.allowance.allowEstimated,
    basis: {
      engineVersion: candidate.engineVersion,
      inputSnapshotHash,
      basisHash: candidate.basisHash,
      resultHash: candidate.resultHash,
    },
    rows: candidate.values.map(({ selection, period, scope }, index) => ({
      rowId: version.content.rows[index].id,
      fieldId: valueFieldId,
      selection,
      period,
      scope,
    })),
  };
}

type Receipt = ReturnType<typeof receiptFor>;

function requiredEdges(receipt: Receipt) {
  return receipt.rows.map((row) => ({
    policyVersion,
    requestId: receipt.requestId,
    source: receipt.source,
    target: receipt.target,
    runId: receipt.runId,
    basis: receipt.basis,
    ...row,
  }));
}

function readStored(raw: string) {
  const value: unknown = JSON.parse(raw);
  assertJson(value);
  return record(value, ['artifact', 'receipt'], ['dependencies']);
}

type StoredPublication = ReturnType<typeof readStored>;

function guardFor(
  authority: LocalKpiPublicationAuthority,
  scope: KpiPublicationScope,
  operations: Operation[],
) {
  const generations = operations.map((operation) => authority.generation(scope, operation));
  if (generations.some((generation) => !Number.isSafeInteger(generation)))
    throw new CalculationError('publication-access-denied');
  return () => {
    if (
      operations.some(
        (operation, index) => authority.generation(scope, operation) !== generations[index],
      )
    )
      throw new CalculationError('publication-access-changed');
  };
}

async function prepare(
  authority: LocalKpiPublicationAuthority,
  scope: KpiPublicationScope,
  request: KpiPublicationRequest,
  guard: () => void,
) {
  try {
    const basis = await authority.loadRun(scope.source, request.runId);
    guard();
    if (!basis) throw new CalculationError('publication-source-unavailable');
    assertJson(basis.run);
    const run = clone(basis.run);
    const candidate = await prepareKpiPublication(basis.artifact, run, request.targets, {
      allowEstimated: request.allowEstimated,
    });
    if (!canonicalEqual(candidate.source, scope.source) || candidate.runId !== request.runId)
      throw new CalculationError('publication-source-mismatch');
    const table = sourceTable(candidate);
    if (!isStructuredData(table)) throw new CalculationError('invalid-publication-data');
    return { candidate, run, table };
  } finally {
    guard();
  }
}

type Prepared = Awaited<ReturnType<typeof prepare>>;

async function inspect(
  stored: StoredPublication,
  requestId: string,
  targetId: string,
  prepared: Prepared,
) {
  const artifact = deserializeArtifact(JSON.stringify(stored.artifact));
  const version = artifact.versions[0];
  if (
    artifact.kind !== 'data' ||
    artifact.id !== targetId ||
    artifact.versions.length !== 1 ||
    version.parentVersionId !== null ||
    artifact.draft.baseVersionId !== version.versionId ||
    !canonicalEqual(artifact.draft.content, version.content) ||
    !canonicalEqual(version.content, prepared.table)
  )
    throw new CalculationError('invalid-publication-data');
  if ((await contentHash(prepared.table)) !== version.contentHash)
    throw new CalculationError('publication-target-hash-mismatch');
  const data = artifact as Artifact<StructuredData>;
  const receipt = receiptFor(requestId, prepared.candidate, prepared.run.inputSnapshotHash, data);
  if (!canonicalEqual(stored.receipt, receipt))
    throw new CalculationError('publication-receipt-mismatch');
  if (!canonicalEqual(stored.dependencies, requiredEdges(receipt)))
    throw new CalculationError('publication-dependency-mismatch');
  return deepFreeze({ artifact: data, receipt });
}

function readRequest(stored: StoredPublication, requestId: string, source: KpiRunSource) {
  const receipt = record(stored.receipt, [
    'schemaVersion',
    'policyVersion',
    'requestId',
    'digest',
    'source',
    'target',
    'runId',
    'allowEstimated',
    'basis',
    'rows',
  ]);
  if (
    receipt.schemaVersion !== 1 ||
    receipt.policyVersion !== policyVersion ||
    receipt.requestId !== requestId ||
    typeof receipt.digest !== 'string' ||
    !canonicalEqual(receipt.source, source) ||
    typeof receipt.allowEstimated !== 'boolean' ||
    !Array.isArray(receipt.rows) ||
    !receipt.rows.length ||
    receipt.rows.length > 100
  )
    throw new CalculationError('invalid-publication-receipt');
  identifier(receipt.runId);
  return {
    digest: receipt.digest,
    request: {
      requestId,
      source,
      runId: receipt.runId,
      allowEstimated: receipt.allowEstimated,
      targets: receipt.rows.map(
        (row) => record(row, ['rowId', 'fieldId', 'selection', 'period', 'scope']).selection,
      ) as KpiRunSelection[],
    },
  };
}

/** Local reference Host. Dependent Data can only be read through the guarded path. */
export function createLocalKpiPublicationHost({
  authority,
  storage,
  withLock,
}: LocalKpiPublicationOptions) {
  async function assertCurrent(key: string, raw: string, run: KpiRun, guard: () => void) {
    try {
      await storage.assertCurrent(key, raw, run);
    } finally {
      guard();
    }
  }

  async function read(requestId: string, rawSource: KpiRunSource, target?: DataPin) {
    const targetArtifactId = targetIdFor(requestId);
    assertPin(rawSource, 'kpi-tree');
    const scope = deepFreeze({ source: clone(rawSource), targetArtifactId });
    if (target && target.artifactId !== targetArtifactId)
      throw new CalculationError('publication-target-mismatch');
    const guard = guardFor(authority, scope, ['read']);
    const key = kpiPublicationStorageKey(requestId);
    const raw = await storage.getItem(key);
    guard();
    if (raw === null) return undefined;
    const stored = readStored(raw);
    const { request } = readRequest(stored, requestId, scope.source);
    const prepared = await prepare(authority, scope, request, guard);
    const result = await inspect(stored, requestId, scope.targetArtifactId, prepared);
    if (target && !canonicalEqual(result.receipt.target, target))
      throw new CalculationError('publication-target-mismatch');
    await assertCurrent(key, raw, prepared.run, guard);
    return result;
  }
  return {
    async publish(input: KpiPublicationRequest) {
      assertJson(input);
      record(input, ['requestId', 'source', 'runId', 'targets', 'allowEstimated']);
      const request = clone(input);
      const targetArtifactId = targetIdFor(request.requestId);
      identifier(request.runId);
      assertPin(request.source, 'kpi-tree');
      if (typeof request.allowEstimated !== 'boolean')
        throw new CalculationError('invalid-publication-policy');
      const key = kpiPublicationStorageKey(request.requestId);
      const scope = deepFreeze({ source: request.source, targetArtifactId });
      const operations: Operation[] = ['read', 'publish'];
      if (request.allowEstimated) operations.push('publish-estimated');
      const guard = guardFor(authority, scope, operations);
      return withLock(key, async () => {
        guard();
        const prepared = await prepare(authority, scope, request, guard);
        const raw = await storage.getItem(key);
        guard();
        if (raw !== null) {
          const previous = readStored(raw);
          const { digest } = readRequest(previous, request.requestId, request.source);
          if (digest !== prepared.candidate.requestDigest)
            throw new CalculationError('publication-request-reused');
          const existing = await inspect(
            previous,
            request.requestId,
            scope.targetArtifactId,
            prepared,
          );
          await assertCurrent(key, raw, prepared.run, guard);
          return existing;
        }
        const draft = createArtifact('data', 'KPIの固定結果', prepared.table);
        const artifact = await commitVersion(
          { ...draft, id: scope.targetArtifactId },
          null,
          'KPI publication',
        );
        const receipt = receiptFor(
          request.requestId,
          prepared.candidate,
          prepared.run.inputSnapshotHash,
          artifact,
        );
        const bundle = { artifact, receipt, dependencies: requiredEdges(receipt) };
        assertJson(bundle);
        const encoded = JSON.stringify(bundle);
        guard();
        // The storage port commits the immutable Data, receipt and index together.
        await storage.setItem(key, encoded, prepared.run, guard);
        guard();
        return deepFreeze({ artifact, receipt });
      });
    },
    /** Recover a publication's pin in its guarded source UI after reload. */
    findPublished(requestId: string, source: KpiRunSource) {
      return read(requestId, source);
    },
    async readFixed(requestId: string, source: KpiRunSource, rawTarget: DataPin) {
      assertPin(rawTarget, 'data');
      const result = await read(requestId, source, clone(rawTarget));
      if (!result) throw new CalculationError('publication-unavailable');
      return result;
    },
  };
}
