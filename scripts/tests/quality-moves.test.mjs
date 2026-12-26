import assert from 'node:assert/strict';
import test from 'node:test';
import * as fc from 'fast-check';
import { addedFindings, matchMoves } from '../quality/moves.mjs';

// Random changes to a small repository, against what must hold for every one of them. A unit is a
// function of seven rows: some hold one or two findings in a row, some are a finding of another rule
// as a whole. Copies of a unit occur from the start.
const unit = (id) => [
  `function unit${id}(input) {`,
  `  const value = input.field${id};`,
  `  ${['plain', 'risky', 'risky(risky'][id % 3]}(value, ${id});`,
  '',
  id % 4 < 2 ? `  const next = value + ${id};` : `  const large = value * ${id};`,
  `  return combine(value, ${id});`,
  '}',
];
const size = unit(0).length;
const place = fc.nat(7);
const step = (...kinds) =>
  fc.record({
    kind: fc.constantFrom(...kinds),
    from: place,
    to: place,
    at: place,
    count: fc.integer({ min: 1, max: 4 }),
  });
const files = fc.array(fc.array(fc.nat(11), { maxLength: 6 }), { minLength: 2, maxLength: 5 });
const anyChange = fc.tuple(
  files,
  fc.array(step('move', 'fragment', 'copy', 'split', 'merge', 'rename', 'remove', 'write'), {
    maxLength: 12,
  }),
);

/** The files before and after some steps: path → rows. */
function play([units, steps]) {
  const before = new Map(units.map((ids, index) => [`f${index}`, ids.flatMap(unit)]));
  const after = new Map([...before].map(([file, rows]) => [file, [...rows]]));
  let fresh = 100;
  const actions = {
    move: ({ rows, target, at, count }) => target.push(...rows.splice(at * size, count * size)),
    fragment: ({ rows, target, at, count }) => target.push(...rows.splice(at, count * 2)),
    copy: ({ rows, target, at, count }) =>
      target.push(...rows.slice(at * size, (at + count) * size)),
    split: ({ rows, at }) => after.set(`n${fresh++}`, rows.splice(at * size)),
    merge: ({ file, rows, target }) => {
      if (rows === target) return;
      target.push(...rows);
      after.delete(file);
    },
    rename: ({ file, rows }) => {
      after.delete(file);
      after.set(`n${fresh++}`, rows);
    },
    remove: ({ rows, at, count }) => rows.splice(at * size, count * size),
    write: ({ rows }) => rows.push(...unit(fresh++)),
  };
  for (const { kind, from, to, at, count } of steps) {
    const names = [...after.keys()];
    if (!names.length) break;
    const file = names[from % names.length];
    const target = after.get(names[to % names.length]);
    actions[kind]({ file, rows: after.get(file), target, at, count });
  }
  return { before, after };
}

const rowsOf = (tree) =>
  [...tree].flatMap(([file, rows]) =>
    rows.map((text, index) => ({ file, line: index + 1, text, block: file })),
  );
const findingsOf = (tree) =>
  [...tree].flatMap(([file, rows]) =>
    rows.flatMap((text, index) => {
      const line = index + 1;
      const risky = Array(text.split('risky(').length - 1)
        .fill({ rule: 'risky', file, line, endLine: line })
        .map((finding) => ({ ...finding }));
      const isWhole =
        text.startsWith('function') &&
        rows[index + 4]?.includes('large') &&
        rows[index + 6] === '}';
      return isWhole ? [...risky, { rule: 'large', file, line, endLine: line + size - 1 }] : risky;
    }),
  );
/** The hardest case for the pairing: every row counts as removed and as added. */
function judge({ before, after }, order = (list) => list) {
  const [old, now] = [findingsOf(before), findingsOf(after)];
  const pairs = matchMoves(order(rowsOf(before)), order(rowsOf(after)));
  return { pairs, old, now, worse: addedFindings(order(old), order(now), pairs) };
}
const total = (worse, rule) =>
  worse.filter((w) => w.rule === rule).reduce((sum, { by }) => sum + by, 0);
const countOf = (findings, rule, file) =>
  findings.filter((f) => f.rule === rule && (!file || f.file === file)).length;
const rules = ['risky', 'large'];
const holds = (arbitrary, property) =>
  fc.assert(fc.property(arbitrary, property), { numRuns: 2000 });

test('a row, old or new, is in one pair at most, with an equal one', () =>
  holds(anyChange, (change) => {
    const trees = play(change);
    const { pairs } = judge(trees);
    for (const side of ['was', 'now'])
      assert.equal(
        new Set(pairs.map((pair) => `${pair[side].file}:${pair[side].line}`)).size,
        pairs.length,
      );
    for (const { was, now } of pairs)
      assert.equal(
        trees.before.get(was.file)[was.line - 1],
        trees.after.get(now.file)[now.line - 1],
      );
  }));

test('what all files gained together always shows, for each rule', () =>
  holds(anyChange, (change) => {
    const { old, now, worse } = judge(play(change));
    for (const rule of rules)
      assert.ok(total(worse, rule) >= countOf(now, rule) - countOf(old, rule));
  }));

test('no file is blamed for more than it holds, nor one that lost nothing and gained nothing', () =>
  holds(anyChange, (change) => {
    const { before, after } = play(change);
    const same = [301, 303].flatMap(unit);
    before.set('same', same);
    after.set('same', same);
    const { now, worse } = judge({ before, after });
    assert.ok(!worse.some(({ file }) => file === 'same'));
    for (const { rule, file, by, lines } of worse) {
      assert.equal(lines.length, countOf(now, rule, file));
      assert.ok(by <= lines.length);
    }
  }));

