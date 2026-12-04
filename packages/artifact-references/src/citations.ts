/**
 * Common core of cross-artifact citations (docs/cross-artifact-citation-design.md, stage O1):
 * the envelope, the projector identity, capability tuples, the resolve and issue contracts, the
 * usage × purpose table, matching, and the boundary that turns resolved bytes into a value.
 *
 * Division of work: the Host authorizes (who may see which saved version, which handles it
 * issued). This module checks consistency: that what came back is the citation that was asked
 * for, in the representation the destination accepts, with bytes whose length and digest match
 * the envelope and that the format's validator accepts. Values are decoded only from those bytes.
 */
import { canonicalEqual, canonicalJson } from '@editor-platform/artifact-core';
import {
  CalculationError,
  convert,
  decimal,
  formatDecimal,
  unitInfo,
} from '@editor-platform/calculation-core';
import type { Rounding } from '@editor-platform/calculation-core';
import {
  QUANTITY_REPRESENTATION,
  representationIdProblems,
  sameRepresentation,
  type QuantityValue,
  type RepresentationId,
  type RepresentationRegistry,
} from './representations';

export * from './representations';

export type CitationUsage = 'display' | 'value' | 'link' | 'derive';
export type CitationPurpose = 'display' | 'compute' | 'export' | 'edit';
export const CITATION_USAGES = Object.freeze(['display', 'value', 'link', 'derive'] as const);
export const CITATION_PURPOSES = Object.freeze(['display', 'compute', 'export', 'edit'] as const);
/** A value whose shape is named and versioned by its owner (for example an Editor's address). */
export interface TypedValue {
  kind: string;
  version: number;
  value: unknown;
}
export interface CitationSource {
  domain: string;
  artifactId: string;
  versionId: string;
  revision: number;
  contentHash: string;
}
export interface CitationTarget {
  kind: string;
  version: number;
  /** Checked by the source Editor (`checkSelector`), not here. */
  selector: unknown;
}
/** Everything that can change a projection's result (design 5). Same identity, same run. */
export interface ProjectorIdentity {
  package: { id: string; version: string; integrity: string };
  runtime: { kind: string; version: string };
  adapter: { name: string; version: number };
  recipe: { schema: string; version: number; value: unknown };
  requires: { name: string; digest: string }[];
}
export interface CitationEnvelope {
  schemaVersion: 1;
  citationId: string;
  /** Opaque and immutable: one handle never names a second envelope. */
  handle: string;
  destination: { artifactId: string; address: TypedValue };
  source: CitationSource;
  target: CitationTarget;
  usage: CitationUsage;
  /**
   * Purposes this citation may be used for, fixed by the Host at issue: the usage's default
   * purposes ∩ the source's `provides` tuple ∩ the destination's `accepts` tuple ∩ the Host's own
   * restriction (`issuedPurposes`). Bound to the immutable handle, so a later check can only
   * narrow it further.
   */
  purposes: CitationPurpose[];
  representation: RepresentationId;
  projector: ProjectorIdentity;
  projection: { digest: string; bytes: number; reproducible: boolean };
  dependencies: { source: CitationSource; target: CitationTarget; digest: string }[];
}
/** One tuple of `references@1-draft` `provides`: target × usage × representation. */
export interface ProvidedCitation {
  target: { kind: string; version: number };
  usage: CitationUsage;
  representation: RepresentationId;
  maxProjectionBytes: number;
  reproducible: boolean;
  /** Narrows the default purposes of the usage. It can never widen them (14.3). */
  purposes?: readonly CitationPurpose[];
}
export type CitationPlacement = 'object' | 'inline' | 'input';
/** One tuple of `citations@0-draft` `accepts`. */
export interface AcceptedCitation {
  usage: CitationUsage;
  representation: RepresentationId;
  destination: {
    /** Kind and version of the destination address (`TypedValue.kind`/`version`). */
    address: { kind: string; version: number };
    placement: CitationPlacement;
    /**
     * Only for quantities: accepted dimensions, each written as a `calculation-core` unit of that
     * dimension (`m` for length, `m2` for area, `currency:JPY:0` for yen).
     */
    dimensions?: readonly string[];
  };
  purposes?: readonly CitationPurpose[];
}
export type DestinationVersion =
  | { kind: 'saved'; versionId: string }
  | { kind: 'editing'; generation: number };
export interface ResolveRequest {
  handle: string;
  destination: {
    artifactId: string;
    citationId: string;
    address: TypedValue;
    version: DestinationVersion;
  };
  purpose: CitationPurpose;
}
/** The Host returns the stored envelope and the exact stored bytes, never a separate value. */
export type ResolveResult =
  | { ok: true; envelope: CitationEnvelope; bytes: Uint8Array }
  | { ok: false; reason: 'unavailable' | 'unsupported-purpose' | 'stale' };
