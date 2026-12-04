/**
 * The Playground's local Host for cross-artifact citations (docs/cross-artifact-citation-design.md
 * 6.5・6.6・7, stage O2c): the citation store, the issuer and the resolver. It runs with no server.
 *
 * - The store keeps each handle's immutable envelope and exact projection bytes, whether the handle
 *   is still a candidate (issued, its destination not saved yet) or committed, and the saved
 *   destination versions that keep it. Native content holds only `{ citationId, handle }`.
 * - Issuing projects the authenticated source version through the checked source adapter, applies
 *   the source tuple's `maxProjectionBytes` and purposes, the destination's `accepts` and the
 *   Host's own restriction, and binds the result to one new handle. A resend of the same operation
 *   gets the same handle; a different request under the same operation is a conflict.
 * - Resolving checks the handle against the destination artifact itself (the version named, the
 *   citation ID and address found there), never against what the client claims, and returns the
 *   stored envelope and bytes only after their digest and format check again.
 * - After a restart, candidates no saved version holds are dropped once they are old enough and
 *   no edit holds them, and committed handles stay; a handle with no record
 *   (for example after copying only a native file) resolves as `unavailable`. Portable packages are
 *   not supported yet and are refused.
 */
import { canonicalEqual, canonicalJson, type StorageAdapter } from '@editor-platform/artifact-core';
import {
  citationEnvelopeProblems,
  issueRequestProblems,
  issuedPurposes,
  matchCitation,
  resolveRequestProblems,
  sameRepresentation,
  type AcceptedCitation,
  type CitationEnvelope,
  type CitationIssuer,
  type CitationPurpose,
  type CitationResolver,
  type CitationSource,
  type DestinationVersion,
  type IssueRequest,
  type IssueResult,
  type ProjectorIdentity,
  type ProvidedCitation,
  type QuantityValue,
  type RepresentationId,
  type RepresentationRegistry,
  type ResolveRequest,
  type ResolveResult,
  type CitationUsage,
} from '@editor-platform/artifact-references/citations';
import type {
  CitationSourceAdapter,
  HeldCitation,
  ReferenceSnapshot,
} from '@editor-platform/extension-contract';

/** One registered source Editor. `adapter` is already wrapped by `checkedCitationSource`. */
export interface LocalCitationSource {
  domain: string;
  adapter: CitationSourceAdapter;
  provides: readonly ProvidedCitation[];
  projector: Pick<ProjectorIdentity, 'package' | 'runtime' | 'adapter'>;
  /** The Host's fixed recipe for a tuple. Nothing else changes how this Host projects. */
  recipe(tuple: ProvidedCitation): ProjectorIdentity['recipe'];
}
/** One destination artifact, read from the artifact itself. */
export interface LocalCitationDestination {
  accepts: readonly AcceptedCitation[];
  /** The current editing generation; undefined when the artifact is gone or not readable. */
  generation(): number | undefined;
  /** Citations that version of the artifact holds; undefined when that version is not readable. */
  held(version: DestinationVersion): readonly HeldCitation[] | undefined;
  /** IDs of the artifact's saved versions, read from its persisted record. */
  savedVersions(): readonly string[];
}
export interface LocalCitationWorld {
  /**
   * The saved source version, authenticated and readable now; undefined when it is missing or
   * not readable (one answer for both, so nothing reveals which).
   */
  snapshot(source: CitationSource): Promise<ReferenceSnapshot | undefined>;
  source(domain: string): LocalCitationSource | undefined;
  destination(artifactId: string): LocalCitationDestination | undefined;
  registry: RepresentationRegistry;
  /** The Host's own purpose restriction (narrows only). */
  hostPurposes?: readonly CitationPurpose[];
  /** The Host's own bound per projection (lowers only). */
  maxBytes?: number;
}

