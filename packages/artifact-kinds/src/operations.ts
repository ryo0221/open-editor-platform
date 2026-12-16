// Operations on an Artifact kind for external tools (docs/agent-operations-design.md, stage O1).
// Built-in kinds declare operations in the same shape as the `operations@0-draft` add-on; a kind
// that says where it may be patched also accepts the shared `content.patch`. A Host server checks a list of operations here,
// applies them to a copy and gets the result and a review. Nothing here saves, adopts or runs AI.
import { canonicalJson, contentHash, deepFreeze } from '@editor-platform/artifact-core';
import { structuralDiff } from './structural-diff';
import {
  EditorSession,
  reviewProposedCommands,
  transactionCommands,
  immutableCommand as immutableEditorCommand,
  type EditorCommand,
  type ElementAddress,
  type ProposalDiffAdapter,
  type ProposalReview,
  type ProposalReviewBase,
  type ProposedCommands,
} from '@editor-platform/editor-core';
import {
  OPERATIONS_ADDON,
  type OperationDeclaration,
  type OperationsAdapter,
} from '@editor-platform/extension-contract';
export type { OperationSchema } from '@editor-platform/extension-contract';
import {
  OPERATION_LIMITS,
  operationDeclarationProblems,
  operationInputProblems,
} from '@editor-platform/extension-runtime/operations';

/** What a kind declares: data the Host can read, and package code that builds commands. */
export interface KindOperations<C> {
  declarations: readonly OperationDeclaration[];
  adapter: OperationsAdapter<C>;
  /**
   * Where `content.patch` may write (JSON Pointer patterns; `*` is one segment, a trailing `/**`
   * is any depth below). Without it the kind does not accept `content.patch` at all.
   */
  patch?: Readonly<{ writable: readonly string[] }>;
  /**
   * The kind's own limits on any change (declared operations and `content.patch` alike), for
   * rules that `validate` cannot express, such as "no new geometry". Problems refuse the proposal.
   */
  checkChange?(before: C, after: C): readonly string[];
  /**
   * The kind's limits on one whole proposal (all its operations together), checked before any
   * operation runs, for example a model's cap on one atomic command. Problems refuse the proposal
   * as invalid input.
   */
  checkRequest?(operations: readonly OperationRequest[]): readonly string[];
  /**
   * The kind's own review diff (its domain adapter). Without it every Host reviews the kind's
   * proposals with the shared structural diff ({@link reviewDiffOf}); no Editor writes its own.
   */
  review?: ProposalDiffAdapter<C>;
  /**
   * Required with any operation: the samples every Host and CI run through the shared conformance
   * check ({@link kindConformanceProblems}), so no kind can declare operations without passing it.
   */
  conformance?: KindConformance<C>;
}
/** A kind's conformance samples (docs/agent-operations-design.md §2.5, §7). */
export interface KindConformance<C> {
  /** A fresh sample content (a new object each call). */
  content(): C;
  /** Operations that change the sample: the checks run them. */
  operations?: readonly OperationRequest[];
  /** Or made from the sample content (for kinds whose vocabulary comes from the Host). */
  operationsFor?(content: C): readonly OperationRequest[];
  /**
   * A content with members in the collections `content()` leaves empty, for the display unit
   * check (docs/deliverable-display-design.md) only: each declared unit is checked on the first of
   * the sample, its changed sample and this content that has a member of it.
   */
  unitContent?(): C | Promise<C>;
  /** Operations that change a place the kind does not open, or why none can. */
  outside: ConformanceSample<readonly OperationRequest[]>;
  /**
   * An example request for a Host's demo on any content of the kind (the selected IDs first, with
   * the selection's addresses for kinds that read a text range), or undefined when the content has
   * nothing to change. It must be deterministic.
   */
  example?(
    content: C,
    selected: readonly string[],
    selection?: readonly ElementAddress[],
  ): { summary: string; operations: OperationRequest[] } | undefined;
}

/** Version of this operations contract; a Host records it with every prepared proposal. */
export const OPERATIONS_CONTRACT = 'agent-operations@1' as const;

/** Operations in one proposal and patch operations in one `content.patch`. */
export const PREPARE_LIMITS = Object.freeze({
  operations: 100,
  patchOps: 200,
  valueBytes: 16 * 1024,
});

/** The shared operation every kind accepts. */
export const CONTENT_PATCH: OperationDeclaration = Object.freeze({
  id: 'content.patch',
  version: '1.0.0',
  title:
    'Change native content by JSON Patch; value is JSON text; test the old value of each place you change',
  inputSchema: Object.freeze({
    type: 'object',
    additionalProperties: false,
    required: ['ops'],
    properties: Object.freeze({
      ops: Object.freeze({
        type: 'array',
        maxItems: PREPARE_LIMITS.patchOps,
        minItems: 1,
        items: Object.freeze({
          type: 'object',
          additionalProperties: false,
          required: ['op', 'path'],
          properties: Object.freeze({
            op: Object.freeze({
              type: 'string',
              maxLength: 7,
              enum: Object.freeze(['test', 'add', 'remove', 'replace', 'move', 'copy']),
            }),
            path: Object.freeze({ type: 'string', maxLength: 1024 }),
            from: Object.freeze({ type: 'string', maxLength: 1024 }),
            value: Object.freeze({
              type: 'string',
              maxLength: 16384,
              description: 'JSON text of the value',
            }),
          }),
        }),
      }),
    }),
  }) as OperationDeclaration['inputSchema'],
});