export interface CitationResolver {
  resolve(request: ResolveRequest, signal: AbortSignal): Promise<ResolveResult>;
  /** Changes of access, retention or connection. Held values must be dropped until resolved again. */
  subscribe(notify: (change: { handles: readonly string[] | 'all' }) => void): () => void;
}
export interface IssueRequest {
  /** Idempotency key: a resend with the same id gets the same result. */
  operationId: string;
  destination: {
    artifactId: string;
    citationId: string;
    address: TypedValue;
    base: { generation: number };
  };
  source: CitationSource;
  target: CitationTarget;
  usage: CitationUsage;
  representation: RepresentationId;
}
export type IssueResult =
  | { ok: true; handle: string; envelope: CitationEnvelope }
  | { ok: false; reason: 'unavailable' | 'capability' | 'conflict' };
/**
 * A handle from `issue` is a candidate. It becomes final when the destination version that holds
 * it is saved (`commit`), and is dropped when the edit or save fails (`discard`).
 */
export interface CitationIssuer {
  issue(request: IssueRequest, signal: AbortSignal): Promise<IssueResult>;
  commit(operationId: string, savedVersionId: string): Promise<void>;
  discard(operationId: string): Promise<void>;
}

export const citationLimits = Object.freeze({
  envelopeBytes: 65_536,
  jsonDepth: 24,
  dependencies: 64,
  requires: 64,
  tuples: 64,
  dimensions: 16,
});

// ---- validators -------------------------------------------------------------------------------

const reservedKeys = new Set(['__proto__', 'prototype', 'constructor']);
const isId = (v: unknown): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= 512 && !reservedKeys.has(v);
const isDigest = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const isVersion = (v: unknown): v is number =>
  Number.isSafeInteger(v) && (v as number) >= 1 && (v as number) <= 1_000_000;
const isText = (v: unknown, max = 128): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= max;

