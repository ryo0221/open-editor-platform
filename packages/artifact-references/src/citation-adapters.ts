/**
 * The common boundary around package code for citations (docs/cross-artifact-citation-design.md
 * 6.1・6.2・6.6, stage O2a). Every Host path (UI, headless commands, extension packages, native
 * Editors) calls a source or destination adapter only through these wrappers, so the same checks
 * apply everywhere:
 *
 * - a source is asked only for declared target kinds, versions, usages and representations; its
 *   selector is checked before projecting; the projection is copied, bounded by the declared and
 *   the Host's limit, and decoded by the registered format before anyone uses it;
 * - a destination may put a citation only at an accepted address kind, version and placement;
 *   each command must change exactly the citation it names, and nothing else, or it throws when
 *   applied (so the Host's history stays as it was).
 */
import { canonicalEqual, canonicalJson } from '@editor-platform/artifact-core';
import type { EditorCommand } from '@editor-platform/editor-core';
import type {
  AcceptedCitationDeclaration,
  CitationDestinationAdapter,
  CitationOperation,
  CitationPlace,
  CitationProjectRequest,
  CitationProjection,
  CitationRef,
  CitationSourceAdapter,
  CitationTargetComparison,
  CitationTargetItem,
  CitationTargetRef,
  HeldCitation,
  ProvidedCitationDeclaration,
  ReferenceSnapshot,
} from '@editor-platform/extension-contract';
import { validReferenceSnapshot } from './index';
import { jsonProblems } from './json-data';
import {
  representationIdProblems,
  sameRepresentation,
  type RepresentationRegistry,
} from './representations';

export const citationAdapterLimits = Object.freeze({
  targetsPerPage: 500,
  labelLength: 256,
  selectorBytes: 4096,
  recipeBytes: 16_384,
  cursorLength: 512,
  problems: 32,
  held: 1000,
});

const reserved = new Set(['__proto__', 'prototype', 'constructor']);
const isId = (v: unknown): v is string =>
  typeof v === 'string' && v.length > 0 && v.length <= 512 && !reserved.has(v);
const isVersion = (v: unknown): v is number =>
  Number.isSafeInteger(v) && (v as number) >= 1 && (v as number) <= 1_000_000;
const isDigest = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const PLACEMENTS = ['object', 'inline', 'input'];
const COMPARISONS: readonly CitationTargetComparison[] = [
  'same',
  'changed',
  'removed',
  'split',
  'unknown',
];

function freezeDeep<T>(value: T): T {
  if (value && typeof value === 'object' && !ArrayBuffer.isView(value)) {
    for (const child of Object.values(value)) freezeDeep(child);
    Object.freeze(value);
  }
  return value;
}
/** A detached JSON copy within a byte budget, or undefined. Non-JSON input never survives. */
function jsonCopy(value: unknown, maxBytes: number): unknown {
  if (jsonProblems(value, 'value').length) return undefined;
  let text: string;
  try {
    text = canonicalJson(value);
    const parsed: unknown = JSON.parse(text);
    if (canonicalJson(parsed) !== text) return undefined;
    if (new TextEncoder().encode(text).length > maxBytes) return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}
function targetCopy(value: unknown): CitationTargetRef | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const t = value as Record<string, unknown>;
  if (Object.keys(t).some((k) => !['kind', 'version', 'selector'].includes(k))) return undefined;
  if (!isId(t.kind) || !isVersion(t.version) || !Object.hasOwn(t, 'selector')) return undefined;
  const selector = jsonCopy(t.selector, citationAdapterLimits.selectorBytes);
  if (selector === undefined) return undefined;
  return freezeDeep({ kind: t.kind, version: t.version, selector });
}
function problemsCopy(value: unknown): readonly string[] {
  if (
    !Array.isArray(value) ||
    value.length > citationAdapterLimits.problems ||
    !value.every((p) => typeof p === 'string' && p.length <= 512)
  )
    throw new Error('Invalid problem list');
  return Object.freeze([...(value as string[])]);
}
const typedArrayLength = Object.getOwnPropertyDescriptor(
  Object.getPrototypeOf(Uint8Array.prototype),
  'length',
)!.get!;

// ---- source -------------------------------------------------------------------------------------

export interface CheckedSourceOptions {
  /** The source Editor's artifact kind: the domain of every snapshot it is given. */
  domain: string;
  provides: readonly ProvidedCitationDeclaration[];
  validate: (content: unknown) => boolean;
  registry: RepresentationRegistry;
  /** The Host's own bound per projection. The smaller of it and the declared bound applies. */
  maxBytes?: number;
  /** Called before and after every package call; throws when the adapter may no longer run. */
  assertActive?: () => void;
}
/** The wrapped source: same methods, checked inputs and outputs. */
export type CheckedCitationSource = CitationSourceAdapter;