export interface StoredCitation {
  /** The handle. */
  id: string;
  envelope: CitationEnvelope;
  bytes: Uint8Array;
  state: 'candidate' | 'committed';
  operationId: string;
  /** Saved destination versions that keep this handle. */
  versions: string[];
  /** When the handle was issued (ms since the epoch); `recover` leaves young candidates alone. */
  issuedAt?: number;
}
export interface StoredCitationOperation {
  /** The operation ID. */
  id: string;
  request: string;
  handle: string;
}
export interface LocalCitationStores {
  citations: StorageAdapter<StoredCitation>;
  /**
   * `putIfAbsent` must be atomic for every Host instance on the store (IndexedDB runs it in one
   * transaction), so two tabs can never record one operation ID with two handles.
   */
  operations: StorageAdapter<StoredCitationOperation> &
    Required<Pick<StorageAdapter<StoredCitationOperation>, 'putIfAbsent'>>;
}

/** A candidate younger than this may belong to an unsaved edit in another tab (24 h). */
export const CANDIDATE_GRACE_MS = 24 * 60 * 60 * 1000;

const unavailable = { ok: false, reason: 'unavailable' } as const;
const capability = { ok: false, reason: 'capability' } as const;

async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}
const copy = (bytes: Uint8Array) => new Uint8Array(bytes);
const sameSource = (a: CitationSource, b: ReferenceSnapshot) =>
  a.domain === b.domain &&
  a.artifactId === b.artifactId &&
  a.versionId === b.versionId &&
  a.revision === b.revision &&
  a.contentHash === b.contentHash;

/** The bytes decode as the representation; undefined when they do not or are over the limit. */
function decoded(
  registry: RepresentationRegistry,
  representation: RepresentationId,
  bytes: Uint8Array,
  limit: number,
): { value: unknown } | undefined {
  const format = registry.get(representation);
  if (!format || bytes.length > Math.min(limit, format.maxBytes)) return undefined;
  try {
    return { value: format.decode(copy(bytes)) };
  } catch {
    return undefined;
  }
}

export class PortableCitationsUnsupported extends Error {
  constructor() {
    super('Moving citations to another Host is not supported yet.');
  }
}

/** Exclusive across tabs of this origin when the Web Locks API exists. */
const webLock = <R>(f: () => Promise<R>): Promise<R> => {
  const locks = (globalThis.navigator as { locks?: LockManager } | undefined)?.locks;
  return locks ? (locks.request('oep-citation-store', f) as Promise<R>) : f();
};

export class LocalCitationHost implements CitationIssuer, CitationResolver {
  private readonly listeners = new Set<(change: { handles: readonly string[] | 'all' }) => void>();
  /** Store writes of this instance run one at a time. */
  private queue: Promise<unknown> = Promise.resolve();
  /** Bumped by every change notice; a resolve that started before one never succeeds. */
  private epoch = 0;

  constructor(
    private readonly world: LocalCitationWorld,
    private readonly stores: LocalCitationStores,
    private readonly newHandle: () => string = () => `cite_${crypto.randomUUID()}`,
    /**
     * Runs a store read-merge-write exclusively for every Host instance on the same store (other
     * tabs too). The default is the Web Locks API; without it, writes of this instance still run
     * one at a time.
     */
    private readonly exclusive: <R>(f: () => Promise<R>) => Promise<R> = webLock,
  ) {}

  private serial<R>(f: () => Promise<R>): Promise<R> {
    const run = this.queue.then(
      () => this.exclusive(f),
      () => this.exclusive(f),
    );
    this.queue = run.catch(() => undefined);
    return run;
  }

  // ---- issue ------------------------------------------------------------------------------------

