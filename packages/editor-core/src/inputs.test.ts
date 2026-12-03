import { expect, it, vi } from 'vitest';
import { EditorInputs } from './inputs';
it('retains accepted and unexecuted buffers after partial refusal and retries without double commit', () => {
  const inputs = new EditorInputs();
  const dirty = [true, true, true],
    commits = [0, 0, 0];
  let accept = false;
  dirty.forEach((_, index) =>
    inputs.register({
      label: `Input ${index}`,
      read: () => ({ dirty: dirty[index] }),
      focus: vi.fn(),
      prepare: () => () => {
        if (index === 1 && !accept) return false;
        commits[index]++;
        dirty[index] = false;
        inputs.changed();
      },
    }),
  );
  const persist = vi.fn();
  const save = () => {
    inputs.flush();
    persist();
  };
  expect(save).toThrow('Input 1');
  expect(commits).toEqual([1, 0, 0]);
  expect(inputs.getSnapshot().dirty).toBe(2);
  expect(persist).not.toHaveBeenCalled();
  accept = true;
  save();
  expect(commits).toEqual([1, 1, 1]);
  expect(inputs.getSnapshot().dirty).toBe(0);
  expect(persist).toHaveBeenCalledOnce();
});
it('preflights all buffers before committing any and focuses invalid input', () => {
  const inputs = new EditorInputs(),
    commit = vi.fn(),
    focus = vi.fn();
  inputs.register({
    label: 'First',
    read: () => ({ dirty: true }),
    prepare: () => commit,
    focus: vi.fn(),
  });
  inputs.register({
    label: 'Invalid',
    read: () => ({ dirty: true }),
    prepare: () => {
      throw new Error('invalid number');
    },
    focus,
  });
  expect(() => inputs.flush()).toThrow('Invalid: invalid number');
  expect(commit).not.toHaveBeenCalled();
  expect(focus).toHaveBeenCalledOnce();
});
it('blocks composing clean buffers and retains rejected commits', () => {
  const inputs = new EditorInputs(),
    commit = vi.fn(),
    focus = vi.fn();
  const remove = inputs.register({
    label: 'IME',
    read: () => ({ dirty: false, composing: true }),
    prepare: () => commit,
    focus,
  });
  expect(inputs.getSnapshot()).toEqual({
    dirty: 0,
    composing: 1,
    settling: 0,
    canUndo: false,
    canRedo: false,
  });
  expect(() => inputs.flush()).toThrow('入力変換');
  expect(commit).not.toHaveBeenCalled();
  remove();
  inputs.register({
    label: 'Authority',
    read: () => ({ dirty: true }),
    prepare: () => () => false,
    focus,
  });
  expect(() => inputs.flush()).toThrow('変更を確定できません');
  expect(inputs.getSnapshot().dirty).toBe(1);
});
it('focuses unfinished manual input without preparing it before a direct edit', () => {
  const inputs = new EditorInputs();
  const settlingFocus = vi.fn();
  const manualFocus = vi.fn();
  const prepare = vi.fn();
  let composing = true;
  let dirty = false;
  inputs.register({
    label: 'Background work',
    read: () => ({ dirty: true, settles: true }),
    prepare,
    focus: settlingFocus,
  });
  inputs.register({
    label: 'Manual input',
    read: () => ({ dirty, composing }),
    prepare,
    focus: manualFocus,
  });

  expect(() => inputs.assertNoPendingInput()).toThrow('入力変換');
  composing = false;
  dirty = true;
  expect(() => inputs.assertNoPendingInput()).toThrow('編集中の入力');
  expect(manualFocus).toHaveBeenCalledTimes(2);
  dirty = false;
  expect(() => inputs.assertNoPendingInput()).not.toThrow();
  expect(settlingFocus).not.toHaveBeenCalled();
  expect(prepare).not.toHaveBeenCalled();
});
it('publishes stable snapshots when pending state changes and removes unmounted buffers', () => {
  const inputs = new EditorInputs(),
    notify = vi.fn();
  let dirty = false;
  const remove = inputs.register({
    label: 'Field',
    read: () => ({ dirty }),
    prepare: () => () => {
      dirty = false;
    },
    focus: vi.fn(),
  });
  const stop = inputs.subscribe(notify),
    clean = inputs.getSnapshot();
  inputs.changed();
  expect(inputs.getSnapshot()).toBe(clean);
  dirty = true;
  inputs.changed();
  expect(notify).toHaveBeenCalledOnce();
  inputs.flush();
  expect(inputs.getSnapshot().dirty).toBe(0);
  dirty = true;
  inputs.changed();
  remove();
  expect(inputs.getSnapshot().dirty).toBe(0);
  stop();
});
it('retains rejected input and reports failure before a Host save can proceed', () => {
  const inputs = new EditorInputs(),
    focus = vi.fn();
  inputs.register({
    label: 'Rejected input',
    read: () => ({ dirty: true }),
    prepare: () => () => false,
    focus,
  });
  expect(() => inputs.flush()).toThrow('変更を確定');
  expect(focus).toHaveBeenCalledOnce();
  expect(inputs.getSnapshot().dirty).toBe(1);
});
it('a save that keeps the editor open passes settling work; leaving still waits for it', () => {
  const inputs = new EditorInputs();
  let pending = true;
  let composing = false;
  inputs.register({
    label: 'Kernel',
    read: () => ({ dirty: pending, settles: true, composing }),
    prepare: () => {
      throw new Error('still evaluating');
    },
    focus: vi.fn(),
  });
  // Settling work is not an uncommitted input.
  expect(inputs.getSnapshot()).toMatchObject({ dirty: 0, settling: 1 });
  expect(() => inputs.flush()).toThrow('still evaluating');
  expect(() => inputs.flush({ keepEditor: true })).not.toThrow();
  composing = true;
  expect(() => inputs.flush({ keepEditor: true })).toThrow('入力変換');
  composing = false;
  // Work that this flush's own commit starts is the latest input: even this save waits for it.
  pending = false;
  let typed = true;
  inputs.register({
    label: 'Field',
    read: () => ({ dirty: typed }),
    prepare: () => () => {
      typed = false;
      pending = true;
    },
    focus: vi.fn(),
  });
  expect(() => inputs.flush({ keepEditor: true })).toThrow('Kernel: still evaluating');
  expect(typed).toBe(false);
  pending = false;
  inputs.changed();
  expect(inputs.getSnapshot()).toMatchObject({ dirty: 0, settling: 0 });
  expect(() => inputs.flush()).not.toThrow();
});