/** Plain JSON data only: no accessors, symbols, prototypes, holes, cycles or non-finite numbers. */
function jsonProblems(value: unknown, path: string): string[] {
  const problems: string[] = [];
  const seen = new Set<object>();
  function walk(v: unknown, at: string, depth: number) {
    if (problems.length) return;
    if (depth > citationLimits.jsonDepth) return void problems.push(`${at}: too deep`);
    if (v === null || typeof v === 'boolean' || typeof v === 'string') return;
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) problems.push(`${at}: not a finite number`);
      return;
    }
    if (!v || typeof v !== 'object' || seen.has(v)) return void problems.push(`${at}: not JSON`);
    const proto = Object.getPrototypeOf(v);
    if (proto !== (Array.isArray(v) ? Array.prototype : Object.prototype) && proto !== null)
      return void problems.push(`${at}: not plain data`);
    if (Object.getOwnPropertySymbols(v).length) return void problems.push(`${at}: not JSON`);
    const descriptors = Object.getOwnPropertyDescriptors(v);
    if (Array.isArray(v))
      for (let i = 0; i < v.length; i++)
        if (!Object.hasOwn(v, i)) return void problems.push(`${at}: sparse array`);
    seen.add(v);
    for (const [key, d] of Object.entries(descriptors)) {
      if (Array.isArray(v) && key === 'length') continue;
      if (!d.enumerable || !('value' in d) || d.value === undefined)
        return void problems.push(`${at}.${key}: not JSON`);
      if (!Array.isArray(v) && reservedKeys.has(key))
        return void problems.push(`${at}: reserved key ${key}`);
      walk(d.value, Array.isArray(v) ? `${at}[${key}]` : `${at}.${key}`, depth + 1);
    }
    seen.delete(v);
  }
  walk(value, path, 0);
  return problems;
}
function closed(
  value: unknown,
  path: string,
  keys: readonly string[],
  optional: readonly string[] = [],
): Record<string, unknown> | string[] {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return [`${path}: expected an object`];
  const r = value as Record<string, unknown>;
  const problems: string[] = [];
  for (const key of Object.keys(r))
    if (!keys.includes(key) && !optional.includes(key))
      problems.push(`${path}: unknown property ${key}`);
  for (const key of keys) if (!Object.hasOwn(r, key)) problems.push(`${path}: missing ${key}`);
  return problems.length ? problems : r;
}
function typedValueProblems(value: unknown, path: string): string[] {
  const r = closed(value, path, ['kind', 'version', 'value']);
  if (Array.isArray(r)) return r;
  const problems: string[] = [];
  if (!isId(r.kind)) problems.push(`${path}.kind: invalid`);
  if (!isVersion(r.version)) problems.push(`${path}.version: invalid`);
  return [...problems, ...jsonProblems(r.value, `${path}.value`)];
}
function sourceProblems(value: unknown, path: string): string[] {
  const r = closed(value, path, ['domain', 'artifactId', 'versionId', 'revision', 'contentHash']);
  if (Array.isArray(r)) return r;
  const problems: string[] = [];
  for (const key of ['domain', 'artifactId', 'versionId'])
    if (!isId(r[key])) problems.push(`${path}.${key}: invalid`);
  if (!Number.isSafeInteger(r.revision) || (r.revision as number) < 1)
    problems.push(`${path}.revision: invalid`);
  if (!isDigest(r.contentHash)) problems.push(`${path}.contentHash: invalid`);
  return problems;
}
function targetProblems(value: unknown, path: string): string[] {
  const r = closed(value, path, ['kind', 'version', 'selector']);
  if (Array.isArray(r)) return r;
  const problems: string[] = [];
  if (!isId(r.kind)) problems.push(`${path}.kind: invalid`);
  if (!isVersion(r.version)) problems.push(`${path}.version: invalid`);
  return [...problems, ...jsonProblems(r.selector, `${path}.selector`)];
}
function usageProblems(value: unknown, path: string): string[] {
  return (CITATION_USAGES as readonly unknown[]).includes(value) ? [] : [`${path}: invalid`];
}
export function projectorIdentityProblems(value: unknown, path = 'projector'): string[] {
  const r = closed(value, path, ['package', 'runtime', 'adapter', 'recipe', 'requires']);
  if (Array.isArray(r)) return r;
  const problems: string[] = [];
  const pkg = closed(r.package, `${path}.package`, ['id', 'version', 'integrity']);
  if (Array.isArray(pkg)) problems.push(...pkg);
  else {
    if (!isId(pkg.id)) problems.push(`${path}.package.id: invalid`);
    if (!isText(pkg.version)) problems.push(`${path}.package.version: invalid`);
    if (typeof pkg.integrity !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(pkg.integrity))
      problems.push(`${path}.package.integrity: invalid`);
  }
  const runtime = closed(r.runtime, `${path}.runtime`, ['kind', 'version']);
  if (Array.isArray(runtime)) problems.push(...runtime);
  else if (!isId(runtime.kind) || !isText(runtime.version))
    problems.push(`${path}.runtime: invalid`);
  const adapter = closed(r.adapter, `${path}.adapter`, ['name', 'version']);
  if (Array.isArray(adapter)) problems.push(...adapter);
  else if (!isId(adapter.name) || !isVersion(adapter.version))
    problems.push(`${path}.adapter: invalid`);
  const recipe = closed(r.recipe, `${path}.recipe`, ['schema', 'version', 'value']);
  if (Array.isArray(recipe)) problems.push(...recipe);
  else {
    if (!isId(recipe.schema) || !isVersion(recipe.version))
      problems.push(`${path}.recipe: invalid`);
    problems.push(...jsonProblems(recipe.value, `${path}.recipe.value`));
  }
  if (!Array.isArray(r.requires) || r.requires.length > citationLimits.requires)
    problems.push(`${path}.requires: invalid`);
  else {
    const names = new Set<string>();
    r.requires.forEach((d, i) => {
      const dep = closed(d, `${path}.requires[${i}]`, ['name', 'digest']);
      if (Array.isArray(dep)) return void problems.push(...dep);
      if (!isId(dep.name) || names.has(dep.name as string) || !isDigest(dep.digest))
        problems.push(`${path}.requires[${i}]: invalid or duplicate`);
      names.add(dep.name as string);
    });
  }
  return problems;
}
export function citationEnvelopeProblems(value: unknown): string[] {
  const jsonIssues = jsonProblems(value, 'envelope');
  if (jsonIssues.length) return jsonIssues;
  if (new TextEncoder().encode(canonicalJson(value)).length > citationLimits.envelopeBytes)
    return ['envelope: too large'];
  const r = closed(value, 'envelope', [
    'schemaVersion',
    'citationId',
    'handle',
    'destination',
    'source',
    'target',
    'usage',
    'purposes',
    'representation',
    'projector',
    'projection',
    'dependencies',
  ]);
  if (Array.isArray(r)) return r;
  const problems: string[] = [];
  if (r.schemaVersion !== 1) problems.push('envelope.schemaVersion: unsupported');
  if (!isId(r.citationId)) problems.push('envelope.citationId: invalid');
  if (!isId(r.handle)) problems.push('envelope.handle: invalid');
  const destination = closed(r.destination, 'envelope.destination', ['artifactId', 'address']);
  if (Array.isArray(destination)) problems.push(...destination);
  else {
    if (!isId(destination.artifactId)) problems.push('envelope.destination.artifactId: invalid');
    problems.push(...typedValueProblems(destination.address, 'envelope.destination.address'));
  }
  problems.push(...sourceProblems(r.source, 'envelope.source'));
  problems.push(...targetProblems(r.target, 'envelope.target'));
  problems.push(...usageProblems(r.usage, 'envelope.usage'));
  problems.push(...purposesProblems(r.usage, r.purposes, 'envelope.purposes'));
  problems.push(...representationIdProblems(r.representation, 'envelope.representation'));
  problems.push(...projectorIdentityProblems(r.projector, 'envelope.projector'));
  const projection = closed(r.projection, 'envelope.projection', [
    'digest',
    'bytes',
    'reproducible',
  ]);
  if (Array.isArray(projection)) problems.push(...projection);
  else {
    if (!isDigest(projection.digest)) problems.push('envelope.projection.digest: invalid');
    if (!Number.isSafeInteger(projection.bytes) || (projection.bytes as number) < 0)
      problems.push('envelope.projection.bytes: invalid');
    if (typeof projection.reproducible !== 'boolean')
      problems.push('envelope.projection.reproducible: invalid');
  }
  if (!Array.isArray(r.dependencies) || r.dependencies.length > citationLimits.dependencies)
    problems.push('envelope.dependencies: invalid');
  else
    r.dependencies.forEach((d, i) => {
      const at = `envelope.dependencies[${i}]`;
      const dep = closed(d, at, ['source', 'target', 'digest']);
      if (Array.isArray(dep)) return void problems.push(...dep);
      problems.push(...sourceProblems(dep.source, `${at}.source`));
      problems.push(...targetProblems(dep.target, `${at}.target`));
      if (!isDigest(dep.digest)) problems.push(`${at}.digest: invalid`);
    });
  return problems;
}
/** A detached, deeply frozen copy of a valid envelope. Throws with the first problem. */
export function parseCitationEnvelope(value: unknown): CitationEnvelope {
  const problems = citationEnvelopeProblems(value);
  if (problems.length) throw new Error(`Invalid citation envelope: ${problems[0]}`);
  return freezeDeep(JSON.parse(canonicalJson(value)) as CitationEnvelope);
}
function versionProblems(value: unknown, path: string): string[] {
  if (value && typeof value === 'object' && (value as { kind?: unknown }).kind === 'saved') {
    const r = closed(value, path, ['kind', 'versionId']);
    return Array.isArray(r) ? r : isId(r.versionId) ? [] : [`${path}.versionId: invalid`];
  }
  const r = closed(value, path, ['kind', 'generation']);
  if (Array.isArray(r)) return r;
  return r.kind === 'editing' && Number.isSafeInteger(r.generation) && (r.generation as number) >= 0
    ? []
    : [`${path}: invalid`];
}
export function resolveRequestProblems(value: unknown): string[] {
  const r = closed(value, 'request', ['handle', 'destination', 'purpose']);
  if (Array.isArray(r)) return r;
  const problems: string[] = [];
  if (!isId(r.handle)) problems.push('request.handle: invalid');
  if (!(CITATION_PURPOSES as readonly unknown[]).includes(r.purpose))
    problems.push('request.purpose: invalid');
  const d = closed(r.destination, 'request.destination', [
    'artifactId',
    'citationId',
    'address',
    'version',
  ]);
  if (Array.isArray(d)) return [...problems, ...d];
  if (!isId(d.artifactId)) problems.push('request.destination.artifactId: invalid');
  if (!isId(d.citationId)) problems.push('request.destination.citationId: invalid');
  problems.push(...typedValueProblems(d.address, 'request.destination.address'));
  problems.push(...versionProblems(d.version, 'request.destination.version'));
  return problems;
}
export function issueRequestProblems(value: unknown): string[] {
  const r = closed(value, 'issue', [
    'operationId',
    'destination',
    'source',
    'target',
    'usage',
    'representation',
  ]);
  if (Array.isArray(r)) return r;
  const problems: string[] = [];
  if (!isId(r.operationId)) problems.push('issue.operationId: invalid');
  const d = closed(r.destination, 'issue.destination', [
    'artifactId',
    'citationId',
    'address',
    'base',
  ]);
  if (Array.isArray(d)) problems.push(...d);
  else {
    if (!isId(d.artifactId)) problems.push('issue.destination.artifactId: invalid');
    if (!isId(d.citationId)) problems.push('issue.destination.citationId: invalid');
    problems.push(...typedValueProblems(d.address, 'issue.destination.address'));
    const base = closed(d.base, 'issue.destination.base', ['generation']);
    if (Array.isArray(base)) problems.push(...base);
    else if (!Number.isSafeInteger(base.generation) || (base.generation as number) < 0)
      problems.push('issue.destination.base.generation: invalid');
  }
  problems.push(...sourceProblems(r.source, 'issue.source'));
  problems.push(...targetProblems(r.target, 'issue.target'));
  problems.push(...usageProblems(r.usage, 'issue.usage'));
  problems.push(...representationIdProblems(r.representation, 'issue.representation'));
  return problems;
}

