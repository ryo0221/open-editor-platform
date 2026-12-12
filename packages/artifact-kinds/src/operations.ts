// Operations on an Artifact kind for external tools (docs/agent-operations-design.md, stage O1).
// Built-in kinds declare operations in the same shape as the `operations@0-draft` add-on; every
// kind also accepts the shared `content.patch`. A Host server checks a list of operations here,
// applies them to a copy and gets the result and a review. Nothing here saves, adopts or runs AI.
import { canonicalJson } from '@editor-platform/artifact-core';
import {
  previewProposedCommands,
  reviewProposedCommands,
  transaction,
  type EditorCommand,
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
import {
  OPERATION_LIMITS,
  operationDeclarationProblems,
  operationInputProblems,
} from '@editor-platform/extension-runtime/operations';

/** What a kind declares: data the Host can read, and package code that builds commands. */
export interface KindOperations<C> {
  declarations: readonly OperationDeclaration[];
  adapter: OperationsAdapter<C>;
}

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
  const problems = operationDeclarationProblems({ version: OPERATIONS_ADDON, declarations });
  if (declarations.some((d) => d.id === CONTENT_PATCH.id))
    problems.push(`${CONTENT_PATCH.id} is shared by every kind and cannot be declared`);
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
      if (JSON.stringify(value).match(/"data:[^"]*;base64,/i))
        out.push(`${at}: data URLs are not accepted`);
    }
    if (op.op === 'test') tested.add(op.path as string);
    const changed = op.op === 'move' ? [op.from as string, op.path as string] : [op.path as string];
    for (const place of op.op === 'add' || op.op === 'copy' ? [] : changed)
      if (op.op !== 'test' && !tested.has(place))
        out.push(`${at}: ${String(op.op)} ${place} needs a test of its old value first`);
  });
  return out;
}

/** Apply `content.patch` to a copy (throws PatchError). */
export function applyContentPatch<C>(content: C, input: { ops: PatchOp[] }): C {
  let doc = clone(content);
  for (const op of input.ops) {
    switch (op.op) {
      case 'test':
        if (!sameJson(get(doc, op.path), JSON.parse(op.value!)))
          throw new PatchError('stale-value', `${op.path} is not the tested value`);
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
  return Object.freeze([...(operations?.declarations ?? []), CONTENT_PATCH]);
}

export interface PrepareKind<C> {
  kind: string;
  validate(content: unknown): boolean;
  operations?: KindOperations<C>;
}
export type PrepareResult<C> =
  | Readonly<{
      status: 'ready';
      command: EditorCommand<C>;
      result: C;
      review: ProposalReview<C>;
    }>
  | Readonly<{ status: 'refused'; reason: PrepareRefusal; message: string; index?: number }>;

/**
 * Check a list of operations against a kind, apply them to a copy as one transaction and review
 * the result. Inputs are checked against the declaration (data) before any package code runs.
 */
export function prepareOperations<C>(
  kind: PrepareKind<C> | undefined,
  current: { content: C; base: ProposalReviewBase },
  request: Readonly<{ id: string; summary: string; operations: readonly OperationRequest[] }>,
  diff?: ProposalDiffAdapter<C>,
): PrepareResult<C> {
  const refuse = (reason: PrepareRefusal, message: string, index?: number) =>
    Object.freeze({
      status: 'refused' as const,
      reason,
      message,
      ...(index === undefined ? {} : { index }),
    });
  if (!kind) return refuse('unknown-kind', 'unknown kind');
  const list = request.operations;
  if (!Array.isArray(list) || !list.length) return refuse('invalid-input', 'no operations');
  if (list.length > PREPARE_LIMITS.operations)
    return refuse('too-many', `at most ${PREPARE_LIMITS.operations} operations`);
  const declarations = declarationsOf(kind.operations as KindOperations<unknown> | undefined);
  const commands: EditorCommand<C>[] = [];
  let working = current.content;
  for (let i = 0; i < list.length; i++) {
    const r = list[i];
    const problems = plain(r)
      ? operationInputProblems(declarations, r as unknown as OperationRequest, r.input)
      : ['operation must be { id, version, input }'];
    if (!problems.length && r.id === CONTENT_PATCH.id)
      problems.push(...contentPatchProblems(r.input));
    if (problems.length) return refuse('invalid-input', problems[0], i);
    let command: EditorCommand<C>;
    try {
      if (r.id === CONTENT_PATCH.id) {
        const input = r.input as { ops: PatchOp[] };
        // Check now so the reason is precise; the command re-checks the same tests on apply.
        applyContentPatch(working, input);
        command = {
          type: 'content.patch',
          label: 'Change content',
          reads: { content: ['*'] },
          apply: (content) => applyContentPatch(content, input),
        };
      } else {
        const adapter = kind.operations!.adapter;
        const checked = adapter.checkInput(r.id, r.input, working);
        if (checked.length) return refuse('invalid-input', checked[0], i);
        command = adapter.command(r.id, r.input, working);
      }
      working = command.apply(working);
    } catch (e) {
      if (e instanceof PatchError) return refuse(e.reason, e.message, i);
      return refuse('command-failed', (e as Error)?.message ?? String(e), i);
    }
    if (!kind.validate(working))
      return refuse(
        'invalid-content',
        `the result of operation ${i} is not valid ${kind.kind} content`,
        i,
      );
    commands.push(command);
  }
  const command = transaction<C>(request.summary || 'External operations', commands);
  const proposal: ProposedCommands<C> = {
    id: request.id,
    summary: request.summary,
    commands: [command],
    ...(current.base.revision === undefined ? {} : { baseLocalRevision: current.base.revision }),
  } as ProposedCommands<C>;
  const preview = previewProposedCommands(current.content, proposal);
  if (!kind.validate(preview.content))
    return refuse('invalid-content', `the result is not valid ${kind.kind} content`);
  const review = reviewProposedCommands(current, proposal, diff);
  return Object.freeze({ status: 'ready' as const, command, result: preview.content, review });
}

export { OPERATION_LIMITS };