/** Problems with a kind's declarations (the same checks as an Extension manifest). */
export function kindOperationProblems(operations: KindOperations<unknown>): string[] {
  const { declarations, adapter } = operations;
  if (!adapter || typeof adapter.checkInput !== 'function' || typeof adapter.command !== 'function')
    return ['operations adapter must have checkInput and command'];
  // A kind may offer content.patch alone (no operations of its own).
  const patchOnly = declarations.length === 0 && (operations.patch?.writable.length ?? 0) > 0;
  const problems = patchOnly
    ? []
    : operationDeclarationProblems({ version: OPERATIONS_ADDON, declarations });
  if (declarations.some((d) => d.id === CONTENT_PATCH.id))
    problems.push(`${CONTENT_PATCH.id} is shared by every kind and cannot be declared`);
  const writable = operations.patch?.writable;
  if (writable !== undefined) {
    if (!Array.isArray(writable) || writable.length > 64)
      problems.push('patch.writable must list at most 64 patterns');
    else
      for (const pattern of writable) {
        try {
          if (
            typeof pattern !== 'string' ||
            !pattern.startsWith('/') ||
            segments(pattern).slice(0, -1).includes('**')
          )
            throw new Error();
        } catch {
          problems.push(`patch.writable: invalid pattern ${String(pattern)}`);
        }
      }
  }
  if (operations.checkChange !== undefined && typeof operations.checkChange !== 'function')
    problems.push('checkChange must be a function');
  if (operations.checkRequest !== undefined && typeof operations.checkRequest !== 'function')
    problems.push('checkRequest must be a function');
  const c = operations.conformance;
  if (
    !c ||
    typeof c.content !== 'function' ||
    !(
      typeof c.operationsFor === 'function' ||
      (Array.isArray(c.operations) && c.operations.length)
    ) ||
    (c.example !== undefined && typeof c.example !== 'function')
  )
    problems.push('conformance samples (content, operations, outside) are required');
  if (
    operations.review !== undefined &&
    (typeof operations.review?.diff !== 'function' || typeof operations.review?.has !== 'function')
  )
    problems.push('review must be a diff adapter');
  return problems;
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type PatchOp = { op: string; path: string; from?: string; value?: string };

const plain = (v: unknown): v is Record<string, unknown> =>
  !!v &&
  typeof v === 'object' &&
  !Array.isArray(v) &&
  Object.getPrototypeOf(v) === Object.prototype;

function pointer(path: string): string[] {
  if (path === '') return [];
  if (!path.startsWith('/')) throw new PatchError('missing-target', `invalid JSON Pointer ${path}`);
  return path
    .slice(1)
    .split('/')
    .map((part) => {
      if (/~[^01]/.test(part) || part.endsWith('~'))
        throw new PatchError('missing-target', `invalid JSON Pointer ${path}`);
      return part.replace(/~1/g, '/').replace(/~0/g, '~');
    });
}

export type PrepareRefusal =
  | 'not-writable'
  | 'no-change'
  | 'invalid-input'
  | 'unknown-kind'
  | 'stale-value'
  | 'missing-target'
  | 'invalid-content'
  | 'command-failed'
  | 'too-many';

class PatchError extends Error {
  constructor(
    readonly reason: PrepareRefusal,
    message: string,
  ) {
    super(message);
  }
}

const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);
function child(parent: Json, key: string, path: string): Json {
  if (Array.isArray(parent)) {
    if (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= parent.length)
      throw new PatchError('missing-target', `no ${path}`);
    return parent[Number(key)];
  }
  if (plain(parent) && Object.hasOwn(parent, key)) return (parent as Record<string, Json>)[key];
  throw new PatchError('missing-target', `no ${path}`);
}
function parentOf(doc: Json, keys: string[], path: string): Json {
  let at = doc;
  for (let i = 0; i < keys.length - 1; i++) at = child(at, keys[i], path);
  return at;
}
function get(doc: Json, path: string): Json {
  return pointer(path).reduce((at, key) => child(at, key, path), doc);
}
function remove(doc: Json, path: string): Json {
  const keys = pointer(path);
  if (!keys.length) throw new PatchError('missing-target', 'cannot remove the whole content');
  const parent = parentOf(doc, keys, path);
  const key = keys[keys.length - 1];
  const old = child(parent, key, path);
  if (Array.isArray(parent)) parent.splice(Number(key), 1);
  else delete (parent as Record<string, Json>)[key];
  return old;
}
function add(doc: Json, path: string, value: Json): Json {
  const keys = pointer(path);
  if (!keys.length) return value;
  const parent = parentOf(doc, keys, path);
  const key = keys[keys.length - 1];
  if (FORBIDDEN.has(key)) throw new PatchError('missing-target', `cannot write ${path}`);
  if (Array.isArray(parent)) {
    const index = key === '-' ? parent.length : /^(0|[1-9]\d*)$/.test(key) ? Number(key) : NaN;
    if (!(index >= 0 && index <= parent.length))
      throw new PatchError('missing-target', `no ${path}`);
    parent.splice(index, 0, value);
  } else if (plain(parent)) (parent as Record<string, Json>)[key] = value;
  else throw new PatchError('missing-target', `no ${path}`);
  return doc;
}
const clone = (v: unknown): Json => JSON.parse(JSON.stringify(v)) as Json;
const sameJson = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);

/** Parse and check `content.patch` input. Each place that is removed, replaced or moved needs a test first. */
export function contentPatchProblems(input: unknown): string[] {
  if (!plain(input) || Object.keys(input).some((k) => k !== 'ops') || !Array.isArray(input.ops))
    return ['input must be { ops }'];
  const ops = input.ops as unknown[];
  if (!ops.length || ops.length > PREPARE_LIMITS.patchOps)
    return [`ops must list 1-${PREPARE_LIMITS.patchOps} operations`];
  const out: string[] = [];
  const tested = new Set<string>();
  ops.forEach((raw, i) => {
    const at = `ops[${i}]`;
    if (!plain(raw)) return void out.push(`${at}: must be an object`);
    const op = raw as Record<string, unknown>;
    const keys = Object.keys(op);
    const needs: Record<string, string[]> = {
      test: ['op', 'path', 'value'],
      add: ['op', 'path', 'value'],
      replace: ['op', 'path', 'value'],
      remove: ['op', 'path'],
      move: ['op', 'path', 'from'],
      copy: ['op', 'path', 'from'],
    };
    const shape = needs[op.op as string];
    if (!shape) return void out.push(`${at}: unknown op ${String(op.op)}`);
    if (keys.length !== shape.length || !shape.every((k) => keys.includes(k)))
      return void out.push(`${at}: ${String(op.op)} takes ${shape.join(', ')}`);
    if (typeof op.path !== 'string' || (op.from !== undefined && typeof op.from !== 'string'))
      return void out.push(`${at}: path and from must be JSON Pointers`);
    if (op.value !== undefined) {
      if (typeof op.value !== 'string') return void out.push(`${at}: value must be JSON text`);
      let value: unknown;
      try {
        value = JSON.parse(op.value);
      } catch {
        return void out.push(`${at}: value is not JSON text`);
      }
      if (new TextEncoder().encode(op.value).length > PREPARE_LIMITS.valueBytes)
        out.push(`${at}: value is too large`);
      // Binary data may not be written; a test may still state an existing data URL.
      if (op.op !== 'test' && JSON.stringify(value).match(/"data:[^"]*;base64,/i))
        out.push(`${at}: data URLs are not accepted`);
    }
    if (op.op === 'test') tested.add(op.path as string);
    const changed = op.op === 'move' ? [op.from as string] : [op.path as string];
    for (const place of op.op === 'add' || op.op === 'copy' ? [] : changed)
      if (op.op !== 'test' && !testedCovers(tested, place))
        out.push(`${at}: ${String(op.op)} ${place} needs a test of its old value first`);
  });
  return out;
}