// ---- usage × purpose (14.3) ------------------------------------------------------------------

/** Default purposes per usage. Everything else is refused. Projections allowed for display are
 * never used for compute or edit. `edit` is part of the contract now and served from O4. */
export const DEFAULT_CITATION_PURPOSES: Readonly<
  Record<CitationUsage, readonly CitationPurpose[]>
> = Object.freeze({
  display: Object.freeze(['display', 'export'] as const),
  value: Object.freeze(['display', 'compute', 'export'] as const),
  link: Object.freeze(['display', 'edit'] as const),
  derive: Object.freeze(['edit'] as const),
});
/**
 * Purposes a usage allows: the default table, intersected with every narrowing given (a tuple's
 * `purposes`, the Host's own restriction). Nothing can add a purpose the table lacks.
 */
export function allowedPurposes(
  usage: CitationUsage,
  ...narrowing: (readonly CitationPurpose[] | undefined)[]
): readonly CitationPurpose[] {
  const base = DEFAULT_CITATION_PURPOSES[usage] ?? [];
  return base.filter((p) => narrowing.every((n) => n === undefined || n.includes(p)));
}
/** A non-empty, duplicate-free subset of the usage's default purposes, in table order. */
function purposesProblems(usage: unknown, purposes: unknown, path: string): string[] {
  const defaults = DEFAULT_CITATION_PURPOSES[usage as CitationUsage] ?? [];
  if (
    !Array.isArray(purposes) ||
    !purposes.length ||
    new Set(purposes).size !== purposes.length ||
    purposes.some((p) => !defaults.includes(p as CitationPurpose))
  )
    return [`${path}: must narrow the default purposes of the usage`];
  return [];
}
function tupleBaseProblems(t: Record<string, unknown>, at: string): string[] {
  return [
    ...usageProblems(t.usage, `${at}.usage`),
    ...representationIdProblems(t.representation, `${at}.representation`),
    ...(t.purposes === undefined ? [] : purposesProblems(t.usage, t.purposes, `${at}.purposes`)),
  ];
}
/** Problems of a `references@1-draft` `provides` list (data only). */
export function providedCitationsProblems(value: unknown, path = 'provides'): string[] {
  if (!Array.isArray(value) || !value.length || value.length > citationLimits.tuples)
    return [`${path}: expected 1 to ${citationLimits.tuples} tuples`];
  const problems: string[] = [];
  const seen = new Set<string>();
  value.forEach((tuple, i) => {
    const at = `${path}[${i}]`;
    const t = closed(
      tuple,
      at,
      ['target', 'usage', 'representation', 'maxProjectionBytes', 'reproducible'],
      ['purposes'],
    );
    if (Array.isArray(t)) return void problems.push(...t);
    const target = closed(t.target, `${at}.target`, ['kind', 'version']);
    if (Array.isArray(target)) problems.push(...target);
    else if (!isId(target.kind) || !isVersion(target.version))
      problems.push(`${at}.target: invalid`);
    problems.push(...tupleBaseProblems(t, at));
    if (
      !Number.isSafeInteger(t.maxProjectionBytes) ||
      (t.maxProjectionBytes as number) < 1 ||
      (t.maxProjectionBytes as number) > 256 * 1024 * 1024
    )
      problems.push(`${at}.maxProjectionBytes: invalid`);
    if (typeof t.reproducible !== 'boolean') problems.push(`${at}.reproducible: invalid`);
    const key = canonicalJson([t.target, t.usage, t.representation]);
    if (seen.has(key)) problems.push(`${at}: duplicate tuple`);
    seen.add(key);
  });
  return problems;
}
const PLACEMENTS: readonly CitationPlacement[] = ['object', 'inline', 'input'];
/** Problems of a `citations@0-draft` `accepts` list (data only). */
export function acceptedCitationsProblems(value: unknown, path = 'accepts'): string[] {
  if (!Array.isArray(value) || !value.length || value.length > citationLimits.tuples)
    return [`${path}: expected 1 to ${citationLimits.tuples} tuples`];
  const problems: string[] = [];
  const seen = new Set<string>();
  value.forEach((tuple, i) => {
    const at = `${path}[${i}]`;
    const t = closed(tuple, at, ['usage', 'representation', 'destination'], ['purposes']);
    if (Array.isArray(t)) return void problems.push(...t);
    problems.push(...tupleBaseProblems(t, at));
    const d = closed(t.destination, `${at}.destination`, ['address', 'placement'], ['dimensions']);
    if (Array.isArray(d)) return void problems.push(...d);
    const address = closed(d.address, `${at}.destination.address`, ['kind', 'version']);
    if (Array.isArray(address)) problems.push(...address);
    else if (!isId(address.kind) || !isVersion(address.version))
      problems.push(`${at}.destination.address: invalid`);
    if (!PLACEMENTS.includes(d.placement as CitationPlacement))
      problems.push(`${at}.destination.placement: invalid`);
    if (d.dimensions !== undefined) {
      const quantity =
        !representationIdProblems(t.representation).length &&
        sameRepresentation(t.representation as RepresentationId, QUANTITY_REPRESENTATION);
      if (
        !quantity ||
        !Array.isArray(d.dimensions) ||
        !d.dimensions.length ||
        d.dimensions.length > citationLimits.dimensions ||
        new Set(d.dimensions).size !== d.dimensions.length ||
        !d.dimensions.every(validUnit)
      )
        problems.push(`${at}.destination.dimensions: invalid`);
    }
    const key = canonicalJson([t.usage, t.representation, d.address, d.placement]);
    if (seen.has(key)) problems.push(`${at}: duplicate tuple`);
    seen.add(key);
  });
  return problems;
}
function validUnit(unit: unknown): boolean {
  if (typeof unit !== 'string') return false;
  try {
    unitInfo(unit);
    return true;
  } catch {
    return false;
  }
}
function sameDimensionOf(a: string, b: string): boolean {
  const x = unitInfo(a).dimensions,
    y = unitInfo(b).dimensions;
  return Object.keys({ ...x, ...y }).every((k) => x[k] === y[k]);
}

