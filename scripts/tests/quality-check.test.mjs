import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, URL } from 'node:url';
import { ESLint } from 'eslint';
import { changeReport } from '../quality/change-report.mjs';
import { findingsOf } from '../quality/change.mjs';
import { checkChange, newExceptions, writtenClones } from '../quality/check.mjs';

const here = fileURLToPath(new URL('../..', import.meta.url));
const calls = (count, name = 'step') =>
  Array.from({ length: count }, (_, index) => `  ${name}(${index}, 'text');\n`).join('');
const long = (name, count = 120) => `export function ${name}() {\n${calls(count, name)}}\n`;
const reviewedFile = 'scripts/quality/reviewed.json';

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
  git('init', '-q');
  edit(files);
  git('add', '-A');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'x');
  const worse = async () =>
    (await checkChange(root, 'HEAD')).worse.map(({ rule, file, by }) => `${rule} +${by} ${file}`);
  return { root, git, edit, worse };
}

// Put together here, so that this file holds no such comment itself.
const off = ['eslint', 'disable'].join('-');

test('each rule finds what it is for, in product or test code', async () => {
  const branches = (count) => 'if (a()) b();\n'.repeat(count);
  const texts = new Map([
    [
      'packages/a/src/a.tsx',
      `// ${off}
const a = value as unknown as string;
const b = value as unknown;
const c = JSON.parse(text) as Config;
const d: unknown = JSON.parse(text);
load().catch(() => {});
load().catch(() => undefined);
load().catch((error) => report(error));
new Worker(url);
new globalThis.Worker(url);
it.skip('is no test here', () => {});
`,
    ],
    ['packages/a/src/large.ts', long('large', 420)],
    ['packages/a/src/complex.ts', `function complex() {\n${branches(101)}}\n`],
    ['packages/a/src/fine.ts', `function fine() {\n${branches(19)}${calls(79)}}\n`],
    ['packages/a/src/lines.ts', '\n'.repeat(1001)],
    ['scripts/lines.py', 'x = 1\n'.repeat(1001)],
    ['scripts/fine.py', 'x = 1\n'.repeat(1000)],
    [
      'packages/a/src/a.test.ts',
      `it.skip('a', () => {});
test.each([1]).only('b', () => {});
describe.each\`x\`('c', () => {});
await page.waitForTimeout(100);
const a = value as unknown as string;
`,
    ],
  ]);
  const found = await findingsOf(here, texts);
  const count = Object.fromEntries(
    [...Map.groupBy(found, ({ rule, file }) => `${file} ${rule}`)].map(([key, { length }]) => [
      key.replace('packages/a/src/', '').replace('quality/', ''),
      length,
    ]),
  );
  assert.deepEqual(count, {
    'a.tsx double-cast': 1,
    'a.tsx unchecked-json': 1,
    'a.tsx silent-catch': 2,
    'a.tsx worker-start': 2,
    'a.tsx suppression': 1,
    'large.ts function-100-lines': 1,
    'large.ts function-200-lines': 1,
    'large.ts function-400-lines': 1,
    'complex.ts function-100-lines': 1,
    'complex.ts complexity-20': 1,
    'complex.ts complexity-50': 1,
    'complex.ts complexity-100': 1,
    'lines.ts max-lines': 1,
    'scripts/lines.py max-lines': 1,
    'a.test.ts test-skip': 1,
    'a.test.ts fixed-wait': 1,
  });
});

test('the configuration of `npm run lint` checks product, test and tool code by these rules', async () => {
  const eslint = new ESLint({ cwd: here });
  const rulesOf = async (file) => {
    const { rules } = await eslint.calculateConfigForFile(join(here, file));
    return Object.keys(rules).filter((name) => /^quality\/|^max-lines$/.test(name));
  };
  const everywhere = ['max-lines', 'quality/suppression'];
  const all = ['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs'];
  for (const file of [...all.map((type) => `apps/a/src/a.${type}`), 'scripts/quality/moves.mjs'])
    assert.equal((await rulesOf(file)).length, everywhere.length + 10, file);
  for (const file of ['packages/a/src/a.test.ts', 'tests/e2e/a.spec.ts'])
    assert.deepEqual(
      (await rulesOf(file)).sort(),
      [...everywhere, 'quality/fixed-wait', 'quality/test-skip'].sort(),
    );
});