/** Whether a test of this place, or of a place above it, came earlier. */
function testedCovers(tested: ReadonlySet<string>, place: string): boolean {
  for (const t of tested) if (t === place || t === '' || place.startsWith(`${t}/`)) return true;
  return false;
}

/** Apply `content.patch` to a copy (throws PatchError). */
export function applyContentPatch<C>(content: C, input: { ops: PatchOp[] }): C {
  let doc = clone(content);
  const tested = new Set<string>();
  const exists = (path: string) => {
    try {
      get(doc, path);
      return true;
    } catch {
      return false;
    }
  };
  for (const op of input.ops) {
    // `add`, `copy` and `move` onto an existing object member replace it: they need a test too.
    // A new member, an array insertion or `-` needs none.
    const keys = pointer(op.path);
    const last = keys[keys.length - 1];
    if (
      (op.op === 'add' || op.op === 'copy' || op.op === 'move') &&
      op.path !== op.from &&
      exists(op.path) &&
      !testedCovers(tested, op.path)
    ) {
      let parent: Json | undefined;
      try {
        parent = keys.length ? parentOf(doc, keys, op.path) : undefined;
      } catch {
        parent = undefined;
      }
      if (!Array.isArray(parent) || last === undefined)
        throw new PatchError(
          'stale-value',
          `${op.op} ${op.path} replaces a value that was not tested`,
        );
    }
    switch (op.op) {
      case 'test':
        if (!sameJson(get(doc, op.path), JSON.parse(op.value!)))
          throw new PatchError('stale-value', `${op.path} is not the tested value`);
        tested.add(op.path);
        break;
      case 'remove':
        remove(doc, op.path);
        break;
      case 'add':
        doc = add(doc, op.path, JSON.parse(op.value!) as Json);
        break;
      case 'replace':
        get(doc, op.path);
        if (op.path === '') doc = JSON.parse(op.value!) as Json;
        else {
          remove(doc, op.path);
          doc = add(doc, op.path, JSON.parse(op.value!) as Json);
        }
        break;
      case 'move': {
        if (op.path.startsWith(`${op.from}/`))
          throw new PatchError('missing-target', `cannot move ${op.from} into itself`);
        const value = remove(doc, op.from!);
        doc = add(doc, op.path, value);
        break;
      }
      case 'copy':
        doc = add(doc, op.path, clone(get(doc, op.from!)));
        break;
    }
  }
  return doc as C;
}

/** One requested operation. */
export interface OperationRequest {
  id: string;
  version: string;
  input: unknown;
}
/** The kind's own declarations and the shared one, in that order. */
export function declarationsOf(
  operations: KindOperations<unknown> | undefined,
): readonly OperationDeclaration[] {
  return deepFreeze([
    ...(operations?.declarations ?? []),
    ...(operations?.patch?.writable.length ? [CONTENT_PATCH] : []),
  ]);
}

