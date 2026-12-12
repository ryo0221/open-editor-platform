import { describe, expect, it } from 'vitest';
import type { ProposalDiffAdapter } from '@editor-platform/editor-core';
import { createKindRegistry, defineKind, registerKind } from './index';
import {
  CONTENT_PATCH,
  contentPatchProblems,
  prepareOperations,
  type OperationRequest,
} from './operations';

interface Board {
  title: string;
  notes: { id: string; text: string }[];
}
const isBoard = (v: unknown): v is Board =>
  !!v &&
  typeof v === 'object' &&
  typeof (v as Board).title === 'string' &&
  Array.isArray((v as Board).notes) &&
  (v as Board).notes.every((n) => !!n && typeof n.id === 'string' && typeof n.text === 'string');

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
    declarations: [
      {
        id: 'note.add',
        version: '1.0.0',
        title: 'Add a note',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: ['id', 'text'],
          properties: {
            id: { type: 'string', maxLength: 64 },
            text: { type: 'string', maxLength: 2000 },
          },
        },
      },
    ],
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
  },
});
const plainKind = defineKind<Board>({ ...board, kind: 'plain', operations: undefined });
const registry = createKindRegistry([registerKind(board), registerKind(plainKind)]);
const content: Board = { title: '計画', notes: [{ id: 'n1', text: '最初' }] };
const current = { content, base: { artifactId: 'a1', versionId: 'v1' } };
const run = (kind: string, operations: OperationRequest[], diff?: ProposalDiffAdapter<Board>) =>
  prepareOperations(
    registry.get(kind) as never,
    current,
    { id: 'p1', summary: '直す', operations },
    diff as never,
  );
const patch = (ops: unknown[]): OperationRequest => ({
  id: 'content.patch',
  version: '1.0.0',
  input: { ops },
});