it('routes private view draft Undo before native history and keeps Redo available after undoing to clean', () => {
  const inputs = new EditorInputs();
  let dirty = true,
    past = 1,
    future = 0;
  inputs.register({
    label: 'Data view',
    read: () => ({ dirty, canUndo: past > 0, canRedo: future > 0 }),
    prepare: () => () => {
      dirty = false;
    },
    focus: vi.fn(),
    history: (direction) => {
      if (direction === 'undo' && past) {
        past--;
        future++;
        dirty = false;
        return true;
      }
      if (direction === 'redo' && future) {
        future--;
        past++;
        dirty = true;
        return true;
      }
      return false;
    },
  });
  expect(inputs.history('undo')).toBe(true);
  expect(inputs.getSnapshot().dirty).toBe(0);
  expect(inputs.getSnapshot().canRedo).toBe(true);
  expect(inputs.history('redo')).toBe(true);
  expect(inputs.getSnapshot().dirty).toBe(1);
  expect(inputs.history('redo')).toBe(false);
});
it('rolls back a registration when synchronous listener notification throws', () => {
  const inputs = new EditorInputs();
  const prepare = vi.fn(() => () => {});
  const stop = inputs.subscribe(() => {
    throw new Error('listener failed');
  });
  expect(() =>
    inputs.register({
      label: 'never-owned',
      read: () => ({ dirty: true }),
      prepare,
      focus: () => {},
    }),
  ).toThrow('Input registration rollback notification failed');
  stop();
  expect(inputs.getSnapshot().dirty).toBe(0);
  inputs.flush();
  expect(prepare).not.toHaveBeenCalled();
});
it('rejects a non-function preparation before any earlier input commits', () => {
  const inputs = new EditorInputs();
  const commit = vi.fn();
  inputs.register({
    label: 'first',
    read: () => ({ dirty: true }),
    prepare: () => commit,
    focus() {},
  });
  const remove = inputs.register({
    label: 'async',
    read: () => ({ dirty: true }),
    focus() {},
    prepare: (() => Promise.resolve(() => {})) as unknown as () => () => void,
  });
  expect(() => inputs.flush()).toThrow();
  expect(commit).not.toHaveBeenCalled();
  remove();
  inputs.flush();
  expect(commit).toHaveBeenCalledOnce();
});
it('refuses nested flush and history during commit and releases the guard after failure', () => {
  const inputs = new EditorInputs();
  let nested = false;
  const commits = [0, 0];
  const history = vi.fn(() => true);
  for (const index of [0, 1])
    inputs.register({
      label: String(index),
      read: () => ({ dirty: true }),
      focus() {},
      history,
      prepare: () => () => {
        commits[index]++;
        if (index === 0 && !nested) {
          nested = true;
          expect(() => inputs.flush()).toThrow(/進行中/);
          expect(() => inputs.history('undo')).toThrow(/進行中/);
        }
      },
    });
  inputs.flush();
  expect(commits).toEqual([1, 1]);
  expect(history).not.toHaveBeenCalled();
  expect(inputs.history('undo')).toBe(true);
});
it('keeps the flush guard through changed notification and releases it after observer failure', () => {
  const inputs = new EditorInputs();
  let dirty = true;
  const commit = vi.fn(() => {
    dirty = false;
  });
  inputs.register({ label: 'form', read: () => ({ dirty }), prepare: () => commit, focus() {} });
  const stop = inputs.subscribe(() => {
    expect(() => inputs.flush()).toThrow(/進行中/);
    throw Error('notification failed');
  });
  expect(() => inputs.flush()).toThrow('notification failed');
  stop();
  inputs.flush();
  expect(commit).toHaveBeenCalledOnce();
});
it('notifies every subscriber before reporting observer failures and retains the committed buffer', () => {
  const inputs = new EditorInputs();
  let dirty = true;
  const commit = vi.fn(() => {
    dirty = false;
  });
  inputs.register({ label: 'form', read: () => ({ dirty }), prepare: () => commit, focus() {} });
  const first = Error('first observer');
  const second = Error('second observer');
  const stopFirst = inputs.subscribe(() => {
    throw first;
  });
  const stopSecond = inputs.subscribe(() => {
    throw second;
  });
  const notified = vi.fn(() => {
    expect(inputs.getSnapshot().dirty).toBe(0);
    expect(() => inputs.flush()).toThrow(/進行中/);
  });
  inputs.subscribe(notified);
  let failure: unknown;
  try {
    inputs.flush();
  } catch (error) {
    failure = error;
  }
  expect(notified).toHaveBeenCalledOnce();
  expect(failure).toBeInstanceOf(AggregateError);
  expect((failure as AggregateError).errors).toEqual([first, second]);
  stopFirst();
  stopSecond();
  inputs.flush();
  expect(commit).toHaveBeenCalledOnce();
});