const segments = (pattern: string) => pointer(pattern);
/** Whether a changed place is inside one of the writable patterns. */
export function writableAt(writable: readonly string[], path: string): boolean {
  const at = pointer(path);
  return writable.some((pattern) => {
    const want = segments(pattern);
    const deep = want[want.length - 1] === '**';
    const fixed = deep ? want.slice(0, -1) : want;
    if (deep ? at.length < fixed.length : at.length !== fixed.length) return false;
    return fixed.every((part, i) => part === '*' || part === at[i]);
  });
}
/** Every JSON Pointer whose value differs between two JSON values (objects by key, arrays by index). */
export function changedPlaces(before: unknown, after: unknown, path = ''): string[] {
  return placesBetween(before, after, path);
}
const ABSENT = Symbol('absent');
function placesBetween(before: unknown, after: unknown, path: string): string[] {
  // A missing member and a null one are different places (canonical JSON would call both null).
  if (before === ABSENT || after === ABSENT) return before === after ? [] : [path];
  if (canonicalJson(before) === canonicalJson(after)) return [];
  const escape = (k: string) => k.replace(/~/g, '~0').replace(/\//g, '~1');
  if (Array.isArray(before) && Array.isArray(after)) {
    const n = Math.max(before.length, after.length);
    return Array.from({ length: n }, (_, i) =>
      placesBetween(
        i < before.length ? before[i] : ABSENT,
        i < after.length ? after[i] : ABSENT,
        `${path}/${i}`,
      ),
    ).flat();
  }
  if (plain(before) && plain(after)) {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
    return keys.flatMap((k) =>
      placesBetween(
        Object.hasOwn(before, k) ? before[k] : ABSENT,
        Object.hasOwn(after, k) ? after[k] : ABSENT,
        `${path}/${escape(k)}`,
      ),
    );
  }
  return [path];
}

export interface PrepareKind<C> {
  kind: string;
  validate(content: unknown): boolean;
  operations?: KindOperations<C>;
}
/** The version a proposal was made from: the Host's identity and the content hash. */
export interface PrepareBase extends ProposalReviewBase {
  /** `contentHash` of the content the Host read (the hash of the file at that commit). */
  contentHash: string;
}
/**
 * What ties a prepared proposal to its source, operations, result and contract. A Host stores it
 * with the proposal and checks it again with `recheckPrepared` right before adoption.
 */
export interface PreparedRecord {
  schemaVersion: 1;
  contract: typeof OPERATIONS_CONTRACT;
  /** The Host's name for the platform build it ran (for example the vendored commit). */
  platform: string;
  kind: string;
  /**
   * Hash of the kind's operation contract: every declaration (ID, version, input schema) and the
   * places content.patch may write. Package code (adapter, checkChange) is fixed by `platform`.
   */
  operationsContract: string;
  base: Readonly<{ artifactId: string; versionId: string | null; contentHash: string }>;
  operations: readonly Readonly<OperationRequest>[];
  /**
   * The domain diff adapter the result was reviewed and its reads checked with (null without one).
   * Recheck must use the same one, so the same read checks hold before adoption.
   */
  reviewDomain: string | null;
  resultHash: string;
  /** Hash of everything above. */
  digest: string;
}
export type PrepareResult<C> =
  | Readonly<{
      status: 'ready';
      command: EditorCommand<C>;
      result: C;
      record: PreparedRecord;
      /** The domain diff when the kind has an adapter, otherwise the before/after only. */
      review: Readonly<
        | { status: 'diff'; review: ProposalReview<C> }
        | { status: 'no-diff-adapter'; review: ProposalReview<C> }
      >;
    }>
  | Readonly<{ status: 'refused'; reason: PrepareRefusal; message: string; index?: number }>;

export type PrepareRefusalReason = PrepareRefusal;
const hashOf = async (value: unknown) => contentHash(value);

/**
 * Apply one command; with a diff adapter, check what each step reads first. A transaction's steps
 * run in order on private copies, exactly as `transaction` runs them. A plain command gets the
 * frozen state, so package code that changes its input is refused.
 */
function applyCheckingReads<C>(
  command: EditorCommand<C>,
  state: C,
  diff: ProposalDiffAdapter<C> | undefined,
  frozen = true,
): { result: C } | { missing: string[] } {
  const children = diff ? transactionCommands(command) : undefined;
  if (children) {
    let next = clone(state) as C;
    for (const child of children) {
      const ran = applyCheckingReads(child, next, diff, false);
      if ('missing' in ran) return ran;
      next = clone(ran.result) as C;
    }
    return { result: next };
  }
  const reads = [...(command.reads?.geometry ?? []), ...(command.reads?.content ?? [])];
  const missing = diff ? reads.filter((id) => id !== '*' && !diff.has(state, id)) : [];
  if (missing.length) return { missing };
  return { result: command.apply(frozen ? state : (clone(state) as C)) };
}

/** Hash of a kind's operation contract (declarations and content.patch places). */
export async function operationsContractOf(
  operations: KindOperations<unknown> | undefined,
): Promise<string> {
  return hashOf({
    declarations: declarationsOf(operations),
    patchWritable: operations?.patch?.writable ?? [],
  });
}

/** Whether content (being adopted or saved) is the result the record was prepared for. */
export async function matchesPrepared(record: PreparedRecord, content: unknown): Promise<boolean> {
  return (await hashOf(content)) === record.resultHash;
}

/**
 * The one command every later step uses: it gives the checked result and nothing else, and only
 * on the source it was prepared from. Package code never runs again after the checks, so the
 * checked result, the record's resultHash, the reviewed diff and the adopted content are the same.
 */
function verifiedCommand<C>(label: string, source: C, result: C): EditorCommand<C> {
  const sourceJson = canonicalJson(source);
  const resultJson = JSON.stringify(result);
  return {
    type: 'external-operations',
    label,
    reads: { content: ['*'], geometry: [] },
    readonlyInput: true,
    apply: (content: C) => {
      if (canonicalJson(content) !== sourceJson)
        throw new Error('the content is not the version the proposal was prepared from');
      return JSON.parse(resultJson) as C;
    },
  };
}

/**
 * Check a list of operations against a kind, apply them to a frozen copy once and
 * review the result. Inputs are checked against the declaration (data) before package code runs.
 * The Host's content is never changed: package code only sees frozen values.
 */
export async function prepareOperations<C>(
  kind: PrepareKind<C> | undefined,
  current: { content: C; base: PrepareBase },
  request: Readonly<{
    id: string;
    summary: string;
    operations: readonly OperationRequest[];
    platform: string;
  }>,
  diff?: ProposalDiffAdapter<C>,
): Promise<PrepareResult<C>> {
  const refuse = (reason: PrepareRefusal, message: string, index?: number) =>
    Object.freeze({
      status: 'refused' as const,
      reason,
      message,
      ...(index === undefined ? {} : { index }),
    });
  if (!kind) return refuse('unknown-kind', 'unknown kind');
  if (typeof request.platform !== 'string' || !request.platform)
    return refuse('invalid-input', 'platform must name the platform build');
  // The source must be the version the Host says it read.
  const source = deepFreeze(clone(current.content)) as C;
  if ((await hashOf(source)) !== current.base.contentHash)
    return refuse('stale-value', 'the content is not the version the base names');
  const list = request.operations;
  if (!Array.isArray(list) || !list.length) return refuse('invalid-input', 'no operations');
  if (list.length > PREPARE_LIMITS.operations)
    return refuse('too-many', `at most ${PREPARE_LIMITS.operations} operations`);
  const operations = kind.operations as KindOperations<unknown> | undefined;
  const declarations = declarationsOf(operations);
  const requested: OperationRequest[] = [];
  for (let i = 0; i < list.length; i++) {
    const r = list[i];
    const problems = plain(r)
      ? operationInputProblems(declarations, r as unknown as OperationRequest, r.input)
      : ['operation must be { id, version, input }'];
    if (!problems.length && r.id === CONTENT_PATCH.id)
      problems.push(...contentPatchProblems(r.input));
    if (problems.length) return refuse('invalid-input', problems[0], i);
    // Package code gets a frozen copy of the input too, and the record keeps that copy.
    const input = deepFreeze(clone(r.input));
    requested.push(deepFreeze({ id: r.id, version: r.version, input }));
  }
  // Only validated, frozen inputs reach package code. Execute and record the same snapshot.
  Object.freeze(requested);
  try {
    const whole = operations?.checkRequest?.(requested) ?? [];
    if (whole.length) return refuse('invalid-input', whole[0]);
  } catch (e) {
    return refuse('command-failed', e instanceof Error ? e.message : String(e));
  }
  let working = source;
  for (let i = 0; i < requested.length; i++) {
    const r = requested[i];
    const input = r.input;
    let command: EditorCommand<C>;
    let next: C;
    try {
      if (r.id === CONTENT_PATCH.id) {
        const patch = input as { ops: PatchOp[] };
        command = {
          type: 'content.patch',
          label: 'Change content',
          reads: { content: ['*'] },
          apply: (content) => applyContentPatch(content, patch),
        };
      } else {
        const adapter = operations!.adapter as OperationsAdapter<C>;
        const checked = adapter.checkInput(r.id, input, working);
        if (checked.length) return refuse('invalid-input', checked[0], i);
        command = adapter.command(r.id, input, working);
      }
      // The IDs each step reads must exist where it runs (the review's check, done here since the
      // review only sees the one checked command). A transaction is run step by step, as the
      // review's own check does, so create-then-edit is valid; package code still runs once.
      const ran = applyCheckingReads(command, working, diff);
      if ('missing' in ran)
        return refuse(
          'missing-target',
          `operation ${i} reads missing ${ran.missing.join(', ')}`,
          i,
        );
      next = deepFreeze(ran.result);
    } catch (e) {
      if (e instanceof PatchError) return refuse(e.reason, e.message, i);
      return refuse('command-failed', (e as Error)?.message ?? String(e), i);
    }
    if (!kind.validate(next))
      return refuse(
        'invalid-content',
        `the result of operation ${i} is not valid ${kind.kind} content`,
        i,
      );
    if (r.id === CONTENT_PATCH.id) {
      const outside = changedPlaces(working, next).filter(
        (place) => !writableAt(operations!.patch!.writable, place),
      );
      if (outside.length)
        return refuse(
          'not-writable',
          `content.patch may not change ${outside[0]} in ${kind.kind}`,
          i,
        );
    }
    const limits = operations?.checkChange?.(working as never, next as never) ?? [];
    if (limits.length) return refuse('not-writable', limits[0], i);
    working = next;
  }
  // Each operation ran once on a frozen copy and was checked; from here on only that result is used.
  const command = verifiedCommand<C>(request.summary || 'External operations', source, working);
  const proposal: ProposedCommands<C> = {
    id: request.id,
    summary: request.summary,
    commands: [command],
    ...(current.base.revision === undefined ? {} : { baseLocalRevision: current.base.revision }),
  };
  // Without a diff adapter nothing else notices a proposal that changes nothing.
  if (canonicalJson(working) === canonicalJson(source))
    return refuse('no-change', 'the operations do not change the content');
  const reviewed = reviewProposedCommands({ content: source, base: current.base }, proposal, diff);
  // The diff is made from the same command, so it shows exactly the checked result.
  if (
    reviewed.status === 'ready' &&
    canonicalJson(reviewed.preview.content) !== canonicalJson(working)
  )
    return refuse('command-failed', 'the reviewed result differs from the checked one');
  if (reviewed.status === 'refused' && reviewed.reason !== 'unsupported-domain')
    return refuse(
      reviewed.reason === 'no-change' ? 'no-change' : 'command-failed',
      reviewed.message,
    );
  const base = Object.freeze({
    artifactId: current.base.artifactId,
    versionId: current.base.versionId ?? null,
    contentHash: current.base.contentHash,
  });
  const unsigned = {
    schemaVersion: 1 as const,
    contract: OPERATIONS_CONTRACT,
    platform: request.platform,
    kind: kind.kind,
    operationsContract: await operationsContractOf(operations),
    reviewDomain: diff?.domain ?? null,
    base,
    operations: requested,
    resultHash: await hashOf(working),
  };
  const record = deepFreeze({ ...unsigned, digest: await hashOf(unsigned) });
  return Object.freeze({
    status: 'ready' as const,
    command,
    result: working,
    record,
    review: Object.freeze(
      reviewed.status === 'ready'
        ? { status: 'diff' as const, review: reviewed }
        : { status: 'no-diff-adapter' as const, review: reviewed },
    ),
  });
}

/**
 * Right before adoption: does the stored record still hold? The source, the kind's contract and
 * the platform must be the same, and the same operations must give the same result.
 */
export async function recheckPrepared<C>(
  kind: PrepareKind<C> | undefined,
  record: PreparedRecord,
  current: { content: C; base: PrepareBase },
  platform: string,
  diff?: ProposalDiffAdapter<C>,
): Promise<
  | { ok: true; result: C }
  | {
      ok: false;
      reason: 'tampered' | 'stale-source' | 'contract-changed' | 'result-changed';
      message: string;
    }
> {
  const { digest, ...unsigned } = record;
  if ((await hashOf(unsigned)) !== digest)
    return { ok: false, reason: 'tampered', message: 'the record does not match its digest' };
  if (
    !kind ||
    kind.kind !== record.kind ||
    record.contract !== OPERATIONS_CONTRACT ||
    record.platform !== platform
  )
    return {
      ok: false,
      reason: 'contract-changed',
      message: 'the kind, contract or platform changed',
    };
  if (
    (await operationsContractOf(kind.operations as KindOperations<unknown> | undefined)) !==
    record.operationsContract
  )
    return {
      ok: false,
      reason: 'contract-changed',
      message: 'the kind declares different operations or patch places now',
    };
  if (
    current.base.artifactId !== record.base.artifactId ||
    (current.base.versionId ?? null) !== record.base.versionId ||
    current.base.contentHash !== record.base.contentHash
  )
    return { ok: false, reason: 'stale-source', message: 'the source changed after the proposal' };
  if ((diff?.domain ?? null) !== record.reviewDomain)
    return {
      ok: false,
      reason: 'contract-changed',
      message: `prepared with diff ${record.reviewDomain ?? 'none'}, rechecked with ${diff?.domain ?? 'none'}`,
    };
  // The same checks as preparing, with the same diff adapter (reads of every step included).
  const again = await prepareOperations(
    kind,
    current,
    { id: 'recheck', summary: '', operations: record.operations, platform },
    diff,
  );
  if (again.status !== 'ready' || again.record.resultHash !== record.resultHash)
    return {
      ok: false,
      reason: 'result-changed',
      message: again.status === 'refused' ? again.message : 'the result differs',
    };
  return { ok: true, result: again.result };
}

/**
 * Shared conformance check every kind's tests call with sample operations (O2–O4). Returns problems
 * (empty when the kind conforms):
 * 1. preparing never changes the Host's content;
 * 2. `outside` (operations that change a place the kind does not open) is refused as not-writable;
 * 3. a refused last operation leaves no result;
 * 4. the checked result, the record's resultHash, the reviewed proposal and the adopted content
 *    are the same, and the same request gives the same record;
 * 5. after the operation contract changes, the old proposal is not adopted;
 * 6. one Undo returns to the source.
 * Both samples are required: a kind passes `outside` operations and its domain `diff` adapter, or
 * says in `{ exempt: reason }` why it has none (for example, no place outside is reachable by its
 * operations, or the kind has no domain diff yet). An empty sample or reason is a problem.
 */
export type ConformanceSample<T> = T | { exempt: string };
const exemptOf = (v: unknown): string | undefined =>
  v && typeof v === 'object' && !Array.isArray(v) && 'exempt' in v
    ? String((v as { exempt: unknown }).exempt)
    : undefined;
/**
 * The shared conformance rules, each reported on its own (docs/agent-operations-design.md §2.5,
 * O5a): the sample is prepared; the source never changes; outside places are refused; a refused
 * operation refuses the whole request; the checked result, the record, the reviewed diff and the
 * adopted content are the same; the domain diff reviews it; the recheck before adoption holds; a
 * changed contract stops an old proposal; one Undo returns to the source.
 */
export type ConformanceRule =
  | 'prepared'
  | 'source-unchanged'
  | 'outside-refused'
  | 'atomic'
  | 'identical'
  | 'diff'
  | 'recheck'
  | 'contract-change'
  | 'undo';
/** A rule that ran and held, failed, was not run (the sample was refused), or is exempt. */
export type ConformanceRuleStatus = 'pass' | 'fail' | 'not-run' | 'exempt';
export interface ConformanceReport {
  readonly problems: readonly string[];
  readonly rules: Readonly<Record<ConformanceRule, ConformanceRuleStatus>>;
  readonly outsideExempt?: string;
  readonly diffExempt?: string;
}
/**
 * Append a declared, schema-valid command only on a private copy of the kind. An undeclared
 * operation would stop at the declaration check, before even the first edit had run.
 */
function withFinalRefusal<C>(kind: PrepareKind<C>, onApply: (working: C) => void) {
  const ops = kind.operations!;
  let id = 'conformance.refuse';
  while (ops.declarations.some((d) => d.id === id)) id += 'x';
  const last: OperationRequest = { id, version: '1.0.0', input: {} };
  const declaration: OperationDeclaration = {
    id,
    version: last.version,
    title: 'Refuse after the sample',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  };
  const adapter: OperationsAdapter<C> = {
    checkInput: (op, input, c) => (op === id ? [] : ops.adapter.checkInput(op, input, c)),
    command: (op, input, c) =>
      op !== id
        ? ops.adapter.command(op, input, c)
        : {
            type: id,
            label: declaration.title,
            apply(working) {
              onApply(working);
              throw new Error('intentional conformance refusal');
            },
          },
  };
  return {
    probe: {
      ...kind,
      operations: { ...ops, declarations: [...ops.declarations, declaration], adapter },
    },
    last,
  };
}

export async function operationConformanceReport<C>(
  kind: PrepareKind<C>,
  content: C,
  operations: readonly OperationRequest[],
  samples: {
    outside: ConformanceSample<readonly OperationRequest[]>;
    diff: ConformanceSample<ProposalDiffAdapter<C>>;
  },
): Promise<ConformanceReport> {
  const out: string[] = [];
  const failed = new Set<ConformanceRule>();
  const fail = (rule: ConformanceRule, message: string) => {
    failed.add(rule);
    out.push(message);
  };
  const outsideExempt = exemptOf(samples.outside);
  const diffExempt = exemptOf(samples.diff);
  const outside =
    outsideExempt === undefined ? (samples.outside as readonly OperationRequest[]) : [];
  const diff = diffExempt === undefined ? (samples.diff as ProposalDiffAdapter<C>) : undefined;
  if (outsideExempt !== undefined ? !outsideExempt.trim() : !outside.length)
    fail('outside-refused', 'no outside sample and no reason it is exempt');
  if (diffExempt !== undefined ? !diffExempt.trim() : !diff)
    fail('diff', 'no diff adapter and no reason it is exempt');
  const before = canonicalJson(content);
  const base = {
    artifactId: 'conformance',
    versionId: 'v1',
    contentHash: await contentHash(content),
  };
  const platform = 'conformance';
  const request = { id: 'conformance', summary: 'conformance', operations, platform };
  const one = await prepareOperations(kind, { content, base }, request, diff);
  const two = await prepareOperations(kind, { content, base }, request, diff);
  if (canonicalJson(content) !== before)
    fail('source-unchanged', 'preparing changed the source content');
  if (one.status !== 'ready') fail('prepared', `the sample was refused: ${one.message}`);
  else {
    if (two.status !== 'ready' || two.record.digest !== one.record.digest)
      fail('identical', 'the same request gave a different record');
    const adopted = one.command.apply(clone(content) as C);
    if (
      !(await matchesPrepared(one.record, one.result)) ||
      !(await matchesPrepared(one.record, adopted))
    )
      fail('identical', 'the checked result, the record and the adopted content differ');
    const reviewed = one.review.review;
    if (diff && one.review.status !== 'diff')
      fail(
        'diff',
        `the domain diff did not review the sample: ${reviewed.status === 'refused' ? reviewed.message : ''}`,
      );
    if (
      reviewed.status === 'ready' &&
      !(await matchesPrepared(one.record, reviewed.preview.content))
    )
      fail('identical', 'the reviewed diff does not show the checked result');
    const session = new EditorSession(content);
    session.execute(one.command);
    session.undo();
    if (canonicalJson(session.content) !== before)
      fail('undo', 'one Undo does not return to the source');
    const changed = {
      ...kind,
      operations: {
        ...kind.operations!,
        patch: { writable: [...(kind.operations?.patch?.writable ?? []), '/conformance-changed'] },
      },
    } as PrepareKind<C>;
    const same = await recheckPrepared(kind, one.record, { content, base }, platform, diff);
    if (!same.ok || !(await matchesPrepared(one.record, same.result)))
      fail(
        'recheck',
        `the recheck before adoption did not hold: ${same.ok ? 'result differs' : same.message}`,
      );
    const recheck = await recheckPrepared(changed, one.record, { content, base }, platform, diff);
    if (recheck.ok || recheck.reason !== 'contract-changed')
      fail('contract-change', 'a changed operation contract did not stop the old proposal');
  }
  if (outside.length) {
    const refused = await prepareOperations(
      kind,
      { content, base },
      { ...request, operations: outside },
      diff,
    );
    if (refused.status !== 'refused' || refused.reason !== 'not-writable')
      fail('outside-refused', 'a change outside the writable places was not refused');
  }
  const ran = one.status === 'ready';
  let attemptedFinal = false;
  if (one.status === 'ready') {
    const { probe, last } = withFinalRefusal(kind, (working) => {
      attemptedFinal = true;
      if (!sameJson(working, one.result))
        fail('atomic', 'the final command did not see the checked sample result');
    });
    const rejected = await prepareOperations(
      probe,
      { content, base },
      { ...request, operations: [...operations, last] },
      diff,
    );
    if (!attemptedFinal) out.push('atomic: the final command did not run');
    else if (
      rejected.status !== 'refused' ||
      rejected.reason !== 'command-failed' ||
      rejected.index !== operations.length ||
      'result' in rejected ||
      'record' in rejected ||
      'command' in rejected ||
      'review' in rejected ||
      canonicalJson(content) !== before
    )
      fail('atomic', 'a refused last operation did not refuse the whole request');
  }
  if (canonicalJson(content) !== before)
    fail('source-unchanged', 'a refused request changed the source content');
  const status = (rule: ConformanceRule, exempt?: string): ConformanceRuleStatus =>
    failed.has(rule)
      ? 'fail'
      : exempt !== undefined
        ? 'exempt'
        : (rule === 'atomic' && !attemptedFinal) ||
            (!ran && !['prepared', 'source-unchanged', 'outside-refused'].includes(rule))
          ? 'not-run'
          : 'pass';
  const rules = Object.freeze({
    prepared: status('prepared'),
    'source-unchanged': status('source-unchanged'),
    'outside-refused': status('outside-refused', outsideExempt),
    atomic: status('atomic'),
    identical: status('identical'),
    diff: status('diff', diffExempt),
    recheck: status('recheck'),
    'contract-change': status('contract-change'),
    undo: status('undo'),
  } satisfies Record<ConformanceRule, ConformanceRuleStatus>);
  return Object.freeze({
    problems: Object.freeze(out),
    rules,
    ...(outsideExempt === undefined ? {} : { outsideExempt }),
    ...(diffExempt === undefined ? {} : { diffExempt }),
  });
}

/** The problems of {@link operationConformanceReport} (empty when every rule that ran passed). */
export async function operationConformanceProblems<C>(
  ...args: Parameters<typeof operationConformanceReport<C>>
): Promise<string[]> {
  return [...(await operationConformanceReport(...args)).problems];
}

/** The diff every Host reviews a kind's proposals with: its own, else the shared structural diff. */
export function reviewDiffOf<C>(kind: PrepareKind<C> | undefined): ProposalDiffAdapter<C> {
  return (kind?.operations?.review as ProposalDiffAdapter<C> | undefined) ?? structuralDiff<C>();
}

/**
 * The shared conformance check run on the kind's own samples and review diff. Every kind that
 * declares operations runs this (each package's test and the Hosts' coverage test).
 */
export async function kindConformanceProblems<C>(kind: PrepareKind<C>): Promise<string[]> {
  const report = await kindConformanceReport(kind);
  return report ? [...report.problems] : ['the kind has no conformance samples'];
}

/**
 * The same check, rule by rule (the support table and the catalog are written from it), or
 * undefined when the kind has no samples. A sample without operations fails `prepared`.
 */
export async function kindConformanceReport<C>(
  kind: PrepareKind<C>,
): Promise<ConformanceReport | undefined> {
  const samples = kind.operations?.conformance as KindConformance<C> | undefined;
  if (!samples) return undefined;
  const content = samples.content();
  const operations = samples.operationsFor?.(content) ?? samples.operations ?? [];
  if (!operations.length) {
    const rules = Object.fromEntries(
      (
        [
          'prepared',
          'source-unchanged',
          'outside-refused',
          'atomic',
          'identical',
          'diff',
          'recheck',
          'contract-change',
          'undo',
        ] as const
      ).map((r) => [r, r === 'prepared' ? 'fail' : 'not-run']),
    ) as Record<ConformanceRule, ConformanceRuleStatus>;
    return { problems: ['the conformance sample has no operations'], rules };
  }
  return operationConformanceReport(kind, content, operations, {
    outside: samples.outside,
    diff: reviewDiffOf(kind),
  });
}

export { OPERATION_LIMITS };
export { STRUCTURAL_DOMAIN, structuralDiff } from './structural-diff';
export { diffEntry, entriesDiff, type DiffEntry } from './entries-diff';

/**
 * Declarations and adapter for a kind whose own model already takes a batch of JSON edits (its
 * `prepare…Edit(snapshot, edits)`): one operation `<id>` with the batch as JSON text. The kind's
 * own command checks every edit; this only parses and bounds the batch.
 */
export function editBatchOperations<C>(
  id: string,
  title: string,
  prepare: (content: C, edits: unknown[]) => EditorCommand<C>,
  options: {
    maxEdits?: number;
    /** A problem with one edit (for example a type the kind does not open to agents). */
    checkEdit?: (edit: unknown, content: C) => string | undefined;
  } = {},
): Pick<KindOperations<C>, 'declarations' | 'adapter'> {
  const { maxEdits = 64, checkEdit } = options;
  const editsOf = (input: unknown) => JSON.parse((input as { edits: string }).edits) as unknown;
  return {
    declarations: [
      {
        id,
        version: '1.0.0',
        title,
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: ['edits'],
          properties: { edits: { type: 'string', maxLength: 20_000 } },
        },
      },
    ],
    adapter: {
      checkInput: (_op, input, content) => {
        let edits: unknown;
        try {
          edits = editsOf(input);
        } catch {
          return ['edits is not JSON'];
        }
        if (!Array.isArray(edits) || !edits.length || edits.length > maxEdits)
          return [`edits must be a list of 1 to ${maxEdits} edits`];
        if (!checkEdit) return [];
        return edits.flatMap((edit, i) => {
          const problem = checkEdit(edit, content as C);
          return problem ? [`edits[${i}]: ${problem}`] : [];
        });
      },
      command: (_op, input, content) => prepare(content as C, editsOf(input) as unknown[]),
    },
  };
}
/**
 * For a kind whose model applies typed operations one at a time (`apply(content, op)`, checking
 * the result): one batch operation `<id>` that applies them in order as one command. Only the
 * named types are open to agents (for technical kinds: changing parameters of what exists,
 * duplicating or deleting it, not drawing new geometry; docs/agent-operations-design.md K3, O4).
 * Any other type, or an edit `check` names, is refused as not-writable, as a place outside a
 * kind's writable places is, so the shared conformance runs it as the `outside` sample.
 */