// ---- matching (6.3) ---------------------------------------------------------------------------

export interface CitationWanted {
  target: { kind: string; version: number };
  usage: CitationUsage;
  representation: RepresentationId;
  address: { kind: string; version: number };
  /** For quantities with accepted dimensions: the unit the source will give. */
  unit?: string;
}
export type CitationMatch =
  | {
      ok: true;
      provided: ProvidedCitation;
      accepted: AcceptedCitation;
      /** The purposes both sides allow. The Host narrows them with `issuedPurposes`. */
      purposes: readonly CitationPurpose[];
    }
  | { ok: false; reason: 'capability' };
/**
 * Purposes the Host writes into a new envelope: the usage's defaults ∩ the source tuple ∩ the
 * destination tuple ∩ the Host's restriction. Empty means the citation cannot be issued.
 */
export function issuedPurposes(
  provided: Pick<ProvidedCitation, 'usage' | 'purposes'>,
  accepted: Pick<AcceptedCitation, 'usage' | 'purposes'>,
  hostPurposes?: readonly CitationPurpose[],
): CitationPurpose[] {
  if (provided.usage !== accepted.usage) return [];
  return [...allowedPurposes(provided.usage, provided.purposes, accepted.purposes, hostPurposes)];
}
/**
 * A candidate only when the same usage and representation are in both `provides` and `accepts`,
 * the representation is registered, the target and the address (kind and version) match, and a
 * quantity's dimension is accepted. No silent fallback to another representation.
 */
