// The headless contract for an Artifact kind: what it is called, how a new one is made and how
// stored content is checked. No React and no Editor package: a Host pairs a definition with its
// own Surface (see docs/kind-registry-design.md, 「種類の定義」).

import { deepFreeze } from '@editor-platform/artifact-core';
import type { OperationDeclaration } from '@editor-platform/extension-contract';
import { declarationsOf, kindOperationProblems, type KindOperations } from './operations';
import { displayProblems, type KindDisplay } from './display';

export * from './display';
export * from './preview';

type DisplayUnitCopy = NonNullable<KindDisplay['units']>[number];

export type KindArea = 'office' | 'engineering';

/** Data kept on the record next to `content` (the same names as the Hosts' stored record). */
export interface KindRecordExtras {
  cadResources?: unknown[];
  cadParts?: unknown[];
  simulationSources?: unknown[];
  constructionSources?: unknown[];
  geoResources?: unknown[];
}

/** A new Artifact of a kind: its name, content and the data kept beside the content. */
export interface KindInitial<C> {
  name: string;
  content: C;
  extras?: KindRecordExtras;
}

export interface KindDefinition<C> {
  /** The stored kind name ('cad', 'document', ...). */
  kind: string;
  area: KindArea;
  label: string;
  icon: string;
  description: string;
  /** Whether the Host may offer it in its "new" list. */
  creatable: boolean;
  /** A new Artifact. `count` numbers the default name; `options` is what the user chose. */
  create(count: number, options?: unknown): KindInitial<C>;
  /** Whether stored content is this kind's content. */
  validate(content: unknown): content is C;
  /**
   * Operations external tools may propose (docs/agent-operations-design.md K1): the same
   * declarations and package code as the `operations@0-draft` add-on. Headless code only.
   * Without it the kind still accepts the shared `content.patch`.
   */
  operations?: KindOperations<C>;
  /**
   * What the Host must supply before this kind exists (docs/agent-operations-design.md §7.1, O5a):
   * listed in the operations catalog so another Host knows what to inject. Absent: none.
   */
  hostInputs?: readonly KindHostInput[];
  /** How a Host shows an Artifact of this kind (docs/deliverable-display-design.md). */
  display?: KindDisplay;
}

/** One input a Host supplies to a kind factory (a kernel build, a time zone, a resolver). */
export interface KindHostInput {
  /** The factory parameter. */
  name: string;
  /** Its TypeScript type, as the factory declares it. */
  type: string;
  /** Whether the factory can be built without it. */
  required: boolean;
  description: string;
  /**
   * What the input changes: new content (`create`), which stored content is valid (`validate`),
   * how operations are checked or applied (`operations`), or the conformance samples (`samples`).
   */
  affects: readonly ('create' | 'validate' | 'operations' | 'samples')[];
}

/** A definition whose content type is erased so that kinds can share one list. */
export interface RegisteredKind {
  readonly kind: string;
  readonly area: KindArea;
  readonly label: string;
  readonly icon: string;
  readonly description: string;
  readonly creatable: boolean;
  create(count: number, options?: unknown): KindInitial<unknown>;
  validate(content: unknown): boolean;
  /** The kind's operations, when it declares any (frozen declarations). */
  readonly operations?: KindOperations<unknown>;
  /** The Host inputs the kind was built from (frozen copies). */
  readonly hostInputs?: readonly KindHostInput[];
  /** How a Host shows an Artifact of this kind (a frozen copy). */
  readonly display?: KindDisplay;
}

/** A typed definition; the type is kept until a Host pairs it with a Surface or registers it. */
export function defineKind<C>(definition: KindDefinition<C>): KindDefinition<C> {
  return definition;
}

