import { expect, test } from 'vitest';
import {
  clone,
  commitVersion,
  createArtifact,
  updateDraft,
  type Artifact,
} from '@editor-platform/artifact-core';
import {
  expenseProcessExample,
  readSavedProcessValue,
  type ProcessContent,
} from '@editor-platform/business-process-core';
import {
  prepareFinanceEdit,
  prepareProcessValueAdoption,
  subscriptionFinanceExample,
  type FinanceContent,
} from '@editor-platform/business-finance-core';
import {
  financePublicationEdges,
  financePublicationId,
  publishFinanceResult,
  verifyFinancePublication,
  type FinancePublicationEntry,
  type FinancePublicationRequest,
} from './finance-publication';

const month = '2026-06';

async function scenario() {
  const process = await commitVersion(
    createArtifact('business-process', 'expense', expenseProcessExample()),
    null,
    null,
  );
  const pinOf = (artifact: Artifact<unknown>, index: number) => ({
    artifactId: artifact.id,
    versionId: artifact.versions[index].versionId,
    contentHash: artifact.versions[index].contentHash,
  });
  const saving = (artifact: Artifact<unknown>, index: number) =>
    readSavedProcessValue(artifact, {
      pin: pinOf(artifact, index),
      selector: {
        comparisonId: 'expense-comparison',
        metricId: 'avoidable-labor-cost',
        periodKey: month,
      },
      allowEstimated: true,
    });
  let plan = createArtifact('business-finance', 'plan', subscriptionFinanceExample());
  const content = plan.draft.content as FinanceContent;
  plan = await commitVersion(
    updateDraft(
      plan,
      prepareProcessValueAdoption(content, await saving(process, 0)).apply(content),
    ),
    null,
    'v1',
  );
  const records = new Map<string, Artifact<unknown>>([
    [process.id, process],
    [plan.id, plan],
  ]);
  const ledger = new Map<string, FinancePublicationEntry>();
  const ports = {
    read: (id: string) => records.get(id),
    ledger: {
      get: (id: string) => ledger.get(id),
      set: (id: string, entry: FinancePublicationEntry) => void ledger.set(id, clone(entry)),
    },
    async createData(artifact: Artifact<unknown>) {
      if (!records.has(artifact.id)) records.set(artifact.id, artifact);
      return records.get(artifact.id)!;
    },
  };
  const request = (artifact: Artifact<unknown>, index: number): FinancePublicationRequest => ({
    source: pinOf(artifact, index),
    scenarioId: null,
    targets: [
      { periodKey: month, metricId: 'operatingProfit' },
      { periodKey: month, metricId: 'closingCash' },
    ],
    allowEstimated: false,
  });
  return { process, plan, records, ledger, ports, request, saving, pinOf };
}

test('publishes fixed finance results as Data with a receipt and the required dependency edges', async () => {
  const { process, plan, records, ledger, ports, request } = await scenario();
  const first = await publishFinanceResult(ports, request(plan, 0));
  const id = await financePublicationId(request(plan, 0));
  expect(first.receipt.target.artifactId).toBe(id);
  const data = records.get(id)!;
  expect(data.kind).toBe('data');
  expect(first.version.content).toMatchObject({
    rows: [
      { values: { metricId: 'operatingProfit', month, decimal: '100000', quality: 'known' } },
      { values: { metricId: 'closingCash', month, decimal: '-100000', quality: 'known' } },
    ],
  });
  expect(first.receipt.source).toMatchObject({ artifactId: plan.id, revision: 1 });
  expect(first.receipt.upstream).toEqual([
    expect.objectContaining({
      driverId: 'process-gross-saving',
      periodKey: month,
      pin: expect.objectContaining({ artifactId: process.id, revision: 1 }),
      selector: {
        comparisonId: 'expense-comparison',
        metricId: 'avoidable-labor-cost',
        periodKey: month,
      },
    }),
  ]);
  const edges = ledger.get(id)!.dependencies;
  expect(edges.map(({ kind }) => kind)).toEqual([
    'finance-to-data',
    'finance-to-data',
    'process-to-finance',
  ]);
  // The same request is idempotent and returns the same immutable Data version.
  const again = await publishFinanceResult(ports, request(plan, 0));
  expect(again.version.versionId).toBe(first.version.versionId);
  expect(records.get(id)!.versions).toHaveLength(1);
});

