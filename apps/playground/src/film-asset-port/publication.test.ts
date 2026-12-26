import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import type {
  OutputPublication,
  RunAuthority,
  RunReservation,
} from '@editor-platform/editor-host/asset-port/reference';
import {
  actor,
  conformanceAuthority,
  deferred,
  fixture,
  intruder,
  metadata,
  originalBytes,
  requestFor,
  reservation,
  retainManifests,
  signal,
  smallRequest,
} from '../../../../packages/editor-host/src/asset-port/conformance.test.fixture';
import { createPlaygroundAssetHost, measureBlob } from './index';

async function preparedHost() {
  const policy = conformanceAuthority();
  let disclosure: 'full' | 'status-only' | undefined = 'full';
  let delegate = false;
  const authority: RunAuthority = {
    ...policy.authority,
    disclosure: (caller) =>
      (caller === actor || (caller === intruder && delegate)) && disclosure
        ? { level: disclosure, compareInputs: disclosure === 'full' }
        : undefined,
  };
  const host = createPlaygroundAssetHost({
    now: policy.now,
    authority,
    mayIngest: (caller) => caller === actor,
    physicalBytes: 24,
    projectQuotas: new Map([['film-A', { logicalBytes: 24, physicalBytes: 24 }]]),
    leaseMs: 60_000,
    maxReadBytes: 3,
    maxBufferedBytes: 6,
  });
  const { asset } = smallRequest;
  await host.ingest(actor, asset.projectId, metadata(asset), new Blob([originalBytes]), signal());
  await retainManifests(host.catalog, asset);
  const run = reservation(smallRequest);
  return {
    ...host,
    policy,
    run,
    setDisclosure: (newLevel: typeof disclosure) => {
      disclosure = newLevel;
    },
    allowDelegate: () => {
      delegate = true;
    },
  };
}

async function reserve({ runs, run, policy }: Awaited<ReturnType<typeof preparedHost>>) {
  const result = await runs.reserve(run, policy.expiresAt);
  if (result.status !== 'reserved') throw new Error(result.code);
  return { runId: run.runId, inputPin: result.inputPin };
}

function publicationFixture(
  options: {
    inspectCandidate?: () => void | Promise<void>;
    differentOutput?: boolean;
    differentRun?: boolean;
    verificationResult?: 'PASS' | 'FAIL' | 'NOT RUN';
  } = {},
) {
  const trace: string[] = [];
  const output = new Blob([originalBytes]);
  const row = 'independent-fixture-read';
  const publication: OutputPublication<Blob> = {
    requiredRows: [row],
    async saveAndMeasure(signal) {
      trace.push('save');
      return { saved: output, identity: await measureBlob(output, signal) };
    },
    async verify(saved, run, signal) {
      signal.throwIfAborted();
      trace.push('verify');
      // Verify the actual saved file using Node crypto, independently of the writer's hash.
      const bytes = new Uint8Array(
        await (options.differentOutput ? new Blob(['ABCDEF']) : saved).arrayBuffer(),
      );
      const output = {
        sha256: createHash('sha256').update(bytes).digest('hex'),
        byteLength: bytes.length,
      };
      return {
        receiptId: 'verifier-receipt',
        run: options.differentRun ? { ...run, recipePin: 'other-recipe' } : run,
        output,
        rows: [
          {
            id: row,
            implementation: 'node:crypto',
            version: process.versions.node,
            settings: 'SHA-256 of saved bytes',
            result: options.verificationResult ?? 'PASS',
          },
        ],
      };
    },
    async stageCandidate() {
      trace.push('candidate');
      await options.inspectCandidate?.();
    },
    async stageReferences() {
      trace.push('references');
    },
    accept(saved, verification, receipt) {
      expect(saved).toBe(output);
      expect(verification.output.sha256).toBe(smallRequest.asset.sha256);
      expect(receipt.status).toBe('accepted');
      trace.push('accepted');
    },
    rollback() {
      trace.push('rollback');
    },
  };
  return { publication, trace };
}

it('rejects an invalid request before reserving or creating a receipt', async () => {
  const host = await preparedHost();
  expect(
    await host.runs.reserve(host.run, host.policy.expiresAt, {
      asset: smallRequest.asset,
      range: { start: 1, endExclusive: 1 },
    }),
  ).toEqual(fixture('予約前の拒否').expected.value);
  expect(host.runs.find(actor, host.run.runId)).toBeUndefined();
  expect(await host.runs.replay(actor, { runId: host.run.runId, inputPin: 'no-pin' })).toEqual({
    status: 'rejected',
    code: 'access-denied',
  });
  await reserve(host);
});