  async issue(request: IssueRequest, signal: AbortSignal): Promise<IssueResult> {
    if (issueRequestProblems(request).length) return unavailable;
    const fixed = JSON.parse(canonicalJson(request)) as IssueRequest;
    const key = canonicalJson(fixed);
    const earlier = await this.stores.operations.get(fixed.operationId);
    if (earlier) return this.repeat(earlier, key);
    const destination = this.world.destination(fixed.destination.artifactId);
    if (!destination) return unavailable;
    const current = () => destination.generation() === fixed.destination.base.generation;
    if (!current()) return { ok: false, reason: 'conflict' };
    const source = this.world.source(fixed.source.domain);
    if (!source) return capability;
    // Only tuples that can match at all; a quantity's dimension is known once it is projected.
    const tuples = source.provides.filter(
      (p) =>
        p.usage === fixed.usage &&
        sameRepresentation(p.representation, fixed.representation) &&
        p.target.kind === fixed.target.kind &&
        p.target.version === fixed.target.version,
    );
    if (!tuples.length) return capability;
    const snapshot = await this.world.snapshot(fixed.source);
    if (signal.aborted || !snapshot || !sameSource(fixed.source, snapshot)) return unavailable;
    const target = {
      kind: fixed.target.kind,
      version: fixed.target.version,
      selector: fixed.target.selector,
    };
    let problems: readonly string[];
    try {
      problems = source.adapter.checkSelector(snapshot, target);
    } catch {
      return unavailable;
    }
    if (problems.length) return unavailable;
    // One projection per tuple's recipe; the first tuple that also matches the destination wins.
    for (const tuple of tuples) {
      const recipe = source.recipe(tuple);
      let projected: { bytes: Uint8Array; requires: readonly { name: string; digest: string }[] };
      try {
        projected = await source.adapter.project(
          snapshot,
          { target, usage: fixed.usage, representation: fixed.representation, recipe },
          signal,
        );
      } catch {
        return unavailable;
      }
      if (signal.aborted) return unavailable;
      const bytes = copy(projected.bytes);
      const limit = Math.min(tuple.maxProjectionBytes, this.world.maxBytes ?? Infinity);
      const value = decoded(this.world.registry, fixed.representation, bytes, limit);
      if (!value) continue;
      const unit = (value.value as Partial<QuantityValue> | null)?.unit;
      const purposes = this.purposes(tuple, destination.accepts, fixed, unit);
      if (!purposes.length) continue;
      const envelope: CitationEnvelope = {
        schemaVersion: 1,
        citationId: fixed.destination.citationId,
        handle: this.newHandle(),
        destination: {
          artifactId: fixed.destination.artifactId,
          address: fixed.destination.address,
        },
        source: fixed.source,
        target,
        usage: fixed.usage,
        purposes,
        representation: fixed.representation,
        projector: {
          ...JSON.parse(canonicalJson(source.projector)),
          recipe: JSON.parse(canonicalJson(recipe)),
          requires: projected.requires.map((r) => ({ name: r.name, digest: r.digest })),
        },
        projection: {
          digest: await sha256(bytes),
          bytes: bytes.length,
          reproducible: tuple.reproducible,
        },
        dependencies: [],
      };
      if (citationEnvelopeProblems(envelope).length) return unavailable;
      return this.serial(async () => {
        const raced = await this.stores.operations.get(fixed.operationId);
        if (raced) return this.repeat(raced, key);
        // The destination must still be at the version the edit was made on (16.2-2).
        if (signal.aborted) return unavailable;
        if (!current()) return { ok: false, reason: 'conflict' } as const;
        await this.stores.citations.put({
          id: envelope.handle,
          envelope,
          bytes,
          state: 'candidate',
          operationId: fixed.operationId,
          versions: [],
          issuedAt: Date.now(),
        });
        // The operation is reserved atomically across Host instances (other tabs): only the first
        // handle is ever recorded for it, and a later one is taken back.
        const reserved = await this.stores.operations.putIfAbsent({
          id: fixed.operationId,
          request: key,
          handle: envelope.handle,
        });
        if (reserved.handle !== envelope.handle) {
          await this.stores.citations.remove(envelope.handle);
          return this.repeat(reserved, key);
        }
        return { ok: true, handle: envelope.handle, envelope: structuredClone(envelope) } as const;
      });
    }
    return capability;
  }

