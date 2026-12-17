import type { EditorCommand } from '@editor-platform/editor-core';

/** Experimental exact-match token. Owner approval is required before stabilization. */
export const CONTRACT_VERSION = '1.0.0-draft.1' as const;
export const CAPABILITIES = ['local-edit', 'selection', 'surface', 'persistence'] as const;
export const PERMISSIONS = ['artifact:read', 'artifact:write', 'selection:write'] as const;
export type Capability = (typeof CAPABILITIES)[number];
export type Permission = (typeof PERMISSIONS)[number];
export interface ExtensionManifest {
  contractVersion: typeof CONTRACT_VERSION;
  id: string;
  version: string;
  artifactKind: string;
  schemaVersion: number;
  packageHash: string;
  capabilities: readonly Capability[];
  permissions: readonly Permission[];
  licenseNotices: readonly string[];
  /** Optional exact-version add-ons. Absent for packages that declare none. */
  addons?: ManifestAddons;
}
/** Exact token for the optional AI/automation operations add-on. Unknown versions are refused. */
export const OPERATIONS_ADDON = 'operations@0-draft' as const;
/**
 * Bounded JSON Schema subset for one operation input. Data only: no `$ref`, external references,
 * patterns or formats. Strings and arrays must state their upper bound; objects are closed.
 */
export type OperationSchema =
  | Readonly<{
      type: 'object';
      properties: Readonly<Record<string, OperationSchema>>;
      required?: readonly string[];
      additionalProperties: false;
      description?: string;
    }>
  | Readonly<{
      type: 'array';
      items: OperationSchema;
      maxItems: number;
      minItems?: number;
      description?: string;
    }>
  | Readonly<{
      type: 'string';
      maxLength: number;
      minLength?: number;
      enum?: readonly string[];
      description?: string;
    }>
  | Readonly<{
      type: 'number' | 'integer';
      minimum?: number;
      maximum?: number;
      enum?: readonly number[];
      description?: string;
    }>
  | Readonly<{ type: 'boolean' | 'null'; description?: string }>;
/** What a Host or provider may see about one operation. The schema is data, never code. */
export interface OperationDeclaration {
  id: string;
  version: string;
  title: string;
  inputSchema: OperationSchema;
}
/**
 * Exact token for the optional create add-on: the package can make the first, empty content of
 * its artifact kind, so a Host can start an artifact that has no file yet. Unknown versions are refused.
 */
export const CREATE_ADDON = 'create@0-draft' as const;
export const REFERENCES_ADDON = 'references@0-draft' as const;
/**
 * Exact token for the optional history add-on: data only. `keepHighest` names places (JSON
 * Pointers, at most 16) whose numbers the Host's Undo/Redo never lower, such as the highest issued
 * ID number. The Host passes them to its native session (`EditorSession` `keepHighest`).
 */
export const HISTORY_ADDON = 'history@0-draft' as const;
/**
 * Exact token for the optional items add-on: data that tells a Host how to list the identified
 * items in saved content and the links between them, without running package code.
 */
export const ITEMS_ADDON = 'items@0-draft' as const;
/**
 * Next version of the items add-on. It adds `where`, `rootRefs` and `merge` to a collection
 * (docs/analysis-references-design.md U1・U6). A `0-draft` declaration keeps its meaning; a Host
 * that reads only `0-draft` refuses a `1-draft` declaration instead of reading part of it.
 */
export const ITEMS_ADDON_V1 = 'items@1-draft' as const;
/** Items add-on versions this OEP reads, oldest first. */
export const ITEMS_ADDON_VERSIONS = [ITEMS_ADDON, ITEMS_ADDON_V1] as const;
export type ItemsAddonVersion = (typeof ITEMS_ADDON_VERSIONS)[number];
/**
 * Next version of the references add-on (docs/cross-artifact-citation-design.md 6.1). It lists
 * the citations the package can make as tuples of target × usage × representation. A `0-draft`
 * declaration keeps its meaning; a Host that reads only `0-draft` refuses a `1-draft` one.
 */
export const REFERENCES_ADDON_V1 = 'references@1-draft' as const;
/** References add-on versions this OEP reads, oldest first. */
export const REFERENCES_ADDON_VERSIONS = [REFERENCES_ADDON, REFERENCES_ADDON_V1] as const;
/**
 * Exact token for the optional citations add-on (design 6.2): the package can hold citations of
 * other artifacts. Its native content keeps only `{ schemaVersion, citationId, handle }` for each.
 */
