import { describe, expect, it, vi } from 'vitest';
import { contentHash } from '@editor-platform/artifact-core';
import type { OperationsAdapter } from '@editor-platform/extension-contract';
import { EditorSession, transaction, type ProposalDiffAdapter } from '@editor-platform/editor-core';
import { createKindRegistry, defineKind, registerKind, type KindDefinition } from './index';
import {
  CONTENT_PATCH,
  applyContentPatch,
  editBatchRequest,
  replaceOnly,
  typedEditOperations,
  changedPlaces,
  contentPatchProblems,
  matchesPrepared,
  operationConformanceProblems,
  kindConformanceProblems,
  kindConformanceReport,
  operationConformanceReport,
  reviewDiffOf,
  prepareOperations,
  recheckPrepared,
  writableAt,
  type OperationRequest,
  type PrepareKind,
} from './operations';

const RULES = [
  'prepared',
  'source-unchanged',
  'outside-refused',
  'atomic',
  'identical',
  'diff',
  'recheck',
  'contract-change',
  'undo',
] as const;

interface Board {
  title: string;
  notes: { id: string; text: string }[];
  shapes?: { id: string; size: number }[];
}
const isBoard = (v: unknown): v is Board =>
  !!v &&
  typeof v === 'object' &&
  typeof (v as Board).title === 'string' &&
  Array.isArray((v as Board).notes) &&
  (v as Board).notes.every((n) => !!n && typeof n.id === 'string' && typeof n.text === 'string');

const addNote = {
  id: 'note.add',
  version: '1.0.0',
  title: 'Add a note',
  inputSchema: {
    type: 'object' as const,
    additionalProperties: false as const,
    required: ['id', 'text'],
    properties: {
      id: { type: 'string' as const, maxLength: 64 },
      text: { type: 'string' as const, maxLength: 2000 },
    },
  },
};
const board = defineKind<Board>({
  kind: 'board',
  area: 'office',
  label: 'Board',
  icon: '▦',
  description: 'Notes on a board',
  creatable: true,
  create: () => ({ name: 'Board', content: { title: '', notes: [] } }),
  validate: isBoard,
  operations: {
    declarations: [addNote],
    adapter: {
      checkInput: (_op, input, content) =>
        content.notes.some((n) => n.id === (input as { id: string }).id)
          ? ['note id is taken']
          : [],
      command: (_op, input) => ({
        type: 'note.add',
        label: 'Add note',
        apply: (c: Board) => ({
          ...c,
          notes: [...c.notes, { ...(input as { id: string; text: string }) }],
        }),
      }),
    },
    // content.patch may change titles and note texts, and the size of an existing shape only
    patch: { writable: ['/title', '/notes/*/text', '/shapes/*/size'] },
    // No new shapes by any operation (like "no new geometry" for CAD)
    checkChange: (before, after) =>
      (after.shapes ?? []).length > (before.shapes ?? []).length ? ['no new shapes'] : [],
    conformance: {
      content: () => ({
        title: '計画',
        notes: [{ id: 'n1', text: '最初' }],
        shapes: [{ id: 's1', size: 10 }],
      }),
      operations: [{ id: 'note.add', version: '1.0.0', input: { id: 'n2', text: 'x' } }],
      outside: [
        {
          id: 'content.patch',
          version: '1.0.0',
          input: { ops: [{ op: 'add', path: '/notes/-', value: '{"id":"x","text":"x"}' }] },
        },
      ],
    },
  },
});
const noPatch = defineKind<Board>({
  ...board,
  kind: 'nopatch',
  operations: {
    declarations: [addNote],
    adapter: board.operations!.adapter,
    conformance: board.operations!.conformance,
  },
});
const registry = createKindRegistry([registerKind(board), registerKind(noPatch)]);
const content: Board = {
  title: '計画',
  notes: [{ id: 'n1', text: '最初' }],
  shapes: [{ id: 's1', size: 10 }],
};
const PLATFORM = 'oep@test';
// The board's domain diff (notes added or changed) and a sample outside its writable places
const boardDiff: ProposalDiffAdapter<Board> = {
  domain: 'board',
  has: (c, id) => c.notes.some((n) => n.id === id),
  diff: (before, after) => ({
    changes: after.notes
      .filter((n) => before.notes.find((b) => b.id === n.id)?.text !== n.text)
      .map((n) => ({
        domain: 'board',
        kind: 'added' as const,
        elementId: n.id,
        property: 'text',
        after: n.text,
      })),
    view: [],
    fallback: [],
  }),
};
const baseOf = async (c: Board) => ({
  artifactId: 'a1',
  versionId: 'v1',
  contentHash: await contentHash(c),
});
const OUTSIDE = [
  {
    id: 'content.patch',
    version: '1.0.0',
    input: { ops: [{ op: 'add', path: '/notes/-', value: '{"id":"x","text":"x"}' }] },
  },
];
const run = async (
  kind: string,
  operations: OperationRequest[],
  diff?: ProposalDiffAdapter<Board>,
) =>
  prepareOperations(
    registry.get(kind) as PrepareKind<Board> | undefined,
    { content, base: await baseOf(content) },
    { id: 'p1', summary: '直す', operations, platform: PLATFORM },
    diff,
  );