it('binds accepted bytes to an independent receipt and replays only currently disclosable data', async () => {
  const host = await preparedHost();
  const replay = await reserve(host);
  const { publication, trace } = publicationFixture();
  const receipt = await host.runs.publish(actor, replay.runId, publication, signal());
  expect(receipt).toEqual(fixture('公開の確定と再送').expected.value);
  expect(trace).toEqual(['save', 'verify', 'candidate', 'references', 'accepted']);
  expect(await host.runs.replay(actor, replay)).toBe(receipt);
  expect(await host.runs.replay(intruder, replay)).toEqual(
    fixture('拒否・別の主体による receipt の再送').expected.value,
  );
  host.allowDelegate();
  expect(await host.runs.replay(intruder, replay)).toBe(receipt);
  expect(
    await host.runs.replay(actor, { ...replay, inputPin: 'different-destination-input' }),
  ).toEqual(fixture('拒否・同じ実行 ID の異なる入力').expected.value);
  host.policy.revoke();
  host.setDisclosure('status-only');
  expect(await host.runs.replay(actor, replay)).toEqual(
    fixture('再送・権限失効後の状態だけの開示').expected.value,
  );
  expect(
    await host.runs.replay(actor, { ...replay, inputPin: 'different-destination-input' }),
  ).toEqual({ status: 'rejected', code: 'access-denied' });
  host.setDisclosure(undefined);
  expect(await host.runs.replay(actor, replay)).toEqual(
    fixture('拒否・権限失効後の receipt の再送').expected.value,
  );
  host.setDisclosure('full');
  expect(await host.runs.replay(actor, replay)).toBe(receipt);
});

it('rechecks disclosure after waiting for an existing run without repeating publication', async () => {
  const host = await preparedHost();
  const replay = await reserve(host);
  const entered = deferred();
  const unblock = deferred();
  const { publication, trace } = publicationFixture({
    inspectCandidate: async () => {
      entered.release();
      await unblock.done;
    },
  });
  const first = host.runs.publish(actor, replay.runId, publication, signal());
  await entered.done;
  const waiting = host.runs.replay(actor, replay);
  const duplicate = host.runs.publish(actor, replay.runId, publication, signal());
  host.setDisclosure(undefined);
  unblock.release();

  expect(await waiting).toEqual(fixture('拒否・権限失効後の receipt の再送').expected.value);
  expect(await duplicate).toEqual({ status: 'rejected', code: 'access-denied' });
  expect(await first).toMatchObject({ status: 'accepted' });
  expect(trace).toEqual(['save', 'verify', 'candidate', 'references', 'accepted']);
});

it('records revocation after reservation and does not resume or publish a failed run on retry', async () => {
  const host = await preparedHost();
  const replay = await reserve(host);
  const port = host.loans.forActor(actor);
  const grant = await port.openLease(smallRequest, signal());
  if (grant.status !== 'granted') throw new Error(grant.code);
  host.policy.revoke();
  expect(
    await port.readRange(requestFor(grant.lease, { start: 1, endExclusive: 4 }), signal()),
  ).toEqual({ status: 'rejected', code: 'authorization-revoked' });
  expect(await host.runs.replay(actor, replay)).toEqual(
    fixture('予約後の失効と再送').expected.value,
  );
  const { publication, trace } = publicationFixture();
  expect(await host.runs.publish(actor, replay.runId, publication, signal())).toEqual({
    status: 'rejected',
    code: 'access-denied',
  });
  expect(trace).toEqual([]);
});

it('rolls back candidate publication if the adopted version changes before acceptance', async () => {
  const host = await preparedHost();
  const { runId } = await reserve(host);
  const { publication, trace } = publicationFixture({
    inspectCandidate: host.policy.changeVersion,
  });
  expect(await host.runs.publish(actor, runId, publication, signal())).toEqual(
    fixture('公開直前の固定版変更').expected.value,
  );
  expect(trace).toEqual(['save', 'verify', 'candidate', 'rollback']);
});

it.each([
  { differentOutput: true },
  { differentRun: true },
  { verificationResult: 'FAIL' as const },
  { verificationResult: 'NOT RUN' as const },
])(
  'leaves the output private when the independent verification is wrong or incomplete (%o)',
  async (failure) => {
    const host = await preparedHost();
    const replay = await reserve(host);
    const { publication, trace } = publicationFixture(failure);
    const result = await host.runs.publish(actor, replay.runId, publication, signal());
    expect(result).toEqual(fixture('拒否・独立検証の receipt が別出力を指す').expected.value);
    expect(trace).toEqual(['save', 'verify', 'rollback']);
    expect(await host.runs.replay(actor, replay)).toBe(result);
  },
);

it('rejects verification without a required row and binds the replay pin to all inputs', async () => {
  const a = await preparedHost();
  const b = await preparedHost();
  const expected = await reserve(a);
  const changes: RunReservation = { ...b.run, destinationId: 'another-destination' };
  const actual = await b.runs.reserve(changes, b.policy.expiresAt);
  expect(actual).toMatchObject({ status: 'reserved' });
  if (actual.status !== 'reserved') throw new Error(actual.code);
  expect(actual.inputPin).not.toBe(expected.inputPin);
  const { publication, trace } = publicationFixture();
  expect(
    await a.runs.publish(
      actor,
      expected.runId,
      { ...publication, requiredRows: ['required-decode'] },
      signal(),
    ),
  ).toEqual(fixture('拒否・独立検証の receipt が別出力を指す').expected.value);
  expect(trace).toEqual(['save', 'verify', 'rollback']);
});