export const CITATIONS_ADDON = 'citations@0-draft' as const;
export type CitationUsage = 'display' | 'value' | 'link' | 'derive';
export type CitationPurpose = 'display' | 'compute' | 'export' | 'edit';
export type RepresentationRef = Readonly<{ namespace: string; name: string; version: number }>;
/** One tuple a source package can project. Purposes may only narrow the usage's defaults. */
export type ProvidedCitationDeclaration = Readonly<{
  target: Readonly<{ kind: string; version: number }>;
  usage: CitationUsage;
  representation: RepresentationRef;
  maxProjectionBytes: number;
  reproducible: boolean;
  purposes?: readonly CitationPurpose[];
}>;
/** One tuple a destination package can hold, with the address kind and version it is put at. */
export type AcceptedCitationDeclaration = Readonly<{
  usage: CitationUsage;
  representation: RepresentationRef;
  destination: Readonly<{
    address: Readonly<{ kind: string; version: number }>;
    placement: CitationPlacement;
    /** Quantities only: accepted dimensions, each as a unit of it (`m`, `m2`, `currency:JPY:0`). */
    dimensions?: readonly string[];
  }>;
  purposes?: readonly CitationPurpose[];
}>;
/** Destination commands of design 6.6. A Host refuses any operation the package does not list. */
export const CITATION_OPERATIONS = ['insert', 'update', 'move', 'remove', 'duplicate'] as const;
export type CitationOperation = (typeof CITATION_OPERATIONS)[number];
export type ReferencesAddonDeclaration =
  | Readonly<{ version: typeof REFERENCES_ADDON }>
  | Readonly<{
      version: typeof REFERENCES_ADDON_V1;
      provides: readonly ProvidedCitationDeclaration[];
    }>;
export type CitationsAddonDeclaration = Readonly<{
  version: typeof CITATIONS_ADDON;
  accepts: readonly AcceptedCitationDeclaration[];
  operations: readonly CitationOperation[];
}>;
/**
 * Where an item's ID is. A string names the property that holds the whole ID. `leading-token`
 * means the ID is written at the head of the named text property, before the first space; the
 * Host decides which tokens are IDs with its own ID forms (the package gives no pattern).
 */
export type ItemIdSource = string | Readonly<{ field: string; from: 'leading-token' }>;
/**
 * One group of items in the content. `at` is a dotted path to an array (each element) or an
 * object (each value). Elements without an ID are not items. Paths use `.` between property names.
 */
export interface ItemsCollection {
  at: string;
  id: ItemIdSource;
  /** Property for the item's title. Without it, a `leading-token` ID uses the rest of that text. */
  title?: string;
  /** Paths (inside an element) holding the IDs this item uses: a string or an array of strings. */
  refs?: readonly string[];
  /** Presentation-only properties left out when a Host compares or fingerprints items. */
  layout?: readonly string[];
  /** `items@1-draft` only: elements are items only when each path holds the given value. */
  where?: Readonly<Record<string, string | number | boolean>>;
  /** `items@1-draft` only: paths from the content root whose IDs every item of the collection uses. */
  rootRefs?: readonly string[];
  /**
   * `items@1-draft` only: elements with the same ID are one item when the `equal` paths and the
   * `refs` paths hold the same values in all of them; otherwise the ID is a duplicate.
   */
  merge?: Readonly<{ equal: readonly string[] }>;
}
export type ReferenceTarget =
  | { kind: 'value'; targetId: string; metricId: string }
  | { kind: 'figure'; figureId: string };
export type ReferenceOption = ReferenceTarget & { label: string };
export type ReferenceResolution =
  | { kind: 'value'; value: number }
  | { kind: 'figure'; label: string; src: string };
/** Host-authenticated immutable saved version. */
export interface ReferenceSnapshot {
  artifactId: string;
  domain: string;
  versionId: string;
  revision: number;
  contentHash: string;
  content: unknown;
  dependencies: { id: string; contentHash: string; content: unknown }[];
}
export interface ReferencesAdapter {
  list(snapshot: ReferenceSnapshot): readonly ReferenceOption[];
  resolve(snapshot: ReferenceSnapshot, target: ReferenceTarget): ReferenceResolution;
}
export const COLLABORATION_ADDON = 'collaboration@0-draft' as const;

