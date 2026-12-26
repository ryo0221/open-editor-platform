import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { changeReport } from '../quality/change-report.mjs';
import { check } from '../quality/check.mjs';
import { cyclesOf, findCycles } from '../quality/cycles.mjs';
import { findDuplicates } from '../quality/duplicates.mjs';
import { measureFile, summarize } from '../quality/measure.mjs';
import { unusedClasses, unusedDependencies } from '../quality/unused-parts.mjs';
import { unusedDeclarations } from '../quality/unused.mjs';

const lines = (count) => '  step();\n'.repeat(count);
const longFunction = (count, name = 'long') =>
  `export function ${name}() {\n${lines(count - 2)}}\n`;

/** A repository with one commit of `files`; `edit` writes more (null removes), uncommitted. */
function repository(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'quality-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-C', root, ...args]);
  const edit = (changed) => {
    for (const [path, text] of Object.entries(changed)) {
      const file = join(root, path);
      mkdirSync(dirname(file), { recursive: true });
      if (text === null) rmSync(file);
      else writeFileSync(file, text);
    }
  };
  const baselineFile = join(root, 'scripts/quality/baseline.json');
  const readBaseline = () => JSON.parse(readFileSync(baselineFile, 'utf8'));
  const writeBaseline = (value) => writeFileSync(baselineFile, JSON.stringify(value));
  git('init', '-q');
  edit({
    'packages/a/package.json':
      '{"name":"@x/a","exports":{".":"./src/index.ts","./b":"./src/b.ts","./c":"./src/c.ts"}}',
    'apps/web/package.json': '{"name":"web"}',
    'scripts/quality/baseline.json': '{"limits":{},"reviewed":[]}',
    ...files,
  });
  git('add', '.');
  const run = () => check(root, { base: 'HEAD' });
  const commit = () => {
    git('add', '-A');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'x');
  };
  commit();
  writeBaseline({ limits: run().limits, reviewed: [] });
  commit();
  return { root, edit, run, commit, readBaseline, writeBaseline };
}
const metrics = (list) => list.map((item) => item.metric);

// Put together here, so that this file holds no such comment itself.
const off = ['eslint', 'disable-next-line no-console'].join('-');
test('measures functions, casts, silent failures, skips and waits, by product and test', () => {
  const product = measureFile(
    'packages/a/src/x.ts',
    `const f = (a?: number) => { if (a && a > 1) return a!; return 0; };
const x = JSON.parse('1') as number; const y = x as unknown as string;
new Worker('w'); load().catch(() => undefined); load().catch((e) => report(e));
// ${off}
`,
  );
  assert.deepEqual(
    product.functions.map(({ name, complexity }) => [name, complexity]),
    [
      ['f', 3],
      ['(anonymous)', 1],
      ['(anonymous)', 1],
    ],
  );
  assert.deepEqual(product.sites, {
    nonNullAssertions: [1],
    uncheckedJson: [2],
    doubleCasts: [2],
    workerStarts: [3],
    silentCatches: [3],
    suppressions: [4],
  });
  const tool = measureFile('scripts/x.mjs', `a();\n// ${off}\nb();\n`);
  assert.deepEqual(tool.sites, { suppressions: [2] });
  const spec = measureFile(
    'tests/e2e/x.spec.ts',
    'test.skip(true);\nawait page.waitForTimeout(1);\n',
  );
  assert.deepEqual(spec.sites, { testSkips: [1], fixedWaits: [2] });
  const { limits } = summarize(new Map([['packages/a/src/x.ts', product]]));
  assert.equal(limits.doubleCasts, 1);
});

test('finds repeated code, functions copied between files and cycles', () => {
  const body = Array.from({ length: 30 }, (_, i) => `  total += values[${i}] * ${i};`).join('\n');
  const copied = (name) => `export function ${name}(values) {\n  let total = 0;\n${body}\n}\n`;
  const found = findDuplicates(
    new Map([
      ['packages/a/src/x.ts', copied('x')],
      ['packages/a/src/y.ts', copied('y')],
      ['packages/a/src/z.ts', 'export const z = 1;\n'],
    ]),
  );
  assert.deepEqual(
    found.copies.map((group) => group.map((f) => f.name)),
    [['x', 'y']],
  );
  assert.ok(found.percent > 90 && found.percent < 100);
  const graph = { a: ['b'], b: ['c'], c: ['a', 'd'], d: ['e'], e: [] };
  assert.deepEqual(cyclesOf(new Map(Object.entries(graph))), [['a', 'b', 'c']]);
});

