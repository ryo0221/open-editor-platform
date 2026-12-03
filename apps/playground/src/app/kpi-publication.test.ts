import {
  canonicalEqual,
  commitVersion,
  contentHash,
  createArtifact,
  updateDraft,
} from '@editor-platform/artifact-core';
import {
  emptyKpiContent,
  prepareSavedKpiRun,
  type KpiRunSelection,
} from '@editor-platform/kpi-tree-core';
import { validateData } from '@editor-platform/structured-data/model';
import { expect, it, vi } from 'vitest';
import {
  createLocalKpiPublicationHost,
  type KpiPublicationRequest,
  type LocalKpiPublicationAuthority,
} from './kpi-publication';

const actual: KpiRunSelection = {
  metricId: 'sales',
  definitionId: 'sales/1',
  calendarId: 'fiscal/1',
  timezone: 'Asia/Tokyo',
  periodKey: '2026-06',
  series: 'actual',
  coverageKey: 'company',
};
const estimate: KpiRunSelection = { ...actual, series: 'forecast' };
const exact = '9007199254740993';
const observed = {
  state: 'known',
  decimal: exact,
  quality: 'observed',
  evidenceId: 'report',
} as const;

async function fixture() {
  const content = emptyKpiContent({
    id: actual.calendarId,
    timezone: actual.timezone,
    firstMonth: actual.periodKey,
    monthCount: 1,
  });
  content.metrics = [
    {
      id: actual.metricId,
      activeDefinitionId: actual.definitionId,
      role: 'kpi',
      name: '売上高',
      description: '',
    },
  ];
  content.definitions = [
    {
      id: actual.definitionId,
      metricId: actual.metricId,
      populationId: 'company',
      unit: 'currency:JPY:0',
      meaning: 'monthly-sales',
      valueKind: 'flow',
      rollup: { kind: 'sum' },
      direction: 'higher',
    },
  ];
  content.populations = [
    { id: 'company', definitionVersion: 'company/1', leafIds: ['a'], filterEvidenceId: 'report' },
  ];
  content.coverages = [
    {
      key: actual.coverageKey,
      populationId: 'company',
      leafIds: ['a'],
      partitionEvidenceId: 'report',
    },
  ];
  content.evidence = [{ id: 'report', kind: 'manual', note: 'Synthetic report' }];
  content.observations = [
    {
      id: 'actual',
      definitionId: actual.definitionId,
      periodKey: actual.periodKey,
      coverageKey: actual.coverageKey,
      series: 'actual',
      datum: observed,
    },
    {
      id: 'forecast',
      definitionId: actual.definitionId,
      periodKey: actual.periodKey,
      coverageKey: actual.coverageKey,
      series: 'forecast',
      datum: { ...observed, quality: 'estimated', decimal: '120000' },
    },
  ];
  const artifact = await commitVersion(
    createArtifact('kpi-tree', 'Synthetic KPI', content),
    null,
    null,
  );
  const run = await prepareSavedKpiRun(artifact, artifact.versions[0].versionId, 'june-run', [
    actual,
    estimate,
  ]);
  const request: KpiPublicationRequest = {
    requestId: 'publication-june',
    runId: run.runId,
    source: run.source,
    targets: [actual],
    allowEstimated: false,
  };
  const values = new Map<string, string>();
  const storage = {
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      values.set(key, value);
    }),
    async assertCurrent(key: string, raw: string, expected: typeof run) {
      if (storage.getItem(key) !== raw) throw new Error('publication-storage-changed');
      const current = await loadRun(expected.source, expected.runId);
      if (!current || !canonicalEqual(current.run, expected))
        throw new Error('publication-source-unavailable');
    },
  };
  const loadRun = vi.fn<LocalKpiPublicationAuthority['loadRun']>(async () => ({ artifact, run }));
  const authority: LocalKpiPublicationAuthority = { loadRun, generation: () => 1 };
  let pending = Promise.resolve();
  const makeHost = () =>
    createLocalKpiPublicationHost({
      storage,
      authority,
      withLock(_key, task) {
        const result = pending.then(task);
        pending = result.then(
          () => undefined,
          () => undefined,
        );
        return result;
      },
    });
  function alter(update: (value: Record<string, unknown>) => void) {
    const [key, raw] = [...values][0];
    const value = JSON.parse(raw);
    update(value);
    values.set(key, JSON.stringify(value));
  }
  return { request, artifact, run, content, values, storage, authority, loadRun, makeHost, alter };
}