/** Each operation refers to one exact declaration in the operations add-on. */
export interface CollaborationDeclaration {
  readonly version: typeof COLLABORATION_ADDON;
  readonly entry: string;
  readonly sha256: string;
  readonly operations: readonly Readonly<Pick<OperationDeclaration, 'id' | 'version'>>[];
}
export interface SharedAction {
  type: string;
  target: string;
  payload: Record<string, unknown>;
}
/** Synchronous functions exported by the separately pinned, closed shared codec module. */
export interface SharedExtensionCodec<T> {
  validate(value: unknown): boolean;
  plan(id: string, version: string, input: unknown, base: T): SharedAction[];
  resource(content: T, key: string): unknown;
  apply(
    content: T,
    action: SharedAction,
  ): {
    content: T;
    required: string[];
    targets: string[];
    touched: string[];
    inverse: SharedAction[];
  };
  validateAnchor?(content: T, target: string): boolean;
  migrate?(oldPin: string, content: unknown): T;
}
/**
 * `display@0-draft` (docs/deliverable-display-design.md section 5): how a Host shows an Artifact of
 * this package's kind as a deliverable card. Data only: the family, icon, the units a change is
 * counted in and the preview the package can make. The optional module (separately pinned like the
 * shared codec) exports `review(before, after)`, `outline(content, locale)` and/or
 * `image(content, inputs)`; a Host runs it only in the isolated display runtime.
 */
export const DISPLAY_ADDON = 'display@0-draft' as const;
export const DISPLAY_MODULE_EXPORTS = ['review', 'outline', 'image'] as const;
export type DisplayModuleExport = (typeof DISPLAY_MODULE_EXPORTS)[number];
export interface DisplayAddonUnit {
  readonly id: string;
  readonly label: Readonly<{ ja: string; en: string }>;
  readonly at?: string;
  readonly sameMembersAs?: string;
  readonly memberKey?: string;
}
export interface DisplayAddonDeclaration {
  readonly version: typeof DISPLAY_ADDON;
  readonly family: string;
  readonly iconName?: string;
  readonly units?: readonly DisplayAddonUnit[];
  readonly preview?: Readonly<{
    capability: 'outline' | 'image' | 'none';
    inputs?: readonly string[];
  }>;
  readonly module?: Readonly<{
    entry: string;
    sha256: string;
    exports: readonly DisplayModuleExport[];
  }>;
}
export interface ManifestAddons {
  collaboration?: CollaborationDeclaration;
  operations?: Readonly<{
    version: typeof OPERATIONS_ADDON;
    declarations: readonly OperationDeclaration[];
  }>;
  create?: Readonly<{ version: typeof CREATE_ADDON }>;
  references?: ReferencesAddonDeclaration;
  citations?: CitationsAddonDeclaration;
  history?: Readonly<{ version: typeof HISTORY_ADDON; keepHighest: readonly string[] }>;
  items?: Readonly<{ version: ItemsAddonVersion; collections: readonly ItemsCollection[] }>;
  display?: DisplayAddonDeclaration;
}
/**
 * Package code for declared operations. `checkInput` covers rules the schema cannot express
 * (for example that a target id exists). `command` builds an ordinary EditorCommand from the
 * given content; its apply must check the original values it relies on and throw if they changed.
 */
export interface OperationsAdapter<T> {
  checkInput(operation: string, input: unknown, content: T): readonly string[];
  command(operation: string, input: unknown, content: T): EditorCommand<T>;
}
export interface ScopedHost<T> {
  read(): T;
  /** Requires current artifact:read + artifact:write; read-only always denies mutations. */
  execute(command: EditorCommand<T>): void;
  undo(): void;
  redo(): void;
  save(): Promise<void>;
  select(elementIds: readonly string[]): void;
  requireCapability(capability: string): void;
}
/** A value whose shape its owner names and versions (an Editor's address, a recipe). */
export type CitationTypedValue = Readonly<{ kind: string; version: number; value: unknown }>;
/** What a source package can project: a declared target kind and version and its selector. */
export type CitationTargetRef = Readonly<{ kind: string; version: number; selector: unknown }>;
export type CitationTargetItem = Readonly<{ target: CitationTargetRef; label: string }>;
export type CitationRecipe = Readonly<{ schema: string; version: number; value: unknown }>;
export type CitationProjectRequest = Readonly<{
  target: CitationTargetRef;
  usage: CitationUsage;
  representation: RepresentationRef;
  /** Every setting that can change the result, besides the selector. */
  recipe: CitationRecipe;
}>;
/** Exact bytes of one projection and the dependencies (fonts, renderers) that produced them. */
export type CitationProjection = Readonly<{
  bytes: Uint8Array;
  requires: readonly Readonly<{ name: string; digest: string }>[];
}>;
export type CitationTargetComparison = 'same' | 'changed' | 'removed' | 'split' | 'unknown';
/**
 * Package code of `references@1-draft` (docs/cross-artifact-citation-design.md 6.1). Every call
 * gets a saved version the Host has authenticated; nothing reads Host state.
 */