export function matchCitation(
  provides: readonly ProvidedCitation[],
  accepts: readonly AcceptedCitation[],
  wanted: CitationWanted,
  registry: RepresentationRegistry,
): CitationMatch {
  if (!registry.get(wanted.representation)) return { ok: false, reason: 'capability' };
  // Every tuple counts; declaration order never decides. A pair is a candidate when both sides
  // share at least one purpose.
  const providedTuples = provides.filter(
    (p) =>
      p.usage === wanted.usage &&
      sameRepresentation(p.representation, wanted.representation) &&
      p.target.kind === wanted.target.kind &&
      p.target.version === wanted.target.version,
  );
  const acceptedTuples = accepts.filter(
    (a) =>
      a.usage === wanted.usage &&
      sameRepresentation(a.representation, wanted.representation) &&
      a.destination.address.kind === wanted.address.kind &&
      a.destination.address.version === wanted.address.version &&
      dimensionAccepted(a, wanted.unit),
  );
  for (const provided of providedTuples)
    for (const accepted of acceptedTuples) {
      const purposes = issuedPurposes(provided, accepted);
      if (purposes.length) return { ok: true, provided, accepted, purposes };
    }
  return { ok: false, reason: 'capability' };
}
function dimensionAccepted(accepted: AcceptedCitation, unit: string | undefined): boolean {
  const dimensions = accepted.destination.dimensions;
  if (!dimensions) return true;
  if (unit === undefined || !validUnit(unit)) return false;
  return dimensions.some((d) => sameDimensionOf(d, unit));
}

// ---- verified projection (14.1) --------------------------------------------------------------

export interface VerifyProjectionInput {
  request: ResolveRequest;
  envelope: unknown;
  bytes: unknown;
  /** The destination Editor's `accepts`. */
  accepts: readonly AcceptedCitation[];
  registry: RepresentationRegistry;
  /** The Host's own upper bound. The smaller of it and the format's bound applies. */
  maxBytes?: number;
  /** The Host's own purpose restriction, intersected with the table. */
  hostPurposes?: readonly CitationPurpose[];
}
export type VerifiedProjection<V = unknown> =
  | { ok: true; envelope: CitationEnvelope; value: V }
  | { ok: false; reason: 'unavailable' | 'unsupported-purpose' | 'capability' };