export function checkedCitationSource(
  adapter: CitationSourceAdapter,
  options: CheckedSourceOptions,
): CheckedCitationSource {
  const active = options.assertActive ?? (() => undefined);
  /** Every package call (the validator included) runs only while the adapter may run. */
  const call = <R>(f: () => R): R => {
    active();
    const result = f();
    active();
    return result;
  };
  const validate = (value: unknown) => call(() => options.validate(value));
  const pkg = {
    listTargets: (...a: Parameters<CitationSourceAdapter['listTargets']>) =>
      call(() => adapter.listTargets(...a)),
    checkSelector: (...a: Parameters<CitationSourceAdapter['checkSelector']>) =>
      call(() => adapter.checkSelector(...a)),
    compareTargets: (...a: Parameters<CitationSourceAdapter['compareTargets']>) =>
      call(() => adapter.compareTargets(...a)),
  };
  const snapshotOf = (snapshot: ReferenceSnapshot): ReferenceSnapshot => {
    if (!validReferenceSnapshot(snapshot) || snapshot.domain !== options.domain)
      throw new Error('Invalid citation source snapshot');
    // The package's validator gets a detached copy, never the caller's snapshot.
    const copy = freezeDeep(structuredClone(snapshot));
    if (!validate(copy.content)) throw new Error('Invalid citation source snapshot');
    return copy;
  };
  const declared = (kind: unknown, version: unknown) =>
    options.provides.some((p) => p.target.kind === kind && p.target.version === version);
  const targetOf = (target: CitationTargetRef): CitationTargetRef => {
    const copy = targetCopy(target);
    if (!copy || !declared(copy.kind, copy.version)) throw new Error('Undeclared citation target');
    return copy;
  };
  const wrapped: CitationSourceAdapter = {
    listTargets(snapshot, target, cursor) {
      active();
      const input = snapshotOf(snapshot);
      if (!target || !declared(target.kind, target.version))
        throw new Error('Undeclared citation target');
      if (
        cursor !== undefined &&
        (typeof cursor !== 'string' || cursor.length > citationAdapterLimits.cursorLength)
      )
        throw new Error('Invalid cursor');
      const result = pkg.listTargets(
        input,
        Object.freeze({ kind: target.kind, version: target.version }),
        cursor,
      );
      active();
      if (
        !result ||
        !Array.isArray(result.items) ||
        result.items.length > citationAdapterLimits.targetsPerPage ||
        (result.next !== undefined &&
          (typeof result.next !== 'string' ||
            !result.next ||
            result.next.length > citationAdapterLimits.cursorLength))
      )
        throw new Error('Invalid citation target list');
      const items: CitationTargetItem[] = result.items.map((item) => {
        const copy = targetCopy(item?.target);
        if (
          !copy ||
          copy.kind !== target.kind ||
          copy.version !== target.version ||
          typeof item.label !== 'string' ||
          item.label.length > citationAdapterLimits.labelLength
        )
          throw new Error('Invalid citation target list');
        return { target: copy, label: item.label };
      });
      return freezeDeep({ items, ...(result.next ? { next: result.next } : {}) });
    },
    checkSelector(snapshot, target) {
      active();
      const problems = problemsCopy(pkg.checkSelector(snapshotOf(snapshot), targetOf(target)));
      active();
      return problems;
    },
    async project(snapshot, request, signal) {
      active();
      const input = snapshotOf(snapshot);
      const req = projectRequestOf(request);
      const tuple = options.provides.find(
        (p) =>
          p.usage === req.usage &&
          sameRepresentation(p.representation, req.representation) &&
          p.target.kind === req.target.kind &&
          p.target.version === req.target.version,
      );
      const format = options.registry.get(req.representation);
      if (!tuple || !format) throw new Error('Undeclared citation projection');
      // C3: the source Editor checks the selector before anything is projected.
      if (problemsCopy(pkg.checkSelector(input, req.target)).length)
        throw new Error('Invalid citation selector');
      active();
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      const result: CitationProjection = await adapter.project(input, req, signal);
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      active();
      const limit = Math.min(
        tuple.maxProjectionBytes,
        format.maxBytes,
        options.maxBytes ?? Infinity,
      );
      if (!result || !(result.bytes instanceof Uint8Array)) throw new Error('Invalid projection');
      const length = typedArrayLength.call(result.bytes) as number;
      if (length > limit) throw new Error('Projection exceeds its limit');
      const bytes = new Uint8Array(result.bytes);
      const requires = result.requires;
      if (
        !Array.isArray(requires) ||
        requires.length > 64 ||
        new Set(requires.map((r) => r?.name)).size !== requires.length ||
        !requires.every((r) => isId(r?.name) && isDigest(r?.digest))
      )
        throw new Error('Invalid projection dependencies');
      // The format's validator runs on the copy before anyone stores or uses it.
      format.decode(bytes);
      return Object.freeze({
        bytes,
        requires: freezeDeep(requires.map((r) => ({ name: r.name, digest: r.digest }))),
      });
    },
    compareTargets(before, after, target) {
      active();
      const a = snapshotOf(before),
        b = snapshotOf(after);
      if (a.artifactId !== b.artifactId) throw new Error('Different artifacts');
      const result = pkg.compareTargets(a, b, targetOf(target));
      active();
      if (!COMPARISONS.includes(result)) throw new Error('Invalid target comparison');
      return result;
    },
  };
  return Object.freeze(wrapped);
  function projectRequestOf(request: CitationProjectRequest): CitationProjectRequest {
    const target = targetOf(request?.target);
    const recipe = request.recipe;
    const recipeValue =
      recipe && typeof recipe === 'object'
        ? jsonCopy(recipe.value, citationAdapterLimits.recipeBytes)
        : undefined;
    if (
      !['display', 'value', 'link', 'derive'].includes(request.usage) ||
      representationIdProblems(request.representation).length ||
      !recipe ||
      !isId(recipe.schema) ||
      !isVersion(recipe.version) ||
      recipeValue === undefined
    )
      throw new Error('Invalid projection request');
    return freezeDeep({
      target,
      usage: request.usage,
      representation: { ...request.representation },
      recipe: { schema: recipe.schema, version: recipe.version, value: recipeValue },
    });
  }
}