describe('agent-operations-design K1・K2・K5', () => {
  it('K1 a kind lists its own operations and then the shared content.patch; an unknown kind lists none', () => {
    expect(registry.operationsOf('board').map((d) => d.id)).toEqual(['note.add', 'content.patch']);
    expect(registry.operationsOf('plain').map((d) => d.id)).toEqual(['content.patch']);
    expect(registry.operationsOf('nothing')).toEqual([]);
    expect(Object.isFrozen(registry.get('board')!.operations!.declarations)).toBe(true);
  });

  it('K1 declarations get the same checks as an Extension manifest, and content.patch cannot be redeclared', () => {
    expect(() =>
      registerKind({
        ...board,
        operations: {
          ...board.operations!,
          declarations: [{ ...board.operations!.declarations[0], id: 'Bad Id' }],
        },
      }),
    ).toThrow(/invalid id/);
    expect(() =>
      registerKind({
        ...board,
        operations: { ...board.operations!, declarations: [CONTENT_PATCH] },
      }),
    ).toThrow(/shared by every kind/);
  });

  it('K5 a declared operation is checked by its schema and the package, applied to a copy, and reviewed', () => {
    const ok = run('board', [
      { id: 'note.add', version: '1.0.0', input: { id: 'n2', text: '次' } },
    ]);
    expect(ok.status).toBe('ready');
    if (ok.status !== 'ready') return;
    expect(ok.result.notes.map((n) => n.id)).toEqual(['n1', 'n2']);
    expect(content.notes).toHaveLength(1); // the current content is not changed
    // Without a domain diff adapter the review still carries the before/after (K4 comes in O2)
    expect(ok.review.status).toBe('refused');
    expect(
      run('board', [{ id: 'note.add', version: '1.0.0', input: { id: 'n1', text: 'x' } }]),
    ).toMatchObject({
      status: 'refused',
      reason: 'invalid-input',
      message: 'note id is taken',
      index: 0,
    });
    expect(
      run('board', [{ id: 'note.add', version: '2.0.0', input: { id: 'n3', text: 'x' } }]),
    ).toMatchObject({ reason: 'invalid-input' });
    expect(
      run('board', [
        { id: 'note.add', version: '1.0.0', input: { id: 'n3', text: 'x', extra: 1 } },
      ]),
    ).toMatchObject({ reason: 'invalid-input' });
    expect(
      run('plain', [{ id: 'note.add', version: '1.0.0', input: { id: 'n3', text: 'x' } }]),
    ).toMatchObject({ reason: 'invalid-input' });
    expect(run('nothing', [patch([])])).toMatchObject({ reason: 'unknown-kind' });
  });

  it('K2 content.patch works on every kind, but each changed place must first test its old value', () => {
    const ok = run('plain', [
      patch([
        { op: 'test', path: '/notes/0/text', value: '"最初"' },
        { op: 'replace', path: '/notes/0/text', value: '"直した"' },
        { op: 'add', path: '/notes/-', value: '{"id":"n2","text":"足した"}' },
      ]),
    ]);
    expect(ok.status).toBe('ready');
    if (ok.status === 'ready')
      expect(ok.result.notes.map((n) => n.text)).toEqual(['直した', '足した']);
    expect(
      contentPatchProblems({ ops: [{ op: 'replace', path: '/title', value: '"x"' }] }),
    ).toEqual(['ops[0]: replace /title needs a test of its old value first']);
    expect(
      contentPatchProblems({
        ops: [
          { op: 'test', path: '/notes/0', value: '{}' },
          { op: 'move', from: '/notes/0', path: '/notes/1' },
        ],
      })[0],
    ).toMatch(/move \/notes\/1 needs a test/);
    expect(
      contentPatchProblems({
        ops: [{ op: 'add', path: '/x', value: '"data:image/png;base64,AAAA"' }],
      })[0],
    ).toMatch(/data URLs/);
    expect(
      contentPatchProblems({ ops: [{ op: 'add', path: '/x', value: 'not json' }] })[0],
    ).toMatch(/not JSON text/);
  });

  it('K2 a changed old value, a missing place or an invalid result is refused with its reason and position', () => {
    expect(
      run('board', [
        patch([
          { op: 'test', path: '/title', value: '"別"' },
          { op: 'replace', path: '/title', value: '"x"' },
        ]),
      ]),
    ).toMatchObject({
      status: 'refused',
      reason: 'stale-value',
      index: 0,
    });
    expect(
      run('board', [
        patch([
          { op: 'test', path: '/nope', value: '1' },
          { op: 'remove', path: '/nope' },
        ]),
      ]),
    ).toMatchObject({ reason: 'missing-target' });
    expect(
      run('board', [
        patch([
          { op: 'test', path: '/title', value: '"計画"' },
          { op: 'replace', path: '/title', value: '3' },
        ]),
      ]),
    ).toMatchObject({
      reason: 'invalid-content',
      index: 0,
    });
    expect(run('board', [patch([{ op: 'add', path: '/__proto__', value: '{}' }])])).toMatchObject({
      reason: 'missing-target',
    });
    // The second operation fails after the first: nothing is kept
    const two = run('board', [
      { id: 'note.add', version: '1.0.0', input: { id: 'n2', text: '次' } },
      patch([
        { op: 'test', path: '/notes/1', value: '{"id":"n2","text":"違う"}' },
        { op: 'remove', path: '/notes/1' },
      ]),
    ]);
    expect(two).toMatchObject({ reason: 'stale-value', index: 1 });
  });

  it('K5 all operations become one transaction; with a diff adapter the review is ready', () => {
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
    const ok = run(
      'board',
      [
        { id: 'note.add', version: '1.0.0', input: { id: 'n2', text: '次' } },
        { id: 'note.add', version: '1.0.0', input: { id: 'n3', text: 'その次' } },
      ],
      diff,
    );
    expect(ok.status).toBe('ready');
    if (ok.status !== 'ready') return;
    expect(ok.command.apply(content).notes.map((n) => n.id)).toEqual(['n1', 'n2', 'n3']);
    expect(ok.review.status).toBe('ready');
    expect(
      run(
        'board',
        Array.from({ length: 101 }, (_, i) => ({
          id: 'note.add',
          version: '1.0.0',
          input: { id: `m${i}`, text: 'x' },
        })),
      ),
    ).toMatchObject({ reason: 'too-many' });
  });
});