const typedArrayLengthGetter = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype),
  'length',
)!.get!;
function typedArrayLength(value: unknown): number | undefined {
  if (!(value instanceof Uint8Array)) return undefined;
  try {
    return typedArrayLengthGetter.call(value) as number;
  } catch {
    return undefined;
  }
}
async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}
/**
 * The common boundary for every resolved citation. It checks that the envelope is valid and is
 * the one the request named (handle, citation, destination artifact and address), that the
 * destination accepts its usage and exact representation for the purpose, and that the bytes
 * have the envelope's length and digest and pass the format's validator. Only then does it decode
 * the value, from a private copy of the bytes, as a frozen value. Any mismatch fails: an older
 * projection never counts as success.
 */
export async function verifyProjection<V = unknown>(
  input: VerifyProjectionInput,
): Promise<VerifiedProjection<V>> {
  const unavailable = { ok: false, reason: 'unavailable' } as const;
  const { request } = input;
  if (resolveRequestProblems(request).length) return unavailable;
  if (citationEnvelopeProblems(input.envelope).length) return unavailable;
  const envelope = freezeDeep(JSON.parse(canonicalJson(input.envelope)) as CitationEnvelope);
  if (
    envelope.handle !== request.handle ||
    envelope.citationId !== request.destination.citationId ||
    envelope.destination.artifactId !== request.destination.artifactId ||
    !canonicalEqual(envelope.destination.address, request.destination.address)
  )
    return unavailable;
  // Every accepted tuple for this usage, representation and address type counts; declaration
  // order never decides. The citation is usable when one of them allows the purpose (together
  // with the purposes bound to the envelope and the Host's restriction) and, for a quantity, the
  // decoded dimension.
  const candidates = input.accepts.filter(
    (a) =>
      a.usage === envelope.usage &&
      sameRepresentation(a.representation, envelope.representation) &&
      a.destination.address.kind === envelope.destination.address.kind &&
      a.destination.address.version === envelope.destination.address.version,
  );
  const format = input.registry.get(envelope.representation);
  if (!candidates.length || !format) return { ok: false, reason: 'capability' };
  const forPurpose = candidates.filter((a) =>
    allowedPurposes(envelope.usage, envelope.purposes, a.purposes, input.hostPurposes).includes(
      request.purpose,
    ),
  );
  if (!forPurpose.length) return { ok: false, reason: 'unsupported-purpose' };
  // Length through the standard getter (a subclass cannot override it), checked before copying.
  const length = typedArrayLength(input.bytes);
  const limit = Math.min(format.maxBytes, input.maxBytes ?? Infinity);
  if (length === undefined || length !== envelope.projection.bytes || length > limit)
    return unavailable;
  // `new Uint8Array(typedArray)` copies through internal slots into a standard array. A
  // subclass's own `slice` (Node's Buffer#slice shares memory) is never called, and nothing the
  // caller does later reaches the bytes that are hashed and decoded.
  const bytes = new Uint8Array(input.bytes as Uint8Array);
  if (bytes.length !== length) return unavailable;
  if ((await sha256(bytes)) !== envelope.projection.digest) return unavailable;
  let value: V;
  try {
    value = format.decode(bytes) as V;
  } catch {
    return unavailable;
  }
  const unit = (value as Partial<QuantityValue> | null)?.unit;
  if (!forPurpose.some((a) => dimensionAccepted(a, unit)))
    return { ok: false, reason: 'capability' };
  return { ok: true, envelope, value: freezeDeep(value) };
}

// ---- quantities (14.3) -----------------------------------------------------------------------

export interface QuantityUse {
  /** The unit the destination computes in. */
  unit: string;
  /** Fractional digits the destination keeps. */
  scale: number;
  /** Explicit conversion: required whenever the unit differs or digits must be dropped. */
  convert?: { rounding: Rounding };
}
/**
 * The amount (canonical decimal text) of a verified quantity in the destination's unit and scale.
 * Same dimension is not enough: a different unit or a coarser scale needs an explicit conversion
 * with its rounding. Currencies differ by code and scale, so yen never becomes dollars.
 */
export function useQuantity(quantity: QuantityValue, use: QuantityUse): string {
  if (!sameDimensionOf(quantity.unit, use.unit)) throw new CalculationError('unit-mismatch');
  const amount = decimal(quantity.amount);
  if (quantity.unit === use.unit && quantity.scale <= use.scale) return quantity.amount;
  if (!use.convert) throw new CalculationError('explicit-conversion-required');
  return formatDecimal(
    convert(amount, quantity.unit, use.unit, { scale: use.scale, rounding: use.convert.rounding }),
  );
}