test('a new finding shows, also beside an improvement, in a new file and behind a comment', async (t) => {
  const { edit, worse } = repository(t, {
    'packages/a/src/a.ts': `${long('one')}${long('two')}`,
    'packages/a/src/b.ts': 'export const b = 1;\n',
  });
  assert.deepEqual(await worse(), []);
  edit({
    'packages/a/src/a.ts': long('one'),
    'packages/a/src/b.ts': `/* ${off} */\nexport const b = 1;\n${long('three')}`,
    'packages/a/src/new.ts': long('four'),
    'apps/a/src/new.jsx': `const view = <p>text</p>;\n${long('five')}`,
  });
  assert.deepEqual(await worse(), [
    'quality/function-100-lines +1 apps/a/src/new.jsx',
    'quality/function-100-lines +1 packages/a/src/b.ts',
    'quality/function-100-lines +1 packages/a/src/new.ts',
    'quality/suppression +1 packages/a/src/b.ts',
  ]);
});

test('code that moved between files, or whose file has a new name, is no increase', async (t) => {
  const { git, edit, worse } = repository(t, {
    'packages/a/src/a.ts': `${long('one')}${long('two')}`,
    'packages/a/src/name.ts': long('three'),
    'packages/a/src/日本.ts': long('four'),
  });
  edit({
    'packages/a/src/a.ts': long('one'),
    'packages/a/src/two.ts': `// Moved.\n${long('two').replace('export ', '')}`,
  });
  git('mv', 'packages/a/src/name.ts', 'packages/a/src/other.ts');
  git('mv', 'packages/a/src/日本.ts', 'packages/a/src/日本 語.ts');
  assert.deepEqual(await worse(), []);
  edit({ 'packages/a/src/copy.ts': long('two') });
  assert.deepEqual(await worse(), ['quality/function-100-lines +1 packages/a/src/two.ts']);
});

test('a function that got longer or more complex than its limit shows', async (t) => {
  const body = 'if (a()) b();\n'.repeat(19);
  const { edit, worse } = repository(t, {
    'packages/a/src/a.ts': long('one', 98),
    'packages/a/src/b.ts': `function two() {\n${body}}\n`,
  });
  edit({
    'packages/a/src/a.ts': long('one', 99),
    'packages/a/src/b.ts': `function two() {\n${body}if (a()) b();\n}\n`,
  });
  assert.deepEqual(await worse(), [
    'quality/complexity-20 +1 packages/a/src/b.ts',
    'quality/function-100-lines +1 packages/a/src/a.ts',
  ]);
});

test('small files made one large one, and two parts still too large, show', async (t) => {
  const { edit, worse } = repository(t, {
    'packages/a/src/a.ts': calls(600, 'a'),
    'packages/a/src/b.ts': calls(600, 'b'),
    'packages/a/src/large.ts': calls(3000, 'c'),
  });
  edit({
    'packages/a/src/a.ts': calls(600, 'a') + calls(600, 'b'),
    'packages/a/src/b.ts': null,
    'packages/a/src/large.ts': calls(1100, 'c'),
    'packages/a/src/part.ts': calls(3000, 'c').split('\n').slice(1100).join('\n'),
  });
  assert.deepEqual(await worse(), [
    'max-lines +1 packages/a/src/a.ts',
    'max-lines +1 packages/a/src/large.ts',
  ]);
});

test('an exception is complete, holds for one file and rule, and only in the change that adds it', async (t) => {
  const entry = {
    rule: 'quality/function-100-lines',
    file: 'packages/a/src/a.ts',
    by: 1,
    reason: 'A table reads best in one piece.',
    issue: '#1',
  };
  const { edit, worse } = repository(t, { 'packages/a/src/a.ts': '' });
  edit({ 'packages/a/src/a.ts': long('one'), [reviewedFile]: JSON.stringify([entry]) });
  assert.deepEqual(await worse(), []);
  edit({ 'packages/a/src/a.ts': long('one') + long('two') });
  assert.deepEqual(await worse(), ['quality/function-100-lines +2 packages/a/src/a.ts']);
  edit({ 'packages/a/src/a.ts': '', 'packages/a/src/b.ts': long('one') });
  assert.deepEqual(await worse(), ['quality/function-100-lines +1 packages/a/src/b.ts']);

  assert.deepEqual(newExceptions([entry], [entry]), { added: [], wrong: [] });
  const wrong = [
    { ...entry, reason: ' ' },
    { ...entry, issue: undefined },
    ...[0, -1, 1.5, '1', null, Infinity].map((by) => ({ ...entry, by })),
  ];
  assert.deepEqual(newExceptions([], wrong), { added: [], wrong });
});