  /** The usage's purposes ∩ this source tuple ∩ an accepted tuple ∩ the Host's restriction. */
  private purposes(
    tuple: ProvidedCitation,
    accepts: readonly AcceptedCitation[],
    request: IssueRequest,
    unit: string | undefined,
  ): CitationPurpose[] {
    for (const accepted of accepts) {
      const match = matchCitation(
        [tuple],
        [accepted],
        {
          target: { kind: request.target.kind, version: request.target.version },
          usage: request.usage as CitationUsage,
          representation: request.representation,
          address: {
            kind: request.destination.address.kind,
            version: request.destination.address.version,
          },
          ...(unit === undefined ? {} : { unit }),
        },
        this.world.registry,
      );
      if (!match.ok) continue;
      const purposes = issuedPurposes(tuple, accepted, this.world.hostPurposes);
      if (purposes.length) return purposes;
    }
    return [];
  }

  private async repeat(op: StoredCitationOperation, key: string): Promise<IssueResult> {
    if (op.request !== key) return { ok: false, reason: 'conflict' };
    const record = await this.stores.citations.get(op.handle);
    if (!record) return unavailable;
    return { ok: true, handle: record.id, envelope: structuredClone(record.envelope) };
  }

  /**
   * The destination version that holds the operation's handle was saved. The saved version must
   * hold it at the issued citation ID and address, or nothing changes and this throws.
   */
  commit(operationId: string, savedVersionId: string): Promise<void> {
    return this.serial(async () => {
      const op = await this.stores.operations.get(operationId);
      const record = op && (await this.stores.citations.get(op.handle));
      if (!record) throw new Error('Unknown citation operation');
      if (!this.holds(record.envelope, { kind: 'saved', versionId: savedVersionId }))
        throw new Error('The saved version does not hold this citation');
      if (record.state === 'committed' && record.versions.includes(savedVersionId)) return;
      await this.stores.citations.put({
        ...record,
        state: 'committed',
        versions: [...new Set([...record.versions, savedVersionId])],
      });
    });
  }

  /** Every handle the saved version holds is kept by it (candidates among them are committed). */
  retain(artifactId: string, savedVersionId: string): Promise<void> {
    return this.serial(async () => {
      const held = this.world
        .destination(artifactId)
        ?.held({ kind: 'saved', versionId: savedVersionId });
      if (!held) throw new Error('The saved version is not readable');
      for (const h of held) {
        const record = await this.stores.citations.get(h.handle);
        if (!record || !this.holds(record.envelope, { kind: 'saved', versionId: savedVersionId }))
          continue;
        if (record.state === 'committed' && record.versions.includes(savedVersionId)) continue;
        await this.stores.citations.put({
          ...record,
          state: 'committed',
          versions: [...new Set([...record.versions, savedVersionId])],
        });
      }
    });
  }

  /** The edit or save failed: a candidate is dropped. A committed handle is never dropped here. */
  discard(operationId: string): Promise<void> {
    return this.serial(async () => {
      const op = await this.stores.operations.get(operationId);
      if (!op) return;
      const record = await this.stores.citations.get(op.handle);
      if (record?.state === 'committed') return;
      await this.stores.operations.remove(operationId);
      if (record) await this.stores.citations.remove(record.id);
    });
  }

  /** The stored envelope of a handle (for the destination's preflight); undefined when unknown. */
  async envelope(handle: string): Promise<CitationEnvelope | undefined> {
    const record = await this.stores.citations.get(handle);
    return record && structuredClone(record.envelope);
  }

  // ---- resolve ----------------------------------------------------------------------------------