// ---- capture (14.2) ---------------------------------------------------------------------------

/** Bounds of one capture. A Host may only lower them (`CaptureInput.limits`). */
export const captureLimits = Object.freeze({
  citations: 256,
  totalBytes: 32 * 1024 * 1024,
});
export interface CaptureInput {
  requests: readonly ResolveRequest[];
  resolver: Pick<CitationResolver, 'resolve'>;
  accepts: readonly AcceptedCitation[];
  registry: RepresentationRegistry;
  maxBytes?: number;
  hostPurposes?: readonly CitationPurpose[];
  /** Lower bounds set by the Host. Larger values are ignored. */
  limits?: { citations?: number; totalBytes?: number };
  /** Checked right before the result is handed over: context, generation and Host conditions. */
  stillCurrent: () => boolean | Promise<boolean>;
  signal: AbortSignal;
}
export type CaptureResult =
  | {
      ok: true;
      items: readonly { request: ResolveRequest; envelope: CitationEnvelope; value: unknown }[];
    }
  | {
      ok: false;
      failed: number;
      reason:
        | 'unavailable'
        | 'unsupported-purpose'
        | 'capability'
        | 'stale'
        | 'aborted'
        | 'inconsistent'
        | 'limit';
    };
/**
 * Resolves and verifies every citation a computation or export uses, as one capture. If any one
 * fails, is aborted, or the context changed before the end, the whole capture fails and nothing
 * may be adopted or published.
 *
 * A handle is immutable, so within one capture the same handle must always come back with the
 * same envelope (same digest, so the same bytes); any difference fails the whole capture as
 * `inconsistent`. Repeating a handle is allowed and counts towards the limits each time. The
 * number of citations and their total projection bytes are bounded (`captureLimits`, lowered by
 * the Host); going over fails the whole capture as `limit`, with no partial result. Invariance
 * across captures, sessions and saved versions stays the Host's responsibility.
 */
export async function captureCitations(input: CaptureInput): Promise<CaptureResult> {
  const items: { request: ResolveRequest; envelope: CitationEnvelope; value: unknown }[] = [];
  const bound = (own: number, host: number | undefined) =>
    Number.isSafeInteger(host) && (host as number) >= 0 ? Math.min(own, host as number) : own;
  const maxCitations = bound(captureLimits.citations, input.limits?.citations);
  const maxTotal = bound(captureLimits.totalBytes, input.limits?.totalBytes);
  if (input.requests.length > maxCitations) return { ok: false, failed: 0, reason: 'limit' };
  const seen = new Map<string, string>();
  let total = 0;
  for (let i = 0; i < input.requests.length; i++) {
    if (input.signal.aborted) return { ok: false, failed: i, reason: 'aborted' };
    const request = input.requests[i];
    let resolved: ResolveResult;
    try {
      resolved = await input.resolver.resolve(request, input.signal);
    } catch {
      return { ok: false, failed: i, reason: input.signal.aborted ? 'aborted' : 'unavailable' };
    }
    if (input.signal.aborted) return { ok: false, failed: i, reason: 'aborted' };
    if (!resolved || resolved.ok !== true)
      return {
        ok: false,
        failed: i,
        reason: resolved?.ok === false ? resolved.reason : 'unavailable',
      };
    const verified = await verifyProjection({
      request,
      envelope: resolved.envelope,
      bytes: resolved.bytes,
      accepts: input.accepts,
      registry: input.registry,
      maxBytes: input.maxBytes,
      hostPurposes: input.hostPurposes,
    });
    if (!verified.ok) return { ok: false, failed: i, reason: verified.reason };
    const canonical = canonicalJson(verified.envelope);
    const earlier = seen.get(verified.envelope.handle);
    if (earlier !== undefined && earlier !== canonical)
      return { ok: false, failed: i, reason: 'inconsistent' };
    seen.set(verified.envelope.handle, canonical);
    total += verified.envelope.projection.bytes;
    if (total > maxTotal) return { ok: false, failed: i, reason: 'limit' };
    items.push(
      Object.freeze({
        request: freezeDeep(JSON.parse(canonicalJson(request))),
        envelope: verified.envelope,
        value: verified.value,
      }),
    );
  }
  if (input.signal.aborted) return { ok: false, failed: items.length, reason: 'aborted' };
  let current = false;
  try {
    current = (await input.stillCurrent()) === true;
  } catch {
    current = false;
  }
  if (!current || input.signal.aborted)
    return { ok: false, failed: items.length, reason: current ? 'aborted' : 'stale' };
  return { ok: true, items: Object.freeze(items) };
}

function freezeDeep<T>(value: T): T {
  if (value && typeof value === 'object' && !ArrayBuffer.isView(value)) {
    for (const child of Object.values(value)) freezeDeep(child);
    Object.freeze(value);
  }
  return value;
}
