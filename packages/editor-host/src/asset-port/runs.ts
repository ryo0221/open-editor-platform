import { canonicalEqual, contentHash, deepFreeze } from '@editor-platform/artifact-core';
import type { AssetPortError, AssetRef, ByteRange, FixedRef, Sha256 } from './index';
import type { AssetCatalog, StoredOriginal } from './catalog';
import { containsRange, identifier, positiveInteger, sha256, validAsset } from './values';

export type RunReservation = Readonly<{
  projectId: string;
  runId: string;
  target: FixedRef;
  closurePin: string;
  assets: readonly AssetRef[];
  actorId: string;
  purpose: string;
  destinationId: string;
  recipePin: string;
}>;
export type RunFailure =
  | AssetPortError
  | 'version-changed'
  | 'publication-failed'
  | 'verification-failed';
export type RunReceipt = Readonly<
  | { status: 'accepted'; runId: string; outputSha256: Sha256; outputByteLength: number }
  | { status: 'unaccepted'; runId: string; code: RunFailure }
>;
export type ReceiptReplayRequest = Readonly<{ runId: string; inputPin: string }>;
export type ReceiptReplayResult = Readonly<
  | RunReceipt
  | { status: 'status-only'; runId: string; runStatus: RunReceipt['status'] }
  | { status: 'rejected'; code: 'access-denied' | 'run-input-mismatch' }
>;
export type AdmissionRejection = Readonly<{
  status: 'rejected-before-reservation';
  code: 'invalid-reference' | 'range-out-of-bounds' | 'access-denied' | 'quota-exceeded';
}>;

export type HostAccess = Readonly<{ expiresAt: number; signal?: AbortSignal }>;
type Operation = 'reserve' | 'read' | 'publish' | 'accept';
export interface RunAuthority {
  /** Evaluate current actor, purpose, destination and (where supplied) the whole asset/range. */
  authorize(
    run: RunReservation,
    operation: Operation,
    asset?: AssetRef,
    range?: ByteRange,
  ): HostAccess | 'access-denied' | 'authorization-revoked';
  /** Verify the adopted target and complete, cycle-checked transitive closure against current pins. */
  isCurrent(run: RunReservation): boolean;
  /** Explicitly grant disclosure to the original actor or an authorized delegate. */
  disclosure(
    actorId: string,
    run: RunReservation,
  ): { level: 'full' | 'status-only'; compareInputs: boolean } | undefined;
}

export interface OutputIdentity {
  readonly sha256: Sha256;
  readonly byteLength: number;
}

export interface VerificationRow {
  readonly id: string;
  readonly implementation: string;
  readonly version: string;
  readonly settings: string;
  readonly result: 'PASS' | 'FAIL' | 'NOT RUN';
}

export interface IndependentVerification {
  readonly receiptId: string;
  readonly run: RunReservation;
  readonly output: OutputIdentity;
  readonly rows: readonly VerificationRow[];
}

/** Trusted Host wiring. Candidate and reference staging must remain invisible until accept. */
export interface OutputPublication<Saved> {
  saveAndMeasure(signal: AbortSignal): Promise<{ saved: Saved; identity: OutputIdentity }>;
  /** Open the saved bytes in a separate verifier with the pinned format-specific C5 checks. */
  verify(saved: Saved, run: RunReservation, signal: AbortSignal): Promise<IndependentVerification>;
  requiredRows: readonly string[];
  stageCandidate(saved: Saved, signal: AbortSignal): Promise<void>;
  stageReferences(saved: Saved, signal: AbortSignal): Promise<void>;
  /** Atomic promotion. A throw leaves all staging private and permits rollback. */
  accept(saved: Saved, verification: IndependentVerification, receipt: RunReceipt): void;
  rollback(): void | Promise<void>;
}

export interface RunState {
  readonly reservation: RunReservation;
  readonly inputPin: string;
  readonly expiresAt: number;
  readonly originals: readonly { asset: AssetRef; original: StoredOriginal }[];
  readonly ended: AbortController;
  readonly completion: Promise<RunReceipt>;
  readonly resolve: (receipt: RunReceipt) => void;
  receipt?: RunReceipt;
  verification?: IndependentVerification;
  publishing: boolean;
  pendingIO: number;
}

export const admissionRejected = (code: AdmissionRejection['code']): AdmissionRejection => ({
  status: 'rejected-before-reservation',
  code,
});

const replayDenied = { status: 'rejected', code: 'access-denied' } as const;