const patch = (ops: unknown[]): OperationRequest => ({
  id: 'content.patch',
  version: '1.0.0',
  input: { ops },
});
const note = (id: string, text = 'x'): OperationRequest => ({
  id: 'note.add',
  version: '1.0.0',
  input: { id, text },
});

describe('agent-operations-design K1・K2・K5（O1）', () => {
  it('K1 a kind lists its own operations; content.patch only when it says where patches may write', () => {
    expect(registry.operationsOf('board').map((d) => d.id)).toEqual(['note.add', 'content.patch']);
    expect(registry.operationsOf('nopatch').map((d) => d.id)).toEqual(['note.add']);
    expect(registry.operationsOf('nothing')).toEqual([]);
  });

  it('K1 declarations are checked like an Extension manifest and frozen all the way down', () => {
    const bad = (operations: KindDefinition<Board>['operations']) => () =>
      registerKind({ ...board, operations });
    expect(bad({ ...board.operations!, declarations: [{ ...addNote, id: 'Bad Id' }] })).toThrow(
      /invalid id/,
    );
    expect(bad({ ...board.operations!, declarations: [CONTENT_PATCH] })).toThrow(
      /shared by every kind/,
    );
    expect(bad({ ...board.operations!, patch: { writable: ['title'] } })).toThrow(
      /invalid pattern/,
    );
    const listed = registry.operationsOf('board');
    expect(Object.isFrozen(listed[0].inputSchema)).toBe(true);
    expect(() => {
      (listed[0] as { title: string }).title = 'changed';
    }).toThrow();
    expect(registry.get('board')!.operations!.declarations[0].title).toBe('Add a note');
  });

  it('K2 writable patterns: * is one segment, /** any depth; changed places are found by comparing', () => {
    expect(writableAt(['/notes/*/text'], '/notes/3/text')).toBe(true);
    expect(writableAt(['/notes/*/text'], '/notes/3/id')).toBe(false);
    expect(writableAt(['/meta/**'], '/meta/a/b')).toBe(true);
    expect(changedPlaces({ a: [1, 2], b: 1 }, { a: [1, 3, 4], b: 1 })).toEqual(['/a/1', '/a/2']);
    // A removed or added null is a change, not "null both times"
    expect(changedPlaces({ t: 'a', p: null }, { t: 'b' })).toEqual(['/p', '/t']);
    expect(changedPlaces([1], [1, null])).toEqual(['/1']);
  });

  it('K5 a declared operation is checked by schema and package, applied to a frozen copy and bound to a record', async () => {
    const ok = await run('board', [note('n2', '次')]);
    expect(ok.status).toBe('ready');
    if (ok.status !== 'ready') return;
    expect(ok.result.notes.map((n) => n.id)).toEqual(['n1', 'n2']);
    expect(content.notes).toHaveLength(1);
    expect(ok.record).toMatchObject({
      schemaVersion: 1,
      contract: 'agent-operations@1',
      platform: PLATFORM,
      kind: 'board',
      base: { artifactId: 'a1', versionId: 'v1', contentHash: await contentHash(content) },
      operations: [{ id: 'note.add', version: '1.0.0', input: { id: 'n2', text: '次' } }],
      resultHash: await contentHash(ok.result),
    });
    // Without a domain diff adapter the proposal is still ready; the review says so
    expect(ok.review.status).toBe('no-diff-adapter');
    expect(await run('board', [note('n1')])).toMatchObject({
      status: 'refused',
      reason: 'invalid-input',
      message: 'note id is taken',
      index: 0,
    });
    expect(await run('board', [{ ...note('n3'), version: '2.0.0' }])).toMatchObject({
      reason: 'invalid-input',
    });
    expect(
      await run('nopatch', [patch([{ op: 'test', path: '/title', value: '"計画"' }])]),
    ).toMatchObject({ reason: 'invalid-input' });
    expect(await run('nothing', [note('n3')])).toMatchObject({ reason: 'unknown-kind' });
  });

  it('P1 content.patch cannot change places the kind does not open, and the kind limits every operation', async () => {
    const ok = await run('board', [
      patch([
        { op: 'test', path: '/notes/0/text', value: '"最初"' },
        { op: 'replace', path: '/notes/0/text', value: '"直した"' },
        { op: 'test', path: '/shapes/0/size', value: '10' },
        { op: 'replace', path: '/shapes/0/size', value: '12' },
      ]),
    ]);
    expect(ok.status).toBe('ready');
    // A new note (a whole object) is outside the writable places
    expect(
      await run('board', [
        patch([{ op: 'add', path: '/notes/-', value: '{"id":"n2","text":"t"}' }]),
      ]),
    ).toMatchObject({
      reason: 'not-writable',
      message: 'content.patch may not change /notes/1 in board',
    });
    expect(
      await run('board', [
        patch([
          { op: 'test', path: '/notes/0/id', value: '"n1"' },
          { op: 'replace', path: '/notes/0/id', value: '"n9"' },
        ]),
      ]),
    ).toMatchObject({ reason: 'not-writable' });
    // checkChange applies to declared operations too
    const shapeKind = {
      ...registry.get('board')!,
      operations: {
        ...board.operations!,
        declarations: [{ ...addNote, id: 'shape.add' }],
        adapter: {
          checkInput: () => [],
          command: () => ({
            type: 'shape.add',
            label: 'Add shape',
            apply: (c: Board) => ({ ...c, shapes: [...(c.shapes ?? []), { id: 's2', size: 1 }] }),
          }),
        },
      },
    } as unknown as PrepareKind<Board>;
    const refused = await prepareOperations(
      shapeKind,
      { content, base: await baseOf(content) },
      {
        id: 'p',
        summary: '',
        platform: PLATFORM,
        operations: [{ id: 'shape.add', version: '1.0.0', input: { id: 's2', text: 'x' } }],
      },
    );
    expect(refused).toMatchObject({ reason: 'not-writable', message: 'no new shapes' });
  });

  it('a kind may offer content.patch alone; move needs a test of the destination only when it overwrites', () => {
    const only = registerKind({
      ...board,
      kind: 'patch-only',
      operations: { ...board.operations!, declarations: [] },
    });
    expect(
      createKindRegistry([only])
        .operationsOf('patch-only')
        .map((d) => d.id),
    ).toEqual(['content.patch']);
    expect(
      contentPatchProblems({
        ops: [
          { op: 'test', path: '/a', value: '1' },
          { op: 'move', from: '/a', path: '/b' },
        ],
      }),
    ).toEqual([]);
    expect(
      applyContentPatch(
        { a: 1 },
        {
          ops: [
            { op: 'test', path: '/a', value: '1' },
            { op: 'move', from: '/a', path: '/b' },
          ],
        },
      ),
    ).toEqual({ b: 1 });
    expect(() =>
      applyContentPatch(
        { a: 1, b: 2 },
        {
          ops: [
            { op: 'test', path: '/a', value: '1' },
            { op: 'move', from: '/a', path: '/b' },
          ],
        },
      ),
    ).toThrow(/not tested/);
  });

  it('P2 content.patch states the old value of every place it changes, including add onto an existing member', async () => {
    expect(
      contentPatchProblems({ ops: [{ op: 'replace', path: '/title', value: '"x"' }] }),
    ).toEqual(['ops[0]: replace /title needs a test of its old value first']);
    expect(
      contentPatchProblems({
        ops: [{ op: 'add', path: '/x', value: '"data:image/png;base64,AAAA"' }],
      })[0],
    ).toMatch(/data URLs/);
    // A test may state an existing data URL (to remove an image), and a test of the place above covers it
    expect(
      contentPatchProblems({
        ops: [
          { op: 'test', path: '/img', value: '"data:image/png;base64,AA=="' },
          { op: 'remove', path: '/img' },
          { op: 'test', path: '/notes/0', value: '{"id":"n1","text":"最初"}' },
          { op: 'replace', path: '/notes/0/text', value: '"x"' },
        ],
      }),
    ).toEqual([]);
    expect(
      await run('board', [patch([{ op: 'add', path: '/title', value: '"上書き"' }])]),
    ).toMatchObject({ reason: 'stale-value' });
    expect(
      await run('board', [
        patch([
          { op: 'test', path: '/title', value: '"別"' },
          { op: 'replace', path: '/title', value: '"x"' },
        ]),
      ]),
    ).toMatchObject({ reason: 'stale-value', index: 0 });
    expect(
      await run('board', [
        patch([
          { op: 'test', path: '/title', value: '"計画"' },
          { op: 'replace', path: '/title', value: '3' },
        ]),
      ]),
    ).toMatchObject({ reason: 'invalid-content' });
    expect(
      await run('board', [patch([{ op: 'add', path: '/__proto__', value: '{}' }])]),
    ).toMatchObject({ reason: 'missing-target' });
  });

  describe('P1 whole-proposal checks', () => {
    const setup = (checkRequest: (list: readonly OperationRequest[]) => readonly string[]) => {
      const adapter = board.operations!.adapter;
      const checkInput = vi.fn(adapter.checkInput);
      const command = vi.fn(adapter.command);
      const kind = registerKind({
        ...board,
        operations: { ...board.operations!, checkRequest, adapter: { checkInput, command } },
      }) as PrepareKind<Board>;
      const prepare = async (operations: OperationRequest[]) =>
        prepareOperations(
          kind,
          { content, base: await baseOf(content) },
          { id: 'p', summary: '', platform: PLATFORM, operations },
        );
      return { prepare, checkInput, command };
    };

    it('rejects a malformed later input before calling any package hook', async () => {
      const checkRequest = vi.fn(() => []);
      const { prepare, checkInput, command } = setup(checkRequest);
      for (const invalid of [
        note('n3', 'x'.repeat(21000)),
        patch([{ op: 'replace', path: '/title', value: '"new"' }]),
      ]) {
        expect(await prepare([note('n2'), invalid])).toMatchObject({
          status: 'refused',
          reason: 'invalid-input',
          index: 1,
        });
      }
      expect(checkRequest).not.toHaveBeenCalled();
      expect(checkInput).not.toHaveBeenCalled();
      expect(command).not.toHaveBeenCalled();
    });

    it('checks, executes and records one deeply frozen copy, leaving caller data mutable', async () => {
      const ops = [note('n2')];
      const check = vi.fn((_list: readonly OperationRequest[]) => []);
      const { prepare, checkInput, command } = setup(check);
      const result = await prepare(ops);
      if (result.status !== 'ready') throw Error(result.message);
      expect(check).toHaveBeenCalledTimes(1);
      const [seen] = check.mock.calls[0];
      expect(seen).not.toBe(ops);
      expect(seen[0]).not.toBe(ops[0]);
      expect(seen[0].input).not.toBe(ops[0].input);
      for (const value of [seen, seen[0], seen[0].input]) expect(Object.isFrozen(value)).toBe(true);
      for (const value of [ops, ops[0], ops[0].input]) expect(Object.isFrozen(value)).toBe(false);
      expect(checkInput.mock.calls[0][1]).toBe(seen[0].input);
      expect(command.mock.calls[0][1]).toBe(seen[0].input);
      expect(result.record.operations).toBe(seen);
    });

    it('refuses a mutating check before any command and preserves the original request', async () => {
      const ops = [note('n2')];
      const { prepare, command } = setup((list) => {
        (list[0].input as { text: string }).text = 'changed';
        return [];
      });
      expect(await prepare(ops)).toMatchObject({ status: 'refused', reason: 'command-failed' });
      expect(ops).toEqual([note('n2')]);
      expect(command).not.toHaveBeenCalled();
    });

    it('stops before the first command when the whole proposal exceeds its limit', async () => {
      const { prepare, checkInput, command } = setup((list) =>
        list.length > 1 ? ['too many'] : [],
      );
      expect(await prepare([note('n2'), note('n3')])).toMatchObject({
        status: 'refused',
        reason: 'invalid-input',
        message: 'too many',
      });
      expect(checkInput).not.toHaveBeenCalled();
      expect(command).not.toHaveBeenCalled();
    });
  });

  it('P1 the Host content is never changed: package code sees frozen values, and a mutating adapter is refused', async () => {
    const mutating = {
      ...registry.get('board')!,
      operations: {
        ...board.operations!,
        adapter: {
          checkInput: () => [],
          command: () => ({
            type: 'm',
            label: 'mutate',
            apply: (c: Board) => {
              c.notes.push({ id: 'bad', text: '' });
              return c;
            },
          }),
        },
      },
    } as unknown as PrepareKind<Board>;
    const before = JSON.stringify(content);
    const r = await prepareOperations(
      mutating,
      { content, base: await baseOf(content) },
      { id: 'p', summary: '', platform: PLATFORM, operations: [note('n9')] },
    );
    expect(r).toMatchObject({ status: 'refused', reason: 'command-failed', index: 0 });
    expect(JSON.stringify(content)).toBe(before);
    // A later refusal keeps nothing
    expect(
      await run('board', [
        note('n2'),
        patch([
          { op: 'test', path: '/notes/1/text', value: '"違う"' },
          { op: 'replace', path: '/notes/1/text', value: '"y"' },
        ]),
      ]),
    ).toMatchObject({ reason: 'stale-value', index: 1 });
    // The shared conformance check every kind's tests call
    expect(
      await operationConformanceProblems(
        registry.get('board') as PrepareKind<Board>,
        content,
        [note('n2')],
        { outside: OUTSIDE, diff: boardDiff },
      ),
    ).toEqual([]);
    const problems = await operationConformanceProblems(mutating, content, [note('n2')], {
      outside: OUTSIDE,
      diff: boardDiff,
    });
    expect(problems[0]).toMatch(/^the sample was refused/);
    expect(problems).not.toContain('preparing changed the source content');
  });

  it('P1 the base hash must match the content, and recheck before adoption finds changed sources, contracts and tampering', async () => {
    const kind = registry.get('board') as PrepareKind<Board>;
    const wrong = await prepareOperations(
      kind,
      { content, base: { artifactId: 'a1', contentHash: 'x' } },
      { id: 'p', summary: '', platform: PLATFORM, operations: [note('n2')] },
    );
    expect(wrong).toMatchObject({ reason: 'stale-value' });
    const ok = await run('board', [note('n2')]);
    if (ok.status !== 'ready') throw new Error(ok.message);
    const current = { content, base: await baseOf(content) };
    expect(await recheckPrepared(kind, ok.record, current, PLATFORM)).toMatchObject({ ok: true });
    const edited: Board = { ...content, title: '変えた' };
    expect(
      await recheckPrepared(
        kind,
        ok.record,
        { content: edited, base: await baseOf(edited) },
        PLATFORM,
      ),
    ).toMatchObject({ ok: false, reason: 'stale-source' });
    expect(await recheckPrepared(kind, ok.record, current, 'oep@other')).toMatchObject({
      ok: false,
      reason: 'contract-changed',
    });
    const changedKind = {
      ...kind,
      operations: { ...kind.operations!, declarations: [{ ...addNote, version: '1.1.0' }] },
    } as PrepareKind<Board>;
    expect(await recheckPrepared(changedKind, ok.record, current, PLATFORM)).toMatchObject({
      ok: false,
      reason: 'contract-changed',
    });
    const forged = { ...ok.record, resultHash: 'forged' };
    expect(await recheckPrepared(kind, forged, current, PLATFORM)).toMatchObject({
      ok: false,
      reason: 'tampered',
    });
  });

  it('P1 package code runs once: the checked result, record, reviewed diff and adopted content are the same', async () => {
    let calls = 0;
    // A non-deterministic operation (a new random text each time it runs)
    const random = {
      ...registry.get('board')!,
      operations: {
        ...board.operations!,
        adapter: {
          checkInput: () => [],
          command: () => ({
            type: 'r',
            label: 'random',
            apply: (c: Board) => ({
              ...c,
              notes: [...c.notes, { id: `r${++calls}`, text: String(Math.random()) }],
            }),
          }),
        },
      },
    } as unknown as PrepareKind<Board>;
    const diff: ProposalDiffAdapter<Board> = {
      domain: 'board',
      has: () => true,
      diff: (_before, after) => ({
        changes: [
          {
            domain: 'board',
            kind: 'added' as const,
            elementId: after.notes[after.notes.length - 1].id,
            property: 'text',
            after: after.notes[after.notes.length - 1].text,
          },
        ],
        view: [],
        fallback: [],
      }),
    };
    const ok = await prepareOperations(
      random,
      { content, base: await baseOf(content) },
      { id: 'p', summary: '', platform: PLATFORM, operations: [note('n9')] },
      diff,
    );
    if (ok.status !== 'ready') throw new Error(ok.message);
    expect(calls).toBe(1);
    expect(ok.review.status).toBe('diff');
    if (ok.review.review.status !== 'ready') throw new Error('no diff');
    const adopted = ok.command.apply(JSON.parse(JSON.stringify(content)) as Board);
    expect(calls).toBe(1);
    expect(await matchesPrepared(ok.record, ok.result)).toBe(true);
    expect(await matchesPrepared(ok.record, ok.review.review.preview.content)).toBe(true);
    expect(await matchesPrepared(ok.record, adopted)).toBe(true);
    expect(await matchesPrepared(ok.record, content)).toBe(false);
    // The command only applies to the version it was prepared from
    expect(() => ok.command.apply({ ...content, title: '別の版' })).toThrow(/prepared from/);
    // Re-running the random operation gives another result: the old proposal is not adopted
    expect(
      await recheckPrepared(
        random,
        ok.record,
        { content, base: await baseOf(content) },
        PLATFORM,
        diff,
      ),
    ).toMatchObject({ ok: false, reason: 'result-changed' });
  });

  it('P1 recheck before adoption runs the same checks as preparing, with the same diff adapter', async () => {
    const kind = registry.get('board') as PrepareKind<Board>;
    const reads = {
      ...kind,
      operations: {
        ...kind.operations!,
        adapter: {
          ...kind.operations!.adapter,
          command: (id: string, input: unknown, c: Board) => ({
            ...kind.operations!.adapter.command(id, input, c),
            reads: { content: ['n1'] },
          }),
        },
      },
    } as PrepareKind<Board>;
    const current = { content, base: await baseOf(content) };
    const ok = await prepareOperations(
      reads,
      current,
      { id: 'p', summary: '', platform: PLATFORM, operations: [note('n2')] },
      boardDiff,
    );
    if (ok.status !== 'ready') throw new Error(ok.message);
    expect(ok.record.reviewDomain).toBe('board');
    expect(await recheckPrepared(reads, ok.record, current, PLATFORM, boardDiff)).toMatchObject({
      ok: true,
    });
    // Without the adapter (or with another domain) the read checks would not be the same
    expect(await recheckPrepared(reads, ok.record, current, PLATFORM)).toMatchObject({
      ok: false,
      reason: 'contract-changed',
    });
    // The adapter's read check runs again: an ID it no longer finds stops adoption
    const lost: ProposalDiffAdapter<Board> = { ...boardDiff, has: (_c, id) => id !== 'n1' };
    expect(await recheckPrepared(reads, ok.record, current, PLATFORM, lost)).toMatchObject({
      ok: false,
      reason: 'result-changed',
      message: 'operation 0 reads missing n1',
    });
  });

  it('P2 the record binds the places content.patch may write, and the shared conformance check covers all six rules', async () => {
    const kind = registry.get('board') as PrepareKind<Board>;
    const ok = await run('board', [note('n2')]);
    if (ok.status !== 'ready') throw new Error(ok.message);
    const wider = {
      ...kind,
      operations: { ...kind.operations!, patch: { writable: ['/title', '/notes/**'] } },
    } as PrepareKind<Board>;
    expect(
      await recheckPrepared(wider, ok.record, { content, base: await baseOf(content) }, PLATFORM),
    ).toMatchObject({ ok: false, reason: 'contract-changed' });
    const samples = { outside: OUTSIDE, diff: boardDiff };
    expect(await operationConformanceProblems(kind, content, [note('n2')], samples)).toEqual([]);
    // A kind that let the outside change through would fail the check
    expect(await operationConformanceProblems(wider, content, [note('n2')], samples)).toContain(
      'a change outside the writable places was not refused',
    );
    // Both samples are required; leaving one out needs a stated reason
    expect(
      await operationConformanceProblems(kind, content, [note('n2')], {
        outside: [],
        diff: { exempt: '' },
      }),
    ).toEqual([
      'no outside sample and no reason it is exempt',
      'no diff adapter and no reason it is exempt',
    ]);
    expect(
      await operationConformanceProblems(kind, content, [note('n2')], {
        outside: OUTSIDE,
        diff: { exempt: 'board has no domain diff yet (O2 adds the structural diff)' },
      }),
    ).toEqual([]);
    // A diff adapter that cannot review the sample is reported
    const blind: ProposalDiffAdapter<Board> = { ...boardDiff, has: () => false };
    const reads = {
      ...kind,
      operations: {
        ...kind.operations!,
        adapter: {
          ...kind.operations!.adapter,
          command: (id: string, input: unknown, c: Board) => ({
            ...kind.operations!.adapter.command(id, input, c),
            reads: { content: ['n1'] },
          }),
        },
      },
    } as PrepareKind<Board>;
    // A transaction that creates a note and then reads it is checked step by step
    const createThenEdit = {
      ...kind,
      operations: {
        ...kind.operations!,
        adapter: {
          ...kind.operations!.adapter,
          command: (id: string, input: unknown, c: Board) =>
            transaction<Board>('add then edit', [
              kind.operations!.adapter.command(id, input, c),
              {
                type: 'edit',
                label: 'edit',
                reads: { content: [(input as { id: string }).id] },
                apply: (b: Board) => ({
                  ...b,
                  notes: b.notes.map((n) =>
                    n.id === (input as { id: string }).id ? { ...n, text: `${n.text}!` } : n,
                  ),
                }),
              },
            ]),
        },
      },
    } as PrepareKind<Board>;
    expect(
      await operationConformanceProblems(createThenEdit, content, [note('n2')], samples),
    ).toEqual([]);
    expect(
      (
        await operationConformanceProblems(reads, content, [note('n2')], {
          outside: OUTSIDE,
          diff: blind,
        })
      )[0],
    ).toMatch(/^the sample was refused|^the domain diff did not review/);
  });

  it('O5a atomic requires a refusal after the sample ran, never a preflight rejection', async () => {
    const kind = registry.get('board') as PrepareKind<Board>;
    const limited = {
      ...kind,
      operations: {
        ...kind.operations!,
        checkRequest: (list: readonly OperationRequest[]) =>
          list.length > 1 ? ['only one operation'] : [],
      },
    };
    const blocked = await kindConformanceReport(limited);
    expect(blocked?.rules).toMatchObject({ prepared: 'pass', atomic: 'not-run' });
    expect(blocked?.problems).toContain('atomic: the final command did not run');

    // The first command must actually reach the next step in the failing proposal.
    let verifying = false;
    let changed = false;
    const report = await kindConformanceReport({
      ...kind,
      operations: {
        ...kind.operations!,
        checkRequest: (list) => {
          verifying = list.length === 2;
          return [];
        },
        checkChange: (before, after) => {
          if (verifying && after.notes.length === before.notes.length + 1) changed = true;
          return [];
        },
      },
    });
    expect(changed).toBe(true);
    expect(report?.rules.atomic).toBe('pass');
    expect(report?.problems).toEqual([]);
  });

  it('O3 declaring operations needs conformance samples; Hosts review with the kind diff or the structural diff', async () => {
    const { conformance: _c, ...without } = board.operations!;
    expect(() => registerKind({ ...board, kind: 'bare', operations: without })).toThrow(
      'conformance samples (content, operations, outside) are required',
    );
    const kind = registry.get('board') as PrepareKind<Board>;
    // No review diff declared: the shared structural diff
    expect(reviewDiffOf(kind).domain).toBe('structure');
    expect(await kindConformanceProblems(kind)).toEqual([]);
    const withReview = registerKind({
      ...board,
      kind: 'reviewed',
      operations: { ...board.operations!, review: boardDiff },
    }) as PrepareKind<Board>;
    expect(reviewDiffOf(withReview)).toBe(boardDiff);
    expect(await kindConformanceProblems(withReview)).toEqual([]);
    // A sample the kind refuses fails the check
    const broken = registerKind({
      ...board,
      kind: 'broken',
      operations: {
        ...board.operations!,
        conformance: { ...board.operations!.conformance!, operations: [note('n1')] },
      },
    }) as PrepareKind<Board>;
    expect((await kindConformanceProblems(broken))[0]).toMatch(/^the sample was refused/);
    // The report says rule by rule what ran: a refused sample runs nothing after preparing
    const good = await kindConformanceReport(withReview);
    expect(good?.rules).toEqual(Object.fromEntries(RULES.map((r) => [r, 'pass'])));
    const bad = await kindConformanceReport(broken);
    expect(bad?.rules.prepared).toBe('fail');
    // Only rules that do not need the prepared sample ran; nothing after preparing counts as passed
    expect(
      Object.entries(bad!.rules)
        .filter(([, v]) => v === 'pass')
        .map(([k]) => k),
    ).toEqual(['source-unchanged', 'outside-refused']);
    expect(bad?.rules).toMatchObject({
      atomic: 'not-run',
      identical: 'not-run',
      recheck: 'not-run',
      undo: 'not-run',
    });
    // A sample that builds no operations from its content is a failure, never a pass
    const empty = registerKind({
      ...board,
      kind: 'empty',
      operations: {
        ...board.operations!,
        conformance: { ...board.operations!.conformance!, operationsFor: () => [] },
      },
    }) as PrepareKind<Board>;
    const none = await kindConformanceReport(empty);
    expect(none?.problems).toEqual(['the conformance sample has no operations']);
    expect(none?.rules).toMatchObject({ prepared: 'fail', undo: 'not-run', identical: 'not-run' });
    // A stated exemption is shown as exempt, not as passed
    const exempt = await operationConformanceReport(
      withReview,
      board.operations!.conformance!.content(),
      [note('n2')],
      {
        outside: { exempt: 'no content.patch' },
        diff: boardDiff,
      },
    );
    expect(exempt.rules['outside-refused']).toBe('exempt');
    expect(exempt.outsideExempt).toBe('no content.patch');
    // A kind with no samples has no report
    const { conformance: _, ...withoutSamples } = board.operations!;
    expect(
      await kindConformanceReport({
        ...withReview,
        operations: withoutSamples,
      } as PrepareKind<Board>),
    ).toBeUndefined();
  });

  it('P2 with a diff adapter the review is a diff; a proposal that changes nothing is refused', async () => {
    const diff: ProposalDiffAdapter<Board> = {
      domain: 'board',
      has: (c, id) => c.notes.some((n) => n.id === id),
      diff: (before, after) => ({
        changes: after.notes
          .filter((n) => !before.notes.some((b) => b.id === n.id))
          .map((n) => ({
            domain: 'board',
            kind: 'added' as const,
            elementId: n.id,
            property: 'text',
            after: n.text,
          })),
        view: [],
        fallback: [],
      }),
    };
    const ok = await run('board', [note('n2', '次'), note('n3', 'その次')], diff);
    if (ok.status !== 'ready') throw new Error(ok.message);
    expect(ok.command.apply(content).notes.map((n) => n.id)).toEqual(['n1', 'n2', 'n3']);
    expect(ok.review.status).toBe('diff');
    expect(
      await run('board', [patch([{ op: 'test', path: '/title', value: '"計画"' }])]),
    ).toMatchObject({ reason: 'no-change' });
    expect(
      await run(
        'board',
        Array.from({ length: 101 }, (_, i) => note(`m${i}`)),
      ),
    ).toMatchObject({ reason: 'too-many' });
  });
});