export function typedEditOperations<C, Op extends { type: string }>(options: {
  id: string;
  title: string;
  label: string;
  types: readonly Op['type'][];
  apply: (content: C, op: Op) => C;
  /**
   * The kind's own problem with one open edit, against the content it applies to (the content after
   * the batch's earlier edits; for example
   * the model's shape check, or a lock the ordinary editor keeps).
   */
  check?: (edit: Op & Record<string, unknown>, content: C) => string | undefined;
  /**
   * The most edits in one proposal, counted over all its `<id>` operations together (a kind whose
   * model caps one atomic command uses it; one proposal is one command). Default: 64 per batch.
   */
  maxEdits?: number;
}): Pick<KindOperations<C>, 'declarations' | 'adapter' | 'checkRequest'> {
  const { maxEdits } = options;
  const batch = editBatchOperations<C>(
    options.id,
    options.title,
    (content, edits) => {
      // Each edit is checked against the content it applies to (after the edits before it) and
      // applied once; a batch cannot remove an item and then "replace" it as a new one (Codex on
      // #188). If the model refuses an edit, the whole proposal is refused. The command gives the
      // result computed here and nothing else, and only on the content it was computed from, so
      // package code runs once per edit (Ryo on #188).
      let current = content;
      (edits as (Op & Record<string, unknown>)[]).forEach((edit, i) => {
        const problem = !options.types.includes(edit.type)
          ? `${options.id} does not open ${edit.type}; open: ${options.types.join(', ')}`
          : options.check?.(edit, current);
        if (problem) throw new PatchError('not-writable', `edits[${i}]: ${problem}`);
        try {
          current = options.apply(current, edit);
        } catch (error) {
          throw new Error(`edits[${i}]: ${error instanceof Error ? error.message : String(error)}`);
        }
      });
      const sourceJson = canonicalJson(content);
      const resultJson = JSON.stringify(current);
      return immutableEditorCommand<C>(options.id, options.label, (given) => {
        if (given !== content && canonicalJson(given) !== sourceJson)
          throw new Error(`${options.id}: the content is not the one the edits were checked on`);
        return JSON.parse(resultJson) as C;
      });
    },
    {
      ...(options.maxEdits === undefined ? {} : { maxEdits: options.maxEdits }),
      checkEdit: (edit) =>
        edit &&
        typeof edit === 'object' &&
        !Array.isArray(edit) &&
        typeof (edit as { type?: unknown }).type === 'string'
          ? undefined
          : 'must be an object with a type',
    },
  );
  if (maxEdits === undefined) return batch;
  return {
    ...batch,
    checkRequest: (requests) => {
      let total = 0;
      for (const r of requests) {
        if (!r || typeof r !== 'object' || r.id !== options.id) continue;
        try {
          const edits = JSON.parse((r.input as { edits: string }).edits) as unknown;
          if (Array.isArray(edits)) total += edits.length;
        } catch {
          // A batch that is not JSON is refused by its own input check.
        }
      }
      return total > maxEdits
        ? [
            `one proposal may hold at most ${maxEdits} ${options.id} edits in all; it holds ${total}`,
          ]
        : [];
    },
  };
}
/**
 * A `typedEditOperations` check for "put" operations that add or replace by ID: an agent may
 * only replace an item that exists (`type` → the field holding the item and the list it is in).
 */