function matchesVerification(
  report: IndependentVerification,
  run: RunReservation,
  output: OutputIdentity,
  requiredRows: readonly string[],
) {
  if (
    !report ||
    !identifier(report.receiptId) ||
    !canonicalEqual(run, report.run) ||
    !canonicalEqual(output, report.output) ||
    !requiredRows.length
  )
    return false;
  const rows = new Map(report.rows.map((row) => [row.id, row]));
  return (
    rows.size === report.rows.length &&
    requiredRows.every((id) => {
      const row = rows.get(id);
      return (
        row?.result === 'PASS' && [row.implementation, row.version, row.settings].every(identifier)
      );
    })
  );
}

export class ReferenceRuns {
  private readonly states = new Map<string, RunState>();
  private readonly finishListeners = new Set<(run: RunState) => void>();

  constructor(
    readonly catalog: AssetCatalog,
    private readonly authority: RunAuthority,
    private readonly now: () => number,
  ) {}

  async reserve(
    input: RunReservation,
    expiresAt: number,
    requested?: { asset: AssetRef; range: ByteRange },
  ) {
    const run = deepFreeze(structuredClone(input));
    const firstRead = structuredClone(requested);
    if (
      ![
        run.projectId,
        run.runId,
        run.actorId,
        run.purpose,
        run.destinationId,
        run.recipePin,
        run.closurePin,
        run.target.artifact,
        run.target.version,
        run.target.hash,
      ].every(identifier) ||
      !positiveInteger(expiresAt) ||
      run.assets.some((asset) => !validAsset(asset) || asset.projectId !== run.projectId)
    )
      return admissionRejected('invalid-reference');
    if (firstRead) {
      if (!run.assets.some((asset) => canonicalEqual(asset, firstRead.asset)))
        return admissionRejected('invalid-reference');
      if (!containsRange({ start: 0, endExclusive: firstRead.asset.byteLength }, firstRead.range))
        return admissionRejected('range-out-of-bounds');
    }

    const inputPin = await contentHash({ run, firstRead: firstRead ?? null });
    if (this.states.has(run.runId)) return admissionRejected('access-denied');
    let lifetime = expiresAt;
    for (const [asset, range] of [
      [undefined, undefined] as const,
      ...run.assets.map((asset) => [asset, undefined] as const),
      ...(firstRead ? [[firstRead.asset, firstRead.range] as const] : []),
    ]) {
      const access = this.authority.authorize(run, 'reserve', asset, range);
      if (
        typeof access === 'string' ||
        access.signal?.aborted ||
        !positiveInteger(access.expiresAt)
      )
        return admissionRejected('access-denied');
      lifetime = Math.min(lifetime, access.expiresAt);
    }
    if (this.now() >= lifetime) return admissionRejected('access-denied');
    if (!this.authority.isCurrent(run)) return admissionRejected('invalid-reference');
    const originals: RunState['originals'][number][] = [];
    for (const asset of run.assets) {
      const original = this.catalog.resolve(asset);
      if (typeof original === 'string') return admissionRejected('invalid-reference');
      originals.push({ asset, original });
    }

    // Reserve the whole closure and its holds in one synchronous transition.
    let resolve!: (receipt: RunReceipt) => void;
    const promise = new Promise<RunReceipt>((settle) => {
      resolve = settle;
    });
    const state: RunState = {
      reservation: run,
      inputPin,
      expiresAt: lifetime,
      originals,
      publishing: false,
      pendingIO: 0,
      ended: new AbortController(),
      completion: promise,
      resolve,
    };
    this.states.set(run.runId, state);
    return { status: 'reserved', inputPin } as const;
  }

  find(actorId: string, runId: string) {
    const state = this.states.get(runId);
    return state?.reservation.actorId === actorId && !state.receipt ? state : undefined;
  }

  isCurrent(run: RunState) {
    return this.authority.isCurrent(run.reservation);
  }

  access(
    run: RunState,
    operation: Operation,
    asset?: AssetRef,
    range?: ByteRange,
  ): HostAccess | AssetPortError {
    if (run.receipt) return 'access-denied';
    return this.authority.authorize(run.reservation, operation, asset, range);
  }

  holds(original: StoredOriginal) {
    for (const run of this.states.values()) {
      if (!run.receipt && run.originals.some((entry) => entry.original.key === original.key))
        return true;
    }
    return false;
  }

  onFinish(listener: (run: RunState) => void) {
    this.finishListeners.add(listener);
  }