describe('agent-operations-design O4: typedEditOperations runs and checks each edit once', () => {
  type Op =
    | { type: 'rename'; id: string; text: string }
    | { type: 'remove'; id: string }
    | { type: 'put'; note: { id: string; text: string } }
    | { type: 'fail' };
  const make = () => {
    const calls: string[] = [];
    const checks: string[] = [];
    const apply = (c: Board, op: Op): Board => {
      calls.push(op.type);
      if (op.type === 'fail') throw new Error('the model refuses');
      if (op.type === 'remove') {
        if (!c.notes.some((n) => n.id === op.id)) throw new Error(`no note ${op.id}`);
        return { ...c, notes: c.notes.filter((n) => n.id !== op.id) };
      }
      if (op.type === 'put')
        return {
          ...c,
          notes: c.notes.some((n) => n.id === op.note.id)
            ? c.notes.map((n) => (n.id === op.note.id ? op.note : n))
            : [...c.notes, op.note],
        };
      return { ...c, notes: c.notes.map((n) => (n.id === op.id ? { ...n, text: op.text } : n)) };
    };
    const ops = typedEditOperations<Board, Op>({
      id: 'board.edits',
      title: 'Edit notes',
      label: 'Edit notes',
      types: ['rename', 'remove', 'put', 'fail'],
      apply,
      check: (edit, content) => {
        checks.push(`${edit.type}:${content.notes.map((n) => n.id).join(',')}`);
        return replaceOnly<Board>({ put: ['note', (c) => c.notes] })(edit, content);
      },
    });
    const kind = defineKind<Board>({
      kind: 'typed-board',
      area: 'office',
      label: 'Typed board',
      icon: '▦',
      description: 'Notes',
      creatable: true,
      create: () => ({ name: 'Board', content: { title: '', notes: [] } }),
      validate: isBoard,
      operations: { ...ops, conformance: { exempt: 'unit test kind' } } as never,
    }) as unknown as PrepareKind<Board>;
    return { kind, calls, checks };
  };
  const content: Board = {
    title: 'T',
    notes: [
      { id: 'a', text: 'A' },
      { id: 'b', text: 'B' },
    ],
  };
  const run = async (kind: PrepareKind<Board>, edits: unknown[]) =>
    prepareOperations(
      kind,
      { content, base: { artifactId: 'x', contentHash: await contentHash(content) } },
      {
        id: 'p',
        summary: '',
        platform: 'oep@test',
        operations: [editBatchRequest('board.edits', edits)],
      },
    );

  it('checks and applies each edit exactly once, and adoption gives that result', async () => {
    const { kind, calls, checks } = make();
    const ready = await run(kind, [
      { type: 'rename', id: 'a', text: 'A2' },
      { type: 'remove', id: 'b' },
    ]);
    if (ready.status !== 'ready') throw ready;
    expect(calls).toEqual(['rename', 'remove']);
    // The second edit is checked on the content after the first.
    expect(checks).toEqual(['rename:a,b', 'remove:a,b']);
    expect(ready.result.notes).toEqual([{ id: 'a', text: 'A2' }]);
    const session = new EditorSession(structuredClone(content));
    session.execute(ready.command);
    expect(session.content).toEqual(ready.result);
    expect(calls).toEqual(['rename', 'remove']);
    expect(await matchesPrepared(ready.record, session.content)).toBe(true);
  });

  it('checks each edit after the ones before it: remove then put of the same ID is refused', async () => {
    const { kind, calls } = make();
    expect(
      await run(kind, [
        { type: 'remove', id: 'b' },
        { type: 'put', note: { id: 'b', text: 'new' } },
      ]),
    ).toMatchObject({ status: 'refused', reason: 'not-writable', index: 0 });
    expect(calls).toEqual(['remove']);
  });

  it('refuses the whole proposal when the model refuses an edit midway, and runs nothing after it', async () => {
    const { kind, calls, checks } = make();
    expect(
      await run(kind, [
        { type: 'rename', id: 'a', text: 'A2' },
        { type: 'fail' },
        { type: 'remove', id: 'b' },
      ]),
    ).toMatchObject({ status: 'refused', reason: 'command-failed', index: 0 });
    expect(calls).toEqual(['rename', 'fail']);
    expect(checks).toHaveLength(2);
    expect(content.notes.map((n) => n.text)).toEqual(['A', 'B']);
  });

  it('binds the command to the content the edits were checked on, without running the model again', () => {
    const { kind, calls } = make();
    const adapter = kind.operations!.adapter as OperationsAdapter<Board>;
    const input = editBatchRequest('board.edits', [{ type: 'rename', id: 'a', text: 'A2' }]).input;
    const command = adapter.command('board.edits', input, content);
    expect(calls).toEqual(['rename']);
    const same = new EditorSession<Board>(structuredClone(content));
    same.execute(command);
    expect(same.content.notes[0].text).toBe('A2');
    const other = new EditorSession<Board>({ ...structuredClone(content), title: 'changed' });
    expect(() => other.execute(command)).toThrow();
    expect(other.content.title).toBe('changed');
    expect(calls).toEqual(['rename']);
  });
});