const recordFile = '.knip-suppressions.json';
/** The record of knip: file → rule → names. */
const knipRecord = (byFile) => {
  const named = (names) => Object.fromEntries(names.map((name) => [name, {}]));
  const suppressions = Object.fromEntries(
    Object.entries(byFile).map(([file, byRule]) => [
      file,
      Object.fromEntries(Object.entries(byRule).map(([rule, names]) => [rule, named(names)])),
    ]),
  );
  return JSON.stringify({ version: 1, suppressions });
};

test('an unused name in another file is no increase only where its code moved there', async (t) => {
  const [a, b, c] = ['a', 'b', 'c'].map((name) => `packages/a/src/${name}.ts`);
  const helper = (step, count = 8) => long('helper', count).replaceAll('helper(', `${step}(`);
  const types = (field) =>
    `export interface Kept {\n  ${field}One: string;\n  ${field}Two: string;\n}\n`;
  const { edit, worse } = repository(t, {
    [a]: `export const a = 1;\n${long('helper', 8)}${types('kept')}`,
    [b]: 'export const b = 1;\n',
    [recordFile]: knipRecord({ [a]: { exports: ['helper'], types: ['Kept'] } }),
  });
  assert.deepEqual(await worse(), []);

  // Another declaration of the name, while the old one goes away.
  edit({
    [a]: `export const a = 1;\n${types('kept')}`,
    [b]: `export const b = 1;\n${helper('other')}`,
    [recordFile]: knipRecord({ [a]: { types: ['Kept'] }, [b]: { exports: ['helper'] } }),
  });
  assert.deepEqual(await worse(), [`exports +1 ${b}`]);

  // The declarations themselves, and then a second one of the name.
  const moved = `export const b = 1;\n${long('helper', 8)}${types('kept')}`;
  const both = { exports: ['helper'], types: ['Kept'] };
  edit({ [a]: 'export const a = 1;\n', [b]: moved, [recordFile]: knipRecord({ [b]: both }) });
  assert.deepEqual(await worse(), []);
  edit({
    [c]: helper('other'),
    [recordFile]: knipRecord({ [b]: both, [c]: { exports: ['helper'] } }),
  });
  assert.deepEqual(await worse(), [`exports +1 ${c}`]);

  // Only the code beside it moved.
  edit({
    [a]: `export const a = 1;\n${types('kept')}`,
    [b]: `export const b = 1;\n${long('helper', 8).replace('helper()', 'used()')}${helper('other')}`,
    [c]: null,
    [recordFile]: knipRecord({ [a]: { types: ['Kept'] }, [b]: { exports: ['helper'] } }),
  });
  assert.deepEqual(await worse(), [`exports +1 ${b}`]);
});

test('a name without a declaration to compare is an increase in another file', async (t) => {
  const [a, b] = ['packages/a/package.json', 'packages/b/package.json'];
  const manifest = (...names) =>
    JSON.stringify({ dependencies: Object.fromEntries(names.map((name) => [name, '1'])) }, null, 2);
  const list = (...names) => `export { ${names.join(', ')} } from './x';\n`;
  const [c, d] = ['packages/a/src/c.ts', 'packages/a/src/d.ts'];
  const { edit, worse } = repository(t, {
    [a]: manifest('x', 'y', 'z'),
    [b]: manifest('y', 'z'),
    [c]: list('one', 'two'),
    [d]: list('three'),
    [recordFile]: knipRecord({ [a]: { dependencies: ['x'] }, [c]: { exports: ['one'] } }),
  });
  edit({
    [a]: manifest('y', 'z'),
    [b]: manifest('x', 'y', 'z'),
    [c]: list('two'),
    [d]: list('one', 'three'),
    [recordFile]: knipRecord({ [b]: { dependencies: ['x'] }, [d]: { exports: ['one'] } }),
  });
  assert.deepEqual(await worse(), [`dependencies +1 ${b}`, `exports +1 ${d}`]);
});