it('commits native Data, receipt and dependencies once and reopens the exact Data version', async () => {
  const { request, makeHost, run, storage } = await fixture();
  const host = makeHost();
  const first = await host.publish(request);
  const version = first.artifact.versions[0];
  expect(validateData(version.content)).toEqual([]);
  expect(version.content.columns).toContainEqual(
    expect.objectContaining({ id: 'decimal', type: 'text' }),
  );
  expect(version.content.rows[0].values).toMatchObject({
    decimal: exact,
    unit: 'currency:JPY:0',
    meaning: 'monthly-sales',
    quality: 'observed',
    basis: run.basisHash,
  });
  expect(first.receipt).toMatchObject({
    source: run.source,
    target: { versionId: version.versionId, contentHash: version.contentHash },
    basis: { inputSnapshotHash: run.inputSnapshotHash, resultHash: run.resultHash },
    rows: [
      {
        fieldId: 'decimal',
        selection: actual,
        period: {
          timezone: 'Asia/Tokyo',
          startInclusive: '2026-06-01',
          endExclusive: '2026-07-01',
        },
        scope: { definitionVersion: 'company/1', leafIds: ['a'] },
      },
    ],
  });
  expect(
    await makeHost().readFixed(request.requestId, request.source, first.receipt.target),
  ).toEqual(first);
  expect(storage.setItem).toHaveBeenCalledTimes(1);
  await expect(
    host.readFixed(request.requestId, request.source, {
      ...first.receipt.target,
      versionId: 'other-version',
    }),
  ).rejects.toThrow('publication-target-mismatch');
});

it('serializes concurrent same-digest sends and rejects reuse of the request ID', async () => {
  const { request, makeHost, storage } = await fixture();
  const both = { ...request, targets: [estimate, actual], allowEstimated: true };
  const [first, retry] = await Promise.all([
    makeHost().publish(both),
    makeHost().publish({ ...both, targets: [actual, estimate] }),
  ]);
  expect(retry).toEqual(first);
  expect(storage.setItem).toHaveBeenCalledTimes(1);
  await expect(makeHost().publish(request)).rejects.toThrow('publication-request-reused');
});

it('requires the estimate permission from the Host in addition to the input flag', async () => {
  const { request, makeHost, authority, values, loadRun } = await fixture();
  authority.generation = (_scope, action) => (action === 'publish-estimated' ? null : 1);
  await expect(
    makeHost().publish({ ...request, targets: [estimate], allowEstimated: true }),
  ).rejects.toThrow('publication-access-denied');
  expect(loadRun).not.toHaveBeenCalled();
  await expect(makeHost().publish({ ...request, targets: [estimate] })).rejects.toThrow(
    'estimate-approval-required',
  );
  expect(values.size).toBe(0);
});

it.each([
  [
    'missing-index',
    (value: Record<string, unknown>) => {
      delete value.dependencies;
    },
  ],
  [
    'missing-edge',
    (value: Record<string, unknown>) => {
      (value.dependencies as unknown[]).pop();
    },
  ],
  [
    'extra-edge',
    (value: Record<string, unknown>) => {
      const edges = value.dependencies as unknown[];
      edges.push(edges[0]);
    },
  ],
  [
    'wrong-edge',
    (value: Record<string, unknown>) => {
      (value.dependencies as Array<{ fieldId: string }>)[0].fieldId = 'unit';
    },
  ],
])('refuses a %s even if the saved Data and receipt are intact', async (_case, change) => {
  const { request, makeHost, alter } = await fixture();
  const both = { ...request, targets: [actual, estimate], allowEstimated: true };
  const host = makeHost();
  const saved = await host.publish(both);
  alter(change);
  await expect(
    host.readFixed(request.requestId, request.source, saved.receipt.target),
  ).rejects.toThrow('publication-dependency-mismatch');
  await expect(host.publish(both)).rejects.toThrow('publication-dependency-mismatch');
});

it('rejects altered receipt rows and missing receipts, including when the index still has every edge', async () => {
  const { request, makeHost, alter } = await fixture();
  const host = makeHost();
  const saved = await host.publish(request);
  alter((value) => {
    (value.receipt as { rows: Array<{ rowId: string }> }).rows[0].rowId = 'other-row';
  });
  await expect(
    host.readFixed(request.requestId, request.source, saved.receipt.target),
  ).rejects.toThrow('publication-receipt-mismatch');
  alter((value) => {
    delete value.receipt;
  });
  await expect(
    host.readFixed(request.requestId, request.source, saved.receipt.target),
  ).rejects.toThrow();
});