test('keeps the published Data fixed after 600→480, and publishes the re-adopted value separately', async () => {
  const { process, plan, records, ledger, ports, request, saving } = await scenario();
  const old = await publishFinanceResult(ports, request(plan, 0));
  const revised: ProcessContent = expenseProcessExample();
  const { baseline, candidate } = revised.comparisons[0].inputs;
  for (const workload of [baseline, candidate]) {
    workload.totalCases = 480;
    workload.counts[0].cases = 480;
  }
  const newer = await commitVersion(updateDraft(process, revised), null, null);
  records.set(newer.id, newer);
  // A new process version changes nothing already published.
  const id = old.receipt.target.artifactId;
  await expect(
    verifyFinancePublication(ports.read, ledger.get(id), records.get(id)),
  ).resolves.toMatchObject({
    version: { versionId: old.version.versionId },
  });
  // Re-adopt the new version explicitly and publish from the new finance version.
  const content = plan.versions[0].content as FinanceContent;
  const readopted = prepareProcessValueAdoption(content, await saving(newer, 1)).apply(content);
  const plan2 = await commitVersion(updateDraft(plan, readopted), null, 'v2');
  records.set(plan2.id, plan2);
  const next = await publishFinanceResult(ports, request(plan2, 1));
  expect(next.receipt.target.artifactId).not.toBe(id);
  expect(next.receipt.upstream[0].pin.revision).toBe(2);
  expect(next.receipt.source.revision).toBe(2);
  await expect(
    verifyFinancePublication(ports.read, ledger.get(id), records.get(id)),
  ).resolves.toBeTruthy();
});

test('fails closed on estimates, missing upstream, receipt tampering and missing edges', async () => {
  const { process, plan, records, ledger, ports, request, pinOf } = await scenario();
  // Estimated results need explicit approval.
  const content = plan.versions[0].content as FinanceContent;
  const estimated = prepareFinanceEdit(content, [
    {
      type: 'setInput',
      driverId: 'fixed',
      periodKey: '*',
      value: { state: 'estimated', decimal: '300000' },
    },
  ]).apply(content);
  const plan2 = await commitVersion(updateDraft(plan, estimated), null, 'estimate');
  records.set(plan2.id, plan2);
  await expect(publishFinanceResult(ports, request(plan2, 1))).rejects.toThrow(
    'estimate-approval-required',
  );
  const approved = await publishFinanceResult(ports, {
    ...request(plan2, 1),
    allowEstimated: true,
  });
  expect(approved.version.content).toMatchObject({
    rows: [{ values: { quality: 'estimated' } }, {}],
  });

  const published = await publishFinanceResult(ports, request(plan, 0));
  const id = published.receipt.target.artifactId;
  const entry = ledger.get(id)!;
  // Tampered receipt values, dropped edges or a Data version that is not the published one.
  const tampered = clone(entry);
  tampered.receipt.basis.resultHash = '0'.repeat(64);
  await expect(verifyFinancePublication(ports.read, tampered, records.get(id))).rejects.toThrow(
    'publication-receipt-mismatch',
  );
  const missingEdge = {
    ...clone(entry),
    dependencies: entry.dependencies.filter(({ kind }) => kind !== 'process-to-finance'),
  };
  await expect(verifyFinancePublication(ports.read, missingEdge, records.get(id))).rejects.toThrow(
    'publication-dependency-mismatch',
  );
  expect(financePublicationEdges(entry.receipt)).toEqual(entry.dependencies);
  const otherData = { ...records.get(id)!, versions: [] };
  await expect(verifyFinancePublication(ports.read, entry, otherData)).rejects.toThrow(
    'publication-target-hash-mismatch',
  );
  // Losing the upstream process version denies the derived Data as well.
  records.set(process.id, { ...process, versions: [] });
  await expect(verifyFinancePublication(ports.read, entry, records.get(id))).rejects.toThrow(
    'publication-upstream-unavailable',
  );
  // A finance version that is no longer retained cannot be published or read.
  records.set(plan.id, { ...plan, versions: [] });
  await expect(publishFinanceResult(ports, request(plan, 0))).rejects.toThrow(
    'publication-source-unavailable',
  );
  expect(pinOf(plan2, 1).versionId).not.toBe(pinOf(plan2, 0).versionId);
});