export function replaceOnly<C>(
  puts: Readonly<Record<string, readonly [field: string, list: (content: C) => unknown]>>,
): (edit: { type: string } & Record<string, unknown>, content: C) => string | undefined {
  return (edit, content) => {
    const put = puts[edit.type];
    if (!put) return undefined;
    const [field, list] = put;
    const id = (edit[field] as { id?: unknown } | undefined)?.id;
    const items = list(content);
    const exists =
      Array.isArray(items) && items.some((item) => (item as { id?: unknown })?.id === id);
    return exists ? undefined : `${edit.type} may only replace an existing ${field}`;
  };
}
/** A request for an `editBatchOperations` operation. */
export const editBatchRequest = (id: string, edits: unknown[]): OperationRequest => ({
  id,
  version: '1.0.0',
  input: { edits: JSON.stringify(edits) },
});

/**
 * Declarations and adapter for a kind that offers only the shared `content.patch`: its model
 * replaces the whole document after its own validation, so there is no smaller command to wrap.
 * `writable` names the places an agent may change; `checkChange` holds the model's own rules.
 */
export function patchOnlyOperations<C>(
  writable: readonly string[],
  checkChange: (before: C, after: C) => readonly string[],
): Pick<KindOperations<C>, 'declarations' | 'adapter' | 'patch' | 'checkChange'> {
  const none = 'the kind declares no operations of its own; use content.patch';
  return {
    declarations: [],
    adapter: {
      checkInput: () => [none],
      command: () => {
        throw new Error(none);
      },
    },
    patch: { writable },
    checkChange,
  };
}
/** A `content.patch` request that replaces each place after testing its old value. */
export function replaceRequest(
  changes: readonly { path: string; before: unknown; after: unknown }[],
): OperationRequest {
  return {
    id: CONTENT_PATCH.id,
    version: CONTENT_PATCH.version,
    input: {
      ops: changes.flatMap((c) => [
        { op: 'test', path: c.path, value: JSON.stringify(c.before) },
        { op: 'replace', path: c.path, value: JSON.stringify(c.after) },
      ]),
    },
  };
}