test('the order of the files changes nothing', () =>
  holds(fc.tuple(anyChange, fc.integer({ min: 1, max: 1000 })), ([change, seed]) => {
    const trees = play(change);
    const mixed = (list) => {
      const keyed = list.map((item, index) => [((index + 1) * seed * 7919) % 10007, item]);
      return keyed.sort((a, b) => a[0] - b[0]).map(([, item]) => item);
    };
    assert.deepEqual(judge(trees, mixed).worse, judge(trees).worse);
  }));

test('of units that move, split, merge or change their file, only the new ones show', () =>
  holds(
    fc.tuple(
      fc.uniqueArray(fc.nat(60), { minLength: 4, maxLength: 20 }),
      fc.array(step('move', 'split', 'merge', 'rename', 'write'), { maxLength: 8 }),
    ),
    ([ids, steps]) => {
      const units = [0, 1, 2].map((file) => ids.filter((_, index) => index % 3 === file));
      const { before, after } = play([units, steps]);
      const written = new Map(
        [...after].map(([file, rows]) => [
          file,
          rows.filter((_, index) => /unit1\d\d\(/.test(rows[index - (index % size)])),
        ]),
      );
      const { worse } = judge({ before, after });
      for (const file of after.keys())
        for (const rule of rules)
          assert.equal(
            worse.find((w) => w.rule === rule && w.file === file)?.by ?? 0,
            countOf(findingsOf(written), rule, file),
          );
    },
  ));

test('a finding moved when more than half of the longer one is the same code, of the same rule', () =>
  holds(
    fc.record({
      kept: fc.integer({ min: 3, max: 20 }),
      dropped: fc.nat(20),
      written: fc.nat(20),
      beside: fc.nat(20),
      sameRule: fc.boolean(),
    }),
    ({ kept, dropped, written, beside, sameRule }) => {
      const rows = (name, count) =>
        Array.from({ length: count }, (_, i) => `const ${name}${i} = compute(${i}, 'text');`);
      const before = rowsOf(
        new Map([
          ['a', [...rows('kept', kept), ...rows('dropped', dropped), ...rows('beside', beside)]],
        ]),
      );
      const after = rowsOf(
        new Map([
          ['b', [...rows('kept', kept), ...rows('beside', beside), ...rows('written', written)]],
        ]),
      );
      const [was, now] = [kept + dropped, kept + beside + written];
      const worse = addedFindings(
        [{ rule: 'large', file: 'a', line: 1, endLine: was }],
        [{ rule: sameRule ? 'large' : 'other', file: 'b', line: 1, endLine: now }],
        matchMoves(before, after),
      );
      assert.equal(worse.length, sameRule && kept / Math.max(was, now) > 0.5 ? 0 : 1);
    },
  ));

test('a copy of everything is an increase of everything', () =>
  holds(files, (units) => {
    const { before, after } = play([units, []]);
    assert.deepEqual(judge({ before, after }).worse, []);
    after.set('copy', [...before.values()].flat());
    const { old, worse } = judge({ before, after });
    for (const rule of rules) assert.equal(total(worse, rule), countOf(old, rule));
  }));

test('ten rows removed, 1-5 added to one file and 2-6 to another: five moved', () => {
  const rows = Array.from({ length: 10 }, (_, i) => `const row${i} = compute(${i}, 'text');`);
  const added = rowsOf(
    new Map([
      ['b', rows.slice(0, 5)],
      ['c', rows.slice(1, 6)],
    ]),
  );
  assert.equal(matchMoves(rowsOf(new Map([['a', rows]])), added).length, 5);
});

test('a run is as good as its parts that nobody took', () => {
  const rows = Array.from({ length: 12 }, (_, i) => `const row${i} = compute(${i}, 'text');`);
  const added = rowsOf(
    new Map([
      ['b', rows.slice(0, 7)],
      ['c', rows.slice(4)],
    ]),
  );
  assert.equal(matchMoves(rowsOf(new Map([['a', rows]])), added).length, 12);
  // A copy of a few rows does not take them from the whole that moved.
  const whole = rowsOf(
    new Map([
      ['b', rows.slice(0, 4)],
      ['c', rows],
    ]),
  );
  assert.ok(matchMoves(rowsOf(new Map([['a', rows]])), whole).every(({ now }) => now.file === 'c'));
  // Rows of two places in a file are no run, though they come after each other in the patch.
  const apart = (file) =>
    rows.slice(0, 4).map((text, i) => ({ file, line: i * 9, text, block: `${file}${i >> 1}` }));
  assert.deepEqual(matchMoves(apart('a'), apart('b')), []);
});

test('an old finding stands for one new one, and the other way round', () => {
  const rows = Array.from({ length: 12 }, (_, i) => `const row${i} = compute(${i}, 'text');`);
  const pairs = matchMoves(rowsOf(new Map([['a', rows]])), rowsOf(new Map([['b', rows]])));
  const large = (file, line, endLine) => ({ rule: 'large', file, line, endLine });
  // A function within another one that moved has become a finding too.
  assert.deepEqual(
    addedFindings([large('a', 1, 12)], [large('b', 1, 12), large('b', 2, 9)], pairs),
    [{ rule: 'large', file: 'b', by: 1, lines: [1, 2] }],
  );
  // One of two is no finding any more: that pays for no new one.
  assert.deepEqual(
    addedFindings(
      [large('a', 1, 12), large('a', 2, 9)],
      [large('b', 1, 12), large('b', 20, 40)],
      pairs,
    ),
    [{ rule: 'large', file: 'b', by: 1, lines: [1, 20] }],
  );
});