export interface CitationSourceAdapter {
  /** Targets of one declared kind and version in that version, in pages. */
  listTargets(
    snapshot: ReferenceSnapshot,
    target: Readonly<{ kind: string; version: number }>,
    cursor?: string,
  ): Readonly<{ items: readonly CitationTargetItem[]; next?: string }>;
  /** Problems of a selector in that version; empty when it names one existing target. */
  checkSelector(snapshot: ReferenceSnapshot, target: CitationTargetRef): readonly string[];
  project(
    snapshot: ReferenceSnapshot,
    request: CitationProjectRequest,
    signal: AbortSignal,
  ): Promise<CitationProjection>;
  /** Stable-ID comparison only; never a fuzzy match by name or position. */
  compareTargets(
    before: ReferenceSnapshot,
    after: ReferenceSnapshot,
    target: CitationTargetRef,
  ): CitationTargetComparison;
}
export type CitationPlacement = 'object' | 'inline' | 'input';
/** Where a citation goes: a typed, stable address and how it is placed there. */
export type CitationPlace = Readonly<{ address: CitationTypedValue; placement: CitationPlacement }>;
/** The only thing native content holds for a citation (U2). */
export type CitationRef = Readonly<{ citationId: string; handle: string }>;
export type HeldCitation = Readonly<{
  schemaVersion: 1;
  citationId: string;
  handle: string;
  place: CitationPlace;
}>;
/**
 * Package code of `citations@0-draft` (design 6.2・6.6). Each command is one Undo step and
 * changes nothing but the named citation. Native content keeps `{ schemaVersion, citationId,
 * handle }` only; the address comes from where the citation sits.
 */
export interface CitationDestinationAdapter<T> {
  list(content: T): readonly HeldCitation[];
  /**
   * The content with every held citation taken out (no citation ID or handle left). The Host
   * compares it before and after each command: a citation command must leave it unchanged.
   */
  withoutCitations(content: T): unknown;
  /** Problems of putting a citation at this place in this content. */
  checkPlace(content: T, place: CitationPlace): readonly string[];
  insert(content: T, place: CitationPlace, ref: CitationRef): EditorCommand<T>;
  update(content: T, citationId: string, handle: string): EditorCommand<T>;
  move(content: T, citationId: string, place: CitationPlace, handle?: string): EditorCommand<T>;
  remove(content: T, citationId: string): EditorCommand<T>;
  duplicate(
    content: T,
    citationId: string,
    place: CitationPlace,
    ref: CitationRef,
  ): EditorCommand<T>;
}
export interface ExtensionDefinition<T> {
  manifest: ExtensionManifest;
  /**
   * Pure check of saved content. A Host may run the package's entry and this function in a
   * sandbox that has only the ECMAScript language (no DOM, `Intl`, `TextEncoder` or `crypto`), so
   * loading the entry and calling `validate` must not need those APIs.
   */
  validate(value: unknown): value is T;
  mount?: (container: HTMLElement, host: ScopedHost<T>) => () => void;
  /** Present exactly when the manifest declares the operations add-on. */
  operations?: OperationsAdapter<T>;
  /**
   * Present exactly when the manifest declares the create add-on. Returns new content that holds
   * no user data and passes `validate`. It takes no input and must not read Host state; the Host
   * decides where the content goes and saves it through its own persistence.
   */
  create?: () => T;
  /** The Host authenticates saved snapshots and access before calling this adapter. */
  references?: ReferencesAdapter;
  /** Present exactly when the manifest declares `references@1-draft`. */
  citationSource?: CitationSourceAdapter;
  /** Present exactly when the manifest declares `citations@0-draft`. */
  citationDestination?: CitationDestinationAdapter<T>;
}
/** Trusted adapter binds one artifact, owns session/history/persistence and final authorization. */
export interface HostAdapter<T> {
  artifactKind: string;
  schemaVersion: number;
  allowed(permission: Permission): boolean;
  readOnly(): boolean;
  read(): T;
  execute(command: EditorCommand<T>): void;
  undo(): void;
  redo(): void;
  save(): Promise<void>;
  select(elementIds: readonly string[]): void;
}