  fail(run: RunState, code: RunFailure) {
    return this.finish(run, { status: 'unaccepted', runId: run.reservation.runId, code });
  }

  private finish(run: RunState, receipt: RunReceipt) {
    if (run.receipt) return run.receipt;
    run.receipt = Object.freeze(receipt);
    run.ended.abort();
    run.resolve(run.receipt);
    for (const listener of this.finishListeners) listener(run);
    return run.receipt;
  }

  async replay(
    actorId: string,
    { runId, inputPin }: ReceiptReplayRequest,
  ): Promise<ReceiptReplayResult> {
    const run = this.states.get(runId);
    if (!run) return replayDenied;
    const disclosure = this.authority.disclosure(actorId, run.reservation);
    if (!disclosure) return replayDenied;
    if (inputPin !== run.inputPin)
      return disclosure.compareInputs
        ? { status: 'rejected', code: 'run-input-mismatch' }
        : replayDenied;

    const receipt = await run.completion;
    const current = this.authority.disclosure(actorId, run.reservation);
    if (!current) return replayDenied;
    return current.level === 'full'
      ? receipt
      : { status: 'status-only', runId, runStatus: receipt.status };
  }

  private checkPublication(run: RunState, operation: 'publish' | 'accept', signal: AbortSignal) {
    if (run.receipt) return run.receipt;
    if (signal.aborted) return this.fail(run, 'cancelled');
    if (!this.isCurrent(run)) return this.fail(run, 'version-changed');
    for (const asset of [undefined, ...run.reservation.assets]) {
      const access = this.access(run, operation, asset);
      if (
        typeof access === 'string' ||
        access.signal?.aborted ||
        !positiveInteger(access.expiresAt) ||
        this.now() >= Math.min(access.expiresAt, run.expiresAt)
      )
        return this.fail(run, 'authorization-revoked');
      if (asset) {
        const current = this.catalog.resolve(asset);
        if (typeof current === 'string') return this.fail(run, current);
        if (
          !run.originals.some(
            (entry) => canonicalEqual(entry.asset, asset) && entry.original.key === current.key,
          )
        )
          return this.fail(run, 'original-mismatch');
      }
    }
  }

  async publish<Saved>(
    actorId: string,
    runId: string,
    publication: OutputPublication<Saved>,
    signal: AbortSignal,
  ) {
    const run = this.find(actorId, runId);
    if (!run) return replayDenied;
    if (run.publishing) return replayDenied;
    if (run.pendingIO) return this.fail(run, 'publication-failed');
    run.publishing = true;
    let failure: RunFailure = 'publication-failed';
    const operation = AbortSignal.any([signal, run.ended.signal]);
    try {
      const before = this.checkPublication(run, 'publish', signal);
      if (before) return before;
      const requiredRows = [...publication.requiredRows];
      const { saved, identity } = await publication.saveAndMeasure(operation);
      if (
        !sha256(identity.sha256) ||
        !Number.isSafeInteger(identity.byteLength) ||
        identity.byteLength < 0
      )
        return this.fail(run, 'publication-failed');
      const afterSave = this.checkPublication(run, 'publish', signal);
      if (afterSave) return afterSave;

      failure = 'verification-failed';
      const report = deepFreeze(
        structuredClone(await publication.verify(saved, run.reservation, operation)),
      );
      if (!matchesVerification(report, run.reservation, identity, requiredRows))
        return this.fail(run, 'verification-failed');
      failure = 'publication-failed';
      const afterVerification = this.checkPublication(run, 'publish', signal);
      if (afterVerification) return afterVerification;
      await publication.stageCandidate(saved, operation);
      const afterCandidate = this.checkPublication(run, 'accept', signal);
      if (afterCandidate) return afterCandidate;
      await publication.stageReferences(saved, operation);
      for (const { original } of run.originals) {
        const code = await this.catalog.originals.verify(original, operation);
        if (code) return this.fail(run, code);
      }
      const beforeCommit = this.checkPublication(run, 'accept', signal);
      if (beforeCommit) return beforeCommit;
      const receipt = Object.freeze({
        status: 'accepted' as const,
        runId,
        outputSha256: identity.sha256,
        outputByteLength: identity.byteLength,
      });
      publication.accept(saved, report, receipt);
      run.verification = report;
      return this.finish(run, receipt);
    } catch {
      return this.fail(run, signal.aborted ? 'cancelled' : failure);
    } finally {
      if (run.receipt?.status === 'unaccepted') await publication.rollback();
    }
  }
}