test('an import of types alone closes no cycle between files', () => {
  const cyclesWith = (statement) =>
    findCycles(
      new Map([
        [
          'packages/a/src/a.ts',
          "import { b } from './b';\nexport interface A {}\nexport const a = b;\n",
        ],
        ['packages/a/src/b.ts', `${statement}\nexport const b = 1;\n`],
      ]),
      new Map(),
    ).files.length;
  assert.equal(cyclesWith("import { type A } from './a';"), 0);
  assert.equal(cyclesWith("export { type A } from './a';"), 0);
  assert.equal(cyclesWith("import type { A } from './a';"), 0);
  assert.equal(cyclesWith("import { type A, a } from './a';"), 1);
  assert.equal(cyclesWith("import './a';"), 1);
});

test('an unchanged tree passes, and a worse total fails', (t) => {
  const repo = repository(t, { 'packages/a/src/index.ts': 'export const a = 1;\n' });
  assert.deepEqual(repo.run().totals.worse, []);
  repo.edit({ 'packages/a/src/b.ts': 'export const b = 1 as unknown as string;\n' });
  const result = repo.run();
  assert.deepEqual(metrics(result.totals.worse), ['doubleCasts']);
  assert.deepEqual(result.change, [
    { metric: 'doubleCasts', by: 1, places: ['packages/a/src/b.ts:1'] },
  ]);
});

test('a change that got worse fails even where the total still has room', (t) => {
  const cast = 'export const a = 1 as unknown as string;\n';
  const repo = repository(t, { 'packages/a/src/index.ts': cast, 'packages/a/src/b.ts': cast });
  // Another change removed one and left the recorded limit at two.
  repo.edit({ 'packages/a/src/b.ts': 'export const a = 1;\n' });
  repo.commit();
  repo.edit({ 'packages/a/src/c.ts': cast });
  const result = repo.run();
  assert.deepEqual(result.totals.worse, []);
  assert.deepEqual(metrics(result.change), ['doubleCasts']);
});

test('moving code between files is no increase; a new or grown large function is', (t) => {
  const repo = repository(t, { 'packages/a/src/index.ts': longFunction(300) });
  repo.edit({ 'packages/a/src/index.ts': null, 'packages/a/src/moved.ts': longFunction(320) });
  assert.deepEqual(repo.run().change, []);
  repo.edit({ 'packages/a/src/moved.ts': longFunction(351) });
  const [grown] = repo.run().change;
  assert.deepEqual(
    [grown.metric, grown.name, grown.was, grown.value, grown.limit],
    ['functionLines', 'long', 300, 351, 350],
  );
  repo.edit({
    'packages/a/src/moved.ts': longFunction(300),
    'packages/a/src/new.ts': longFunction(101, 'fresh'),
  });
  assert.deepEqual(
    repo.run().change.map((f) => [f.name, f.value]),
    [['fresh', 101]],
  );
});

test('a raised limit needs its own reviewed entry, and shows for the review', (t) => {
  const cast = 'export const a = 1 as unknown as string;\n';
  const repo = repository(t, { 'packages/a/src/index.ts': 'export const a = 1;\n' });
  repo.edit({ 'packages/a/src/b.ts': cast });
  const raised = repo.readBaseline();
  raised.limits.doubleCasts = 1;
  repo.writeBaseline(raised);
  let result = repo.run();
  assert.deepEqual(metrics(result.problems), ['doubleCasts']);
  assert.deepEqual(metrics(result.change), ['doubleCasts']);

  raised.reviewed.push({
    metric: 'doubleCasts',
    to: 1,
    reason: 'the kernel has no types',
    issue: '#1',
  });
  repo.writeBaseline(raised);
  result = repo.run();
  assert.deepEqual([result.totals.worse, result.change, result.problems], [[], [], []]);
  assert.equal(result.added.length, 1);

  // An entry merged before allows nothing new, and a limit cannot just go away.
  repo.commit();
  repo.edit({ 'packages/a/src/c.ts': cast });
  delete raised.limits.testSkips;
  raised.limits.doubleCasts = 2;
  repo.writeBaseline(raised);
  result = repo.run();
  assert.deepEqual(metrics(result.problems).sort(), ['doubleCasts', 'testSkips']);
  assert.deepEqual(metrics(result.change), ['doubleCasts']);
});

test('--update only lowers limits', (t) => {
  const repo = repository(t, {
    'packages/a/src/index.ts': 'export const a = 1 as unknown as string;\n',
  });
  repo.edit({
    'packages/a/src/index.ts': "export const a = JSON.parse('1') as number;\n",
  });
  check(repo.root, { base: 'HEAD', update: true });
  const { limits } = repo.readBaseline();
  assert.deepEqual([limits.doubleCasts, limits.uncheckedJson], [0, 0]);
});