/** Erase the content type for a shared list. `C` cannot be recovered afterwards. */
export function registerKind<C>(definition: KindDefinition<C>): RegisteredKind {
  const { kind, area, label, icon, description, creatable } = definition;
  const operations = definition.operations as KindOperations<unknown> | undefined;
  if (operations) {
    const problems = kindOperationProblems(operations);
    if (problems.length) throw new Error(`Kind ${kind} operations: ${problems[0]}`);
  }
  const display = definition.display;
  if (display) {
    const problems = displayProblems(display);
    if (problems.length) throw new Error(`Kind ${kind} display: ${problems[0]}`);
  }
  return Object.freeze({
    kind,
    area,
    label,
    icon,
    description,
    creatable,
    create: (count: number, options?: unknown) => definition.create(count, options),
    validate: (content: unknown) => definition.validate(content),
    ...(definition.hostInputs?.length
      ? {
          hostInputs: deepFreeze(
            definition.hostInputs.map((i) => JSON.parse(JSON.stringify(i)) as KindHostInput),
          ),
        }
      : {}),
    ...(display
      ? {
          display: Object.freeze({
            ...display,
            ...(display.units
              ? {
                  units: deepFreeze(
                    display.units.map((u) => {
                      // Data is copied; the kind's own sample functions are kept as they are.
                      const copy = JSON.parse(JSON.stringify(u)) as DisplayUnitCopy;
                      const { sampleMember: make, sampleChange: change } = u;
                      return {
                        ...copy,
                        ...(make
                          ? {
                              sampleMember: (c: unknown, id: string, content: unknown) =>
                                make(c, id, content),
                            }
                          : {}),
                        ...(change
                          ? { sampleChange: (c: unknown, content: unknown) => change(c, content) }
                          : {}),
                      };
                    }),
                  ),
                }
              : {}),
            ...(display.preview
              ? {
                  preview: Object.freeze({
                    ...display.preview,
                    // The input names are copied, so the caller's array cannot change the declaration.
                    ...(display.preview.inputs
                      ? { inputs: Object.freeze([...display.preview.inputs]) }
                      : {}),
                  }),
                }
              : {}),
          }),
        }
      : {}),
    ...(operations
      ? {
          operations: Object.freeze({
            // Copies frozen all the way down: nothing a caller holds can change what the kind declares
            declarations: deepFreeze(
              operations.declarations.map(
                (d) => JSON.parse(JSON.stringify(d)) as OperationDeclaration,
              ),
            ),
            adapter: operations.adapter,
            ...(operations.patch
              ? { patch: deepFreeze({ writable: [...operations.patch.writable] }) }
              : {}),
            ...(operations.checkChange ? { checkChange: operations.checkChange } : {}),
            ...(operations.checkRequest ? { checkRequest: operations.checkRequest } : {}),
            ...(operations.review ? { review: operations.review } : {}),
            ...(operations.conformance ? { conformance: operations.conformance } : {}),
          }),
        }
      : {}),
  });
}

export interface KindRegistry {
  /** The definition of a stored kind name, or undefined for a kind this Host does not know. */
  get(kind: string): RegisteredKind | undefined;
  /** Every registered kind, in registration order. */
  all(): readonly RegisteredKind[];
  /** The kinds the Host may offer as new. */
  creatable(): readonly RegisteredKind[];
  /** Whether `content` is valid for `kind`; unknown kinds are never valid. */
  validate(kind: string, content: unknown): boolean;
  /** Operations external tools may propose for `kind` (its own, then the shared ones); empty for an unknown kind. */
  operationsOf(kind: string): readonly OperationDeclaration[];
}

/** One list of kinds. Registering a kind name twice is an error at start-up. */
export function createKindRegistry(kinds: readonly RegisteredKind[]): KindRegistry {
  const byName = new Map<string, RegisteredKind>();
  for (const entry of kinds) {
    if (byName.has(entry.kind)) throw new Error(`Kind registered twice: ${entry.kind}`);
    byName.set(entry.kind, entry);
  }
  const all = Object.freeze([...kinds]);
  const creatable = Object.freeze(all.filter((entry) => entry.creatable));
  return {
    get: (kind) => byName.get(kind),
    all: () => all,
    creatable: () => creatable,
    validate: (kind, content) => byName.get(kind)?.validate(content) ?? false,
    operationsOf: (kind) => {
      const entry = byName.get(kind);
      return entry ? declarationsOf(entry.operations) : Object.freeze([]);
    },
  };
}

/**
 * One Host entry per registered kind, made from the same definition object the registry lists.
 * A kind without an entry, a second entry or an entry made from another definition is an error
 * at start-up, like a kind registered twice. `what` names the entries in the error.
 */
export function pairKinds<E extends { readonly kind: string; readonly definition: unknown }>(
  definitions: readonly KindDefinition<unknown>[],
  entries: readonly E[],
  what: string,
): ReadonlyMap<string, E> {
  const byKind = new Map<string, E>();
  for (const entry of entries) {
    if (byKind.has(entry.kind)) throw new Error(`${what} registered twice: ${entry.kind}`);
    byKind.set(entry.kind, entry);
  }
  for (const definition of definitions) {
    const entry = byKind.get(definition.kind);
    if (!entry) throw new Error(`No ${what} for kind: ${definition.kind}`);
    if (entry.definition !== definition)
      throw new Error(`${what} for ${definition.kind} uses another definition`);
  }
  if (byKind.size !== definitions.length)
    throw new Error(
      `${what} without a registered kind: ${[...byKind.keys()]
        .filter((kind) => !definitions.some((definition) => definition.kind === kind))
        .join(', ')}`,
    );
  return byKind;
}