// ---- destination --------------------------------------------------------------------------------

export interface CheckedDestinationOptions<T> {
  accepts: readonly AcceptedCitationDeclaration[];
  operations: readonly CitationOperation[];
  validate: (content: unknown) => content is T;
  assertActive?: () => void;
}
export type CheckedCitationDestination<T> = CitationDestinationAdapter<T>;

function placeCopy(value: unknown): CitationPlace | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const p = value as Record<string, unknown>;
  const a = p.address as Record<string, unknown> | undefined;
  if (
    Object.keys(p).some((k) => k !== 'address' && k !== 'placement') ||
    !PLACEMENTS.includes(p.placement as string) ||
    !a ||
    typeof a !== 'object' ||
    Object.keys(a).some((k) => !['kind', 'version', 'value'].includes(k)) ||
    !isId(a.kind) ||
    !isVersion(a.version) ||
    !Object.hasOwn(a, 'value')
  )
    return undefined;
  const v = jsonCopy(a.value, citationAdapterLimits.selectorBytes);
  if (v === undefined) return undefined;
  return freezeDeep({
    address: { kind: a.kind, version: a.version, value: v },
    placement: p.placement as CitationPlace['placement'],
  });
}

export function checkedCitationDestination<T>(
  adapter: CitationDestinationAdapter<T>,
  options: CheckedDestinationOptions<T>,
): CheckedCitationDestination<T> {
  const active = options.assertActive ?? (() => undefined);
  /** Every package call (the validator included) runs only while the adapter may run. */
  const call = <R>(f: () => R): R => {
    active();
    const result = f();
    active();
    return result;
  };
  const validate = (value: unknown): value is T => call(() => options.validate(value));
  const pkg: CitationDestinationAdapter<T> = {
    list: (c) => call(() => adapter.list(c)),
    withoutCitations: (c) => call(() => adapter.withoutCitations(c)),
    checkPlace: (c, p) => call(() => adapter.checkPlace(c, p)),
    insert: (c, p, r) => call(() => adapter.insert(c, p, r)),
    update: (c, id, h) => call(() => adapter.update(c, id, h)),
    move: (c, id, p, h) => call(() => adapter.move(c, id, p, h)),
    remove: (c, id) => call(() => adapter.remove(c, id)),
    duplicate: (c, id, p, r) => call(() => adapter.duplicate(c, id, p, r)),
  };
  /** Carried-over check 1: the place must match an accepted address kind, version and placement. */
  const accepted = (place: CitationPlace) => acceptsPlace(options.accepts, place);
  /**
   * A detached, frozen, validated copy: package code (the validator included) never gets the
   * caller's document to mutate.
   */
  const isolated = (content: T): T => {
    const copy = freezeDeep(structuredClone(content));
    if (!validate(copy)) throw new Error('Invalid destination content');
    return copy;
  };
  const list = (content: T): readonly HeldCitation[] => {
    const raw = pkg.list(isolated(content));
    if (!Array.isArray(raw) || raw.length > citationAdapterLimits.held)
      throw new Error('Invalid citation list');
    const ids = new Set<string>();
    const out = raw.map((held) => {
      const place = placeCopy(held?.place);
      if (
        !held ||
        held.schemaVersion !== 1 ||
        !isId(held.citationId) ||
        !isId(held.handle) ||
        ids.has(held.citationId) ||
        !place
      )
        throw new Error('Invalid citation list');
      ids.add(held.citationId);
      return { schemaVersion: 1 as const, citationId: held.citationId, handle: held.handle, place };
    });
    return freezeDeep(out);
  };
  const placeOf = (place: CitationPlace): CitationPlace => {
    const copy = placeCopy(place);
    if (!copy || !accepted(copy)) throw new Error('Citation place is not accepted');
    return copy;
  };
  const refOf = (ref: CitationRef): CitationRef => {
    if (!ref || !isId(ref.citationId) || !isId(ref.handle)) throw new Error('Invalid citation');
    return Object.freeze({ citationId: ref.citationId, handle: ref.handle });
  };
  const allow = (operation: CitationOperation) => {
    if (!options.operations.includes(operation))
      throw new Error(`Unsupported citation operation: ${operation}`);
  };
  /**
   * Wraps the package command so that applying it checks the result: valid content, and exactly
   * the expected change to the held citations. Anything else throws inside apply.
   */
  /**
   * The content outside its citations, as canonical JSON. Every citation command changes some
   * citation, so a strip that keeps citations (or returns the content as it is) fails the
   * before/after comparison below.
   */
  const rest = (content: T): string => {
    const value = pkg.withoutCitations(isolated(content));
    try {
      return canonicalJson(value);
    } catch {
      throw new Error('Invalid content without citations');
    }
  };
  const checked = (
    command: EditorCommand<T>,
    expect: (before: readonly HeldCitation[], after: readonly HeldCitation[]) => boolean,
    place?: CitationPlace,
  ): EditorCommand<T> => {
    if (!command || typeof command.apply !== 'function') throw new Error('Invalid command');
    const apply = command.apply.bind(command);
    return Object.freeze({
      ...command,
      // Each citation command is one Undo step: it never merges with the entry before it.
      ...(command.context ? { context: { ...command.context, mergeKey: undefined } } : {}),
      apply(content: T): T {
        active();
        const before = list(content);
        // The place is checked again on the content the command is applied to.
        if (place && problemsCopy(pkg.checkPlace(isolated(content), place)).length)
          throw new Error('Citation place is not available');
        const kept = rest(content);
        // The package ran (checkPlace, withoutCitations): check activity again before its command.
        active();
        // The command gets its own copy too; only its checked result reaches the caller.
        const next = apply(structuredClone(content));
        if (!validate(next)) throw new Error('Invalid destination content');
        const after = list(next);
        if (!expect(before, after)) throw new Error('Citation command changed more than it named');
        // Nothing but citations may change (C4).
        if (rest(next) !== kept)
          throw new Error('Citation command changed content outside citations');
        // The package ran in between: a registration revoked meanwhile must not reach history.
        active();
        return next;
      },
    });
  };
  const byId = (items: readonly HeldCitation[]) => new Map(items.map((h) => [h.citationId, h]));
  /** Every citation other than `except` is unchanged, and no handle is used twice. */
  const restSame = (
    before: readonly HeldCitation[],
    after: readonly HeldCitation[],
    except: readonly string[],
  ) => {
    const b = byId(before),
      a = byId(after);
    for (const [id, held] of b)
      if (!except.includes(id) && !canonicalEqual(held, a.get(id))) return false;
    for (const id of a.keys()) if (!b.has(id) && !except.includes(id)) return false;
    return new Set(after.map((h) => h.handle)).size === after.length;
  };
  /** Neither the new citation ID nor its handle is held yet. */
  const fresh = (before: readonly HeldCitation[], r: CitationRef) =>
    !before.some((h) => h.citationId === r.citationId || h.handle === r.handle);
  const exists = (content: T, citationId: string) =>
    list(content).some((h) => h.citationId === citationId);
  const usedHandle = (content: T, handle: string) => list(content).some((h) => h.handle === handle);
  return Object.freeze({
    list(content: T) {
      active();
      return list(content);
    },
    withoutCitations(content: T): unknown {
      active();
      const value: unknown = JSON.parse(rest(content));
      active();
      return freezeDeep(value);
    },
    checkPlace(content: T, place: CitationPlace) {
      active();
      const copy = placeCopy(place);
      if (!copy || !accepted(copy)) return Object.freeze(['place not accepted by this Editor']);
      const problems = problemsCopy(pkg.checkPlace(isolated(content), copy));
      active();
      return problems;
    },
    insert(content: T, place: CitationPlace, ref: CitationRef) {
      allow('insert');
      active();
      const p = placeOf(place),
        r = refOf(ref);
      if (exists(content, r.citationId) || usedHandle(content, r.handle))
        throw new Error('Citation or handle already present');
      if (problemsCopy(pkg.checkPlace(isolated(content), p)).length)
        throw new Error('Citation place is not available');
      return checked(
        pkg.insert(isolated(content), p, r),
        (before, after) => {
          const added = byId(after).get(r.citationId);
          // Rechecked on the content the command is applied to, which may differ from `content`.
          return (
            fresh(before, r) &&
            !!added &&
            added.handle === r.handle &&
            canonicalEqual(added.place, p) &&
            restSame(before, after, [r.citationId])
          );
        },
        p,
      );
    },
    update(content: T, citationId: string, handle: string) {
      allow('update');
      active();
      const r = refOf({ citationId, handle });
      const prepared = list(content).find((h) => h.citationId === citationId);
      if (!prepared || usedHandle(content, r.handle))
        throw new Error('Unknown citation or handle already present');
      return checked(pkg.update(isolated(content), r.citationId, r.handle), (before, after) => {
        const old = byId(before).get(r.citationId),
          now = byId(after).get(r.citationId);
        return (
          !before.some((h) => h.handle === r.handle) &&
          !!old &&
          // The new handle was issued for the place the citation had when the update was prepared.
          canonicalEqual(old.place, prepared.place) &&
          !!now &&
          now.handle === r.handle &&
          canonicalEqual(now.place, old.place) &&
          restSame(before, after, [r.citationId])
        );
      });
    },
    move(content: T, citationId: string, place: CitationPlace, handle?: string) {
      allow('move');
      active();
      const p = placeOf(place);
      const current = list(content).find((h) => h.citationId === citationId);
      if (!current) throw new Error('Unknown citation');
      if (handle !== undefined && (!isId(handle) || usedHandle(content, handle)))
        throw new Error('Invalid or used handle');
      // 6.6: a change of stable address needs a new handle (the envelope names the address).
      if (handle === undefined && !canonicalEqual(current.place.address, p.address))
        throw new Error('Moving to another address needs a new handle');
      return checked(
        pkg.move(isolated(content), citationId, p, handle),
        (before, after) => {
          const old = byId(before).get(citationId),
            now = byId(after).get(citationId);
          return (
            !!old &&
            (handle === undefined
              ? canonicalEqual(old.place.address, p.address)
              : !before.some((h) => h.handle === handle)) &&
            !!now &&
            now.handle === (handle ?? old.handle) &&
            canonicalEqual(now.place, p) &&
            restSame(before, after, [citationId])
          );
        },
        p,
      );
    },
    remove(content: T, citationId: string) {
      allow('remove');
      active();
      if (!exists(content, citationId)) throw new Error('Unknown citation');
      return checked(
        pkg.remove(isolated(content), citationId),
        (before, after) => !byId(after).has(citationId) && restSame(before, after, [citationId]),
      );
    },
    duplicate(content: T, citationId: string, place: CitationPlace, ref: CitationRef) {
      allow('duplicate');
      active();
      const p = placeOf(place),
        r = refOf(ref);
      if (
        !exists(content, citationId) ||
        exists(content, r.citationId) ||
        usedHandle(content, r.handle)
      )
        throw new Error('Unknown citation, or new citation or handle already present');
      return checked(
        pkg.duplicate(isolated(content), citationId, p, r),
        (before, after) => {
          const added = byId(after).get(r.citationId);
          return (
            byId(before).has(citationId) &&
            fresh(before, r) &&
            !!added &&
            added.handle === r.handle &&
            canonicalEqual(added.place, p) &&
            restSame(before, after, [r.citationId])
          );
        },
        p,
      );
    },
  });
}
export const acceptsPlace = (
  accepts: readonly AcceptedCitationDeclaration[],
  place: CitationPlace,
) =>
  accepts.some(
    (a) =>
      a.destination.address.kind === place.address.kind &&
      a.destination.address.version === place.address.version &&
      a.destination.placement === place.placement,
  );