test('finds declarations nothing reaches, and those only they use', (t) => {
  const files = {
    'packages/a/package.json': JSON.stringify({ name: '@x/a', exports: './src/index.ts' }),
    'packages/a/src/index.ts': "export { published } from './kept';\nexport * from './types';\n",
    'packages/a/src/types.ts': 'export interface Published { a: number }\n',
    'packages/a/src/kept.ts': `import { helper } from './helper';
export const published = () => helper();
export const onlyTested = 1;
export const forgotten = () => onlyForgotten();
const onlyForgotten = () => onlyForgotten;
`,
    'packages/a/src/helper.ts':
      'export function helper() {}\nexport type Gone = Lost;\ntype Lost = 1;\n',
    'packages/a/src/kept.test.ts': "import { onlyTested } from './kept';\nuse(onlyTested);\n",
    'apps/web/package.json': '{"name":"web"}',
    'apps/web/index.html': '<script type="module" src="/src/main.ts"></script>',
    'apps/web/src/main.ts': `import { published } from '@x/a';
import './listens';
published();
new Worker(new URL('./worker.ts', import.meta.url));
`,
    'apps/web/src/worker.ts': 'const answer = 1;\npostMessage(answer);\n',
    'apps/web/src/listens.ts': `const stop = listen(() => handler());
const handler = () => 1;
const later = () => listen(idle);
const idle = () => 2;
class Kept { static made = register(entry); own = register(other); }
const entry = 3, other = 4;
`,
    'apps/web/src/orphan.ts': 'const alone = 1;\nuse(alone);\n',
  };
  const names = (options) =>
    unusedDeclarations(new Map(Object.entries(files)), options).map((f) => f.name);
  assert.deepEqual(names(), [
    ...['forgotten', 'onlyForgotten', 'Gone', 'Lost'],
    ...['later', 'idle', 'alone'],
  ]);
  assert.ok(names({ tests: false }).includes('onlyTested'));

  const repo = repository(t, { 'packages/a/src/index.ts': 'export const a = 1;\n' });
  repo.edit({ 'packages/a/src/left.ts': 'export const left = 1;\n' });
  assert.deepEqual(metrics(repo.run().totals.worse), ['unusedDeclarations']);
});

test('finds dependencies and style classes nothing names', () => {
  const files = new Map([
    [
      'packages/a/package.json',
      '{"dependencies":{"used":"1","used-more":"1","@x/ui":"1"},"peerDependencies":{"react":"1"}}',
    ],
    ['packages/a/src/x.ts', "import 'used/part'; element.className = `row row-${size}`;"],
    [
      'packages/a/src/x.css',
      '.row, .row-large > .gone { a: b } @media (width > 1.5rem) { .lost:hover { a: b } }',
    ],
    ['packages/a/src/x.test.ts', "find('.lost');"],
  ]);
  const names = (list) => list.map((item) => item.name);
  assert.deepEqual(names(unusedDependencies(files)), ['used-more', '@x/ui']);
  assert.deepEqual(names(unusedClasses(files)), ['gone', 'lost']);
});

test('reports a change: lines by kind, moved ones apart, and what the code holds', (t) => {
  const kept = 'export const answer = (a: number) => (a > 1 ? a : 0);\n';
  const repo = repository(t, {
    'packages/a/src/index.ts': `${kept}export interface Gone { value: number }\n`,
    'packages/a/src/index.test.ts': 'expect(answer(1)).toBe(0);\n',
  });
  repo.edit({
    'packages/a/package.json': '{"name":"@x/a","dependencies":{"one":"1"}}',
    'packages/a/src/index.ts': "export * from './b';\n",
    'packages/a/src/b.ts': kept,
    'packages/a/src/index.test.ts': null,
  });
  repo.commit();
  const { lines, before, after } = changeReport(repo.root, { base: 'HEAD~1' });
  assert.deepEqual(lines.product, { added: 2, removed: 2, moved: 1 });
  assert.deepEqual(lines.test, { added: 0, removed: 1, moved: 0 });
  assert.deepEqual([before.types, after.types], [1, 0]);
  assert.deepEqual([before.dependencies, after.dependencies], [0, 1]);
  assert.deepEqual([before.functions, after.functions], [1, 1]);
  assert.deepEqual([before.complexity, after.complexity], [2, 2]);
});