  /** True when that version of the destination holds the envelope's handle where it was issued. */
  private holds(envelope: CitationEnvelope, version: DestinationVersion): boolean {
    return this.holding(envelope, version) === 'yes';
  }
  /** Whether that version holds the handle; `unknown` when the version cannot be read now. */
  private holding(
    envelope: CitationEnvelope,
    version: DestinationVersion,
  ): 'yes' | 'no' | 'unknown' {
    let held: readonly HeldCitation[] | undefined;
    try {
      held = this.world.destination(envelope.destination.artifactId)?.held(version);
    } catch {
      return 'unknown';
    }
    if (!held) return 'unknown';
    return held.some(
      (h) =>
        h.citationId === envelope.citationId &&
        h.handle === envelope.handle &&
        canonicalEqual(h.place.address, envelope.destination.address),
    )
      ? 'yes'
      : 'no';
  }

  async resolve(request: ResolveRequest, signal: AbortSignal): Promise<ResolveResult> {
    if (resolveRequestProblems(request).length) return unavailable;
    const fixed = JSON.parse(canonicalJson(request)) as ResolveRequest;
    const epoch = this.epoch;
    const record = await this.stores.citations.get(fixed.handle);
    if (signal.aborted || !record) return unavailable;
    const { envelope } = record;
    const { version } = fixed.destination;
    const destination = this.world.destination(fixed.destination.artifactId);
    if (
      !destination ||
      envelope.handle !== fixed.handle ||
      envelope.citationId !== fixed.destination.citationId ||
      envelope.destination.artifactId !== fixed.destination.artifactId ||
      !canonicalEqual(envelope.destination.address, fixed.destination.address)
    )
      return unavailable;
    if (version.kind === 'saved') {
      // A saved version keeps only committed handles it was recorded with.
      if (record.state !== 'committed' || !record.versions.includes(version.versionId))
        return unavailable;
    } else if (destination.generation() !== version.generation)
      return { ok: false, reason: 'stale' };
    if (!this.holds(envelope, version)) return unavailable;
    // The purposes bound at issue, narrowed by the Host's restriction as it is now.
    if (
      !envelope.purposes.includes(fixed.purpose) ||
      (this.world.hostPurposes && !this.world.hostPurposes.includes(fixed.purpose))
    )
      return { ok: false, reason: 'unsupported-purpose' };
    // The source must still be readable now (access is checked on every resolve).
    const readable = await this.world.snapshot(envelope.source);
    if (signal.aborted || !readable || !sameSource(envelope.source, readable)) return unavailable;
    const bytes = copy(record.bytes);
    if (
      bytes.length !== envelope.projection.bytes ||
      (await sha256(bytes)) !== envelope.projection.digest ||
      !decoded(this.world.registry, envelope.representation, bytes, this.world.maxBytes ?? Infinity)
    )
      return unavailable;
    if (signal.aborted) return unavailable;
    // Access, retention or the edit changed while this ran: the answer belongs to the old context.
    if (this.epoch !== epoch) return { ok: false, reason: 'stale' };
    const now = this.world.destination(fixed.destination.artifactId);
    if (!now) return unavailable;
    if (version.kind === 'editing' && now.generation() !== version.generation)
      return { ok: false, reason: 'stale' };
    if (!this.holds(envelope, version)) return unavailable;
    return { ok: true, envelope: structuredClone(envelope), bytes };
  }

  subscribe(notify: (change: { handles: readonly string[] | 'all' }) => void): () => void {
    this.listeners.add(notify);
    return () => void this.listeners.delete(notify);
  }

  /** Access, retention or connection changed: holders drop values until they resolve again. */
  changed(handles: readonly string[] | 'all'): void {
    this.epoch++;
    const change = { handles: handles === 'all' ? ('all' as const) : Object.freeze([...handles]) };
    for (const notify of [...this.listeners]) notify(change);
  }

  // ---- retention --------------------------------------------------------------------------------

