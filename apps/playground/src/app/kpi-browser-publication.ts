import { canonicalEqual, clone, contentHash, type Artifact } from '@editor-platform/artifact-core';
import { CalculationError } from '@editor-platform/calculation-core';
import {
  assertKpiContent,
  createKpiRunHistory,
  inspectKpiRunHistory,
  prepareSavedKpiRun,
  retainKpiRun,
  type KpiRun,
  type KpiRunSelection,
  type KpiRunSource,
} from '@editor-platform/kpi-tree-core';
import { browserKpiStorage } from './kpi-browser-storage';
import {
  createLocalKpiPublicationHost,
  type LocalKpiPublicationAuthority,
} from './kpi-publication';

export async function kpiBrowserRequest(
  source: KpiRunSource,
  target: KpiRunSelection,
  allowEstimated: boolean,
) {
  const runId = 'run:' + (await contentHash({ source, target }));
  const requestId = await contentHash({ source, runId, allowEstimated });
  return { requestId, source, runId, targets: [target], allowEstimated };
}

export function browserKpiPublication(
  readArtifact: (id: string) => Promise<Artifact<unknown> | undefined>,
  generation: LocalKpiPublicationAuthority['generation'],
) {
  const locks = navigator.locks;
  const available = typeof locks?.request === 'function';
  const withLock = async <T>(key: string, task: () => Promise<T>): Promise<T> => {
    if (!available) throw new CalculationError('publication-lock-unavailable');
    return await locks.request(key, task);
  };

  const runKey = (source: KpiRunSource) => 'ep-kpi-runs:v1:' + source.artifactId;
  async function history(source: KpiRunSource) {
    const raw = await browserKpiStorage.getItem(runKey(source));
    const retained =
      raw === null ? createKpiRunHistory() : (await inspectKpiRunHistory(JSON.parse(raw))).history;
    return { raw, retained };
  }

  async function loadSource(source: KpiRunSource) {
    const artifact = await readArtifact(source.artifactId);
    const version = artifact?.versions.find(({ versionId }) => versionId === source.versionId);
    if (
      !artifact ||
      artifact.kind !== 'kpi-tree' ||
      artifact.id !== source.artifactId ||
      !version ||
      version.contentHash !== source.contentHash
    )
      throw new CalculationError('publication-source-unavailable');
    const content = version.content;
    assertKpiContent(content);
    // The local authority only issues results whose evidence is within the saved source.
    if (content.evidence.some(({ kind }) => kind === 'saved'))
      throw new CalculationError('publication-external-source-unavailable');
    return artifact;
  }

  function publication(staged?: {
    run: KpiRun;
    before: Awaited<ReturnType<typeof history>>;
    guard(): void;
  }) {
    return createLocalKpiPublicationHost({
      authority: {
        generation,
        async loadRun(source, runId) {
          const artifact = await loadSource(source);
          if (staged?.run.runId === runId && canonicalEqual(staged.run.source, source))
            return { artifact, run: staged.run };
          const { retained } = await history(source);
          const entry = retained.runs.find((row) => row.runId === runId);
          if (!entry || !canonicalEqual(entry.source, source)) return undefined;
          return {
            artifact,
            run: { ...entry, inputs: retained.inputsByHash[entry.inputSnapshotHash] },
          };
        },
      },
      storage: {
        async getItem(key) {
          const stored = await browserKpiStorage.getItem(key);
          if (staged && stored !== null) throw new CalculationError('publication-run-unavailable');
          return stored;
        },
        async setItem(key, value, guard) {
          const output = { key, expected: null, value };
          if (staged) {
            // This port is called after the Host has accepted the selected values.
            const next = await retainKpiRun(staged.before.retained, staged.run);
            const ledger = {
              key: runKey(staged.run.source),
              expected: staged.before.raw,
              value: JSON.stringify(next),
            };
            if (
              await browserKpiStorage.compareAndSetAll([ledger, output], () => {
                staged.guard();
                guard();
              })
            )
              return;
          } else if (await browserKpiStorage.compareAndSet(key, null, value, guard)) return;
          throw new CalculationError('publication-storage-conflict');
        },
      },
      withLock,
    });
  }

  return {
    async publish(input: Awaited<ReturnType<typeof kpiBrowserRequest>>) {
      const request = clone(input);
      const { source, runId, requestId, targets, allowEstimated } = request;
      const scope = { source, targetArtifactId: 'kpi-data:' + requestId };
      const read = generation(scope, 'read');
      const write = generation(scope, 'publish');
      const estimation = allowEstimated ? generation(scope, 'publish-estimated') : undefined;
      const guard = () => {
        if (
          read === null ||
          write === null ||
          read !== generation(scope, 'read') ||
          write !== generation(scope, 'publish') ||
          (allowEstimated &&
            (estimation === null || estimation !== generation(scope, 'publish-estimated')))
        )
          throw new CalculationError('publication-access-changed');
      };
      guard();
      return withLock(runKey(source), async () => {
        guard();
        const artifact = await loadSource(source);
        const before = await history(source);
        guard();
        const existing = before.retained.runs.find((row) => row.runId === runId);
        const staged =
          existing && canonicalEqual(existing.source, source)
            ? undefined
            : {
                run: await prepareSavedKpiRun(artifact, source.versionId, runId, targets),
                before,
                guard,
              };
        guard();
        return publication(staged).publish(request);
      });
    },
    read(request: Pick<Awaited<ReturnType<typeof kpiBrowserRequest>>, 'requestId' | 'source'>) {
      return publication().findPublished(request.requestId, request.source);
    },
  };
}