test('another name in the same file, a file and a cycle: only a new path is the same one', async (t) => {
  const [a, b, c] = ['a', 'b', 'c'].map((name) => `packages/a/src/${name}.ts`);
  const { git, edit, worse } = repository(t, {
    [a]: `${long('one', 8)}${long('two', 8)}`,
    [b]: long('three', 8),
    [recordFile]: knipRecord({
      [a]: { exports: ['one'], cycles: [`${a} → ${b}`] },
      [b]: { files: [b] },
    }),
  });
  edit({ [recordFile]: knipRecord({ [a]: { exports: ['two'] } }) });
  assert.deepEqual(await worse(), [`exports +1 ${a}`]);

  const z = 'packages/a/src/0.ts';
  git('mv', b, z);
  const renamed = { [z]: { files: [z], cycles: [`${z} → ${a}`] } };
  edit({ [recordFile]: knipRecord({ [a]: { exports: ['one'] }, ...renamed }) });
  assert.deepEqual(await worse(), []);
  edit({
    [recordFile]: knipRecord({
      [z]: { ...renamed[z], cycles: [`${z} → ${a}`, `${z} → ${c}`] },
      [c]: { files: [c] },
    }),
  });
  assert.deepEqual(await worse(), [`cycles +1 ${z}`, `files +1 ${c}`]);
});

test('a clone counts where the change wrote more than half of a side', () => {
  const clone = (first, start, second) => ({
    firstFile: { name: first, start, end: start + 9 },
    secondFile: { name: second, start: 1, end: 10 },
  });
  const rows = (file, from, count) =>
    Array.from({ length: count }, (_, index) => ({ file, line: from + index }));
  const found = (added, moved = []) =>
    writtenClones(
      [clone('a.ts', 5, 'b.ts')],
      added,
      moved.map((now) => ({ now })),
    ).map(({ file, by }) => `${file} +${by}`);
  assert.deepEqual(found([]), []);
  assert.deepEqual(found(rows('a.ts', 1, 9)), []); // Half of it: rows 5 to 9.
  assert.deepEqual(found(rows('a.ts', 1, 10)), ['a.ts +1']);
  assert.deepEqual(found(rows('b.ts', 1, 10)), ['b.ts +1']);
  assert.deepEqual(found(rows('b.ts', 1, 10), rows('b.ts', 1, 5)), []);
});

test('ESLint takes no wrong or raised count from the record for the real one', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'suppressions-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  symlinkSync(join(here, 'node_modules'), join(root, 'node_modules'));
  writeFileSync(
    join(root, 'eslint.config.mjs'),
    "export default [{ rules: { 'no-var': 'error' } }];",
  );
  writeFileSync(join(root, 'a.mjs'), 'var a;\nvar b;\n');
  const lint = (count) => {
    writeFileSync(
      join(root, 'eslint-suppressions.json'),
      `{"a.mjs":{"no-var":{"count":${count}}}}`,
    );
    try {
      execFileSync('npx', ['eslint', '.'], { cwd: root, stdio: 'pipe' });
      return 'passes';
    } catch {
      return 'fails';
    }
  };
  assert.equal(lint('2'), 'passes');
  for (const count of ['1', '3', '999', '2.5', '-1', 'null', '1e999'])
    assert.equal(lint(count), 'fails', count);
});

test('reports a change: lines by kind, moved ones apart, and what the code holds', async (t) => {
  const { root, edit } = repository(t, {
    'packages/a/package.json': '{"dependencies":{"x":"1","y":"1"}}',
    'packages/a/src/a.ts': `type A = string;\n${long('one')}${long('two', 10)}`,
    'packages/a/src/a.test.ts': calls(3),
  });
  edit({
    'packages/a/package.json': '{"dependencies":{"x":"1"}}',
    'packages/a/src/a.ts': long('two', 10),
    'packages/a/src/b.ts': long('one'),
    'packages/a/src/a.test.ts': `${calls(3)}${calls(2, 'more')}`,
    'scripts/tool.mjs': 'a();',
  });
  assert.deepEqual(await changeReport(root, 'HEAD'), {
    lines: {
      product: { added: 122, removed: 123, moved: 122 },
      test: { added: 2, removed: 0, moved: 0 },
      tools: { added: 1, removed: 0, moved: 0 },
      other: { added: 1, removed: 1, moved: 0 },
    },
    before: {
      functions: 2,
      types: 1,
      dependencies: 2,
      complexity: 2,
      complexFunctions: 0,
      longFunctions: 1,
    },
    after: {
      functions: 2,
      types: 0,
      dependencies: 1,
      complexity: 2,
      complexFunctions: 0,
      longFunctions: 1,
    },
  });
});