  /**
   * After a restart or a failed save, each handle is reconciled with the destination's persisted
   * saved versions.
   *
   * - A candidate a saved version holds is committed with those versions (the save landed, the
   *   commit did not). One none holds is dropped, unless it may still be in use: issued less than
   *   `candidateGraceMs` ago (another tab may be editing with it, unsaved), held by this tab's
   *   editing version, or a saved version that might hold it cannot be read now.
   * - A committed handle gains every saved version that holds it and is not recorded yet (a later
   *   save landed and its `retain` did not). Committed handles are never dropped here.
   */
  recover(options: { now?: number; candidateGraceMs?: number } = {}): Promise<number> {
    const now = options.now ?? Date.now();
    const grace = options.candidateGraceMs ?? CANDIDATE_GRACE_MS;
    return this.serial(async () => {
      const dropped: string[] = [];
      for (const record of await this.stores.citations.list()) {
        const destination = this.world.destination(record.envelope.destination.artifactId);
        let versions: readonly string[];
        let generation: number | undefined;
        try {
          if (!destination) continue;
          versions = destination.savedVersions();
          generation = destination.generation();
        } catch {
          continue;
        }
        const answers = versions.map((versionId) => ({
          versionId,
          answer: this.holding(record.envelope, { kind: 'saved', versionId }),
        }));
        const holding = answers.filter((a) => a.answer === 'yes').map((a) => a.versionId);
        if (record.state === 'committed') {
          const merged = [...new Set([...record.versions, ...holding])];
          if (merged.length !== record.versions.length)
            await this.stores.citations.put({ ...record, versions: merged });
          continue;
        }
        if (holding.length) {
          await this.stores.citations.put({ ...record, state: 'committed', versions: holding });
          continue;
        }
        // Possibly still in use by an unsaved edit, here or in another tab: keep it for now.
        if (now - (record.issuedAt ?? 0) < grace) continue;
        if (
          generation !== undefined &&
          this.holding(record.envelope, { kind: 'editing', generation }) !== 'no'
        )
          continue;
        // A saved version that cannot be read now might hold it: keep it for a later run.
        if (answers.some((a) => a.answer === 'unknown')) continue;
        await this.drop(record);
        dropped.push(record.id);
      }
      // An operation whose handle has no record (a deletion cut short by an older version of
      // this Host) would refuse its retries for ever: it is removed so the operation can issue.
      for (const op of await this.stores.operations.list())
        if (!(await this.stores.citations.get(op.handle)))
          await this.stores.operations.remove(op.id);
      if (dropped.length) this.changed(dropped);
      return dropped.length;
    });
  }

  /**
   * Drops committed handles that nothing needs any more: `needed` says whether a saved version,
   * the draft, the Undo/Redo history or a backup still holds the handle. Candidates are left to
   * `discard` and `recover`.
   */
  collect(needed: (record: Readonly<StoredCitation>) => boolean): Promise<number> {
    return this.serial(async () => {
      const dropped: string[] = [];
      for (const record of await this.stores.citations.list())
        if (record.state === 'committed' && !needed(record)) {
          await this.drop(record);
          dropped.push(record.id);
        }
      if (dropped.length) this.changed(dropped);
      return dropped.length;
    });
  }

  /**
   * Removes a record, and its operation's mapping only when that mapping names this handle: an
   * orphan left by an interrupted issue shares its operation ID with the handle a retry recorded.
   */
  private async drop(record: StoredCitation) {
    // The mapping goes first: a crash between the two leaves a record without its operation,
    // which the next recover or collect drops, never an operation naming a missing handle.
    const op = await this.stores.operations.get(record.operationId);
    if (op?.handle === record.id) await this.stores.operations.remove(record.operationId);
    await this.stores.citations.remove(record.id);
  }

  /** Moving citations between Hosts needs a portable package (design 7); not in O2. */
  async importPortable(): Promise<never> {
    throw new PortableCitationsUnsupported();
  }
}