it('keeps the old run and Data fixed across subsequent source versions', async () => {
  const { request, artifact, run, content, makeHost, loadRun } = await fixture();
  const saved = await makeHost().publish(request);
  content.observations[0].datum = { ...observed, decimal: '200000' };
  const latest = await commitVersion(updateDraft(artifact, content), null, null);
  loadRun.mockResolvedValue({ artifact: latest, run });
  expect(
    await makeHost().readFixed(request.requestId, request.source, saved.receipt.target),
  ).toEqual(saved);
  loadRun.mockResolvedValue(undefined);
  await expect(
    makeHost().readFixed(request.requestId, request.source, saved.receipt.target),
  ).rejects.toThrow('publication-source-unavailable');
});

it('rejects changed Data even when it carries a new matching content hash', async () => {
  const { request, makeHost, alter } = await fixture();
  const host = makeHost();
  const saved = await host.publish(request);
  const artifact = structuredClone(saved.artifact);
  artifact.draft.content.rows[0].values.decimal = '999';
  artifact.versions[0].content = artifact.draft.content;
  artifact.versions[0].contentHash = await contentHash(artifact.draft.content);
  alter((value) => {
    value.artifact = artifact;
  });
  await expect(
    host.readFixed(request.requestId, request.source, saved.receipt.target),
  ).rejects.toThrow('invalid-publication-data');
});

it('refuses publication if source permission changes while preparation is pending', async () => {
  const { request, makeHost, authority, loadRun, values, artifact, run } = await fixture();
  let generation = 1;
  authority.generation = () => generation;
  loadRun.mockImplementationOnce(async () => {
    generation++;
    return { artifact, run };
  });
  await expect(makeHost().publish(request)).rejects.toThrow('publication-access-changed');
  expect(values.size).toBe(0);
});

it('rechecks current permission on retry and before delivering Data after an async read', async () => {
  const { request, makeHost, authority, loadRun, artifact, run, storage } = await fixture();
  const saved = await makeHost().publish(request);
  let generation: number | null = null;
  authority.generation = () => generation;
  loadRun.mockClear();
  storage.getItem.mockClear();
  const read = () => makeHost().readFixed(request.requestId, request.source, saved.receipt.target);
  await expect(read()).rejects.toThrow('publication-access-denied');
  await expect(makeHost().publish(request)).rejects.toThrow('publication-access-denied');
  expect(storage.getItem).not.toHaveBeenCalled();
  expect(loadRun).not.toHaveBeenCalled();
  generation = 2;
  loadRun.mockImplementationOnce(async () => {
    generation = 3;
    return { artifact, run };
  });
  await expect(read()).rejects.toThrow('publication-access-changed');
  expect(await read()).toEqual(saved);
});

it('rejects an initially intact bundle when a required edge disappears during verification', async () => {
  const { request, makeHost, loadRun, artifact, run, alter } = await fixture();
  const host = makeHost();
  const saved = await host.publish(request);
  loadRun.mockImplementationOnce(async () => {
    alter((bundle) => {
      bundle.dependencies = [];
    });
    return { artifact, run };
  });
  await expect(
    host.readFixed(request.requestId, request.source, saved.receipt.target),
  ).rejects.toThrow('publication-storage-changed');
});

it.each(['find', 'read', 'retry'] as const)(
  'refuses to %s a publication whose run disappears during verification',
  async (mode) => {
    const { request, makeHost, loadRun, artifact, run } = await fixture();
    const host = makeHost();
    const saved = await host.publish(request);
    loadRun.mockResolvedValueOnce({ artifact, run }).mockResolvedValue(undefined);
    const delivers = {
      find: () => host.findPublished(request.requestId, request.source),
      read: () => host.readFixed(request.requestId, request.source, saved.receipt.target),
      retry: () => host.publish(request),
    };
    await expect(delivers[mode]()).rejects.toThrow('publication-source-unavailable');
  },
);

it('leaves nothing published if storage fails and supports an exact retry', async () => {
  const { request, makeHost, storage, values } = await fixture();
  storage.setItem.mockImplementationOnce(() => {
    throw new Error('quota');
  });
  await expect(makeHost().publish(request)).rejects.toThrow('quota');
  expect(values.size).toBe(0);
  expect((await makeHost().publish(request)).receipt.source).toEqual(request.source);
  expect(values.size).toBe(1);
});
