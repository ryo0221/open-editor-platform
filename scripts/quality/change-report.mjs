import console from 'node:console';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { changedFiles, git, isTest, isTypeScript, mergeBase, textAt } from './files.mjs';
import { large, measureFile } from './measure.mjs';

// What a pull request reports: lines, functions, types, dependencies and complexity before and
// after, over the files it changed. Lines that only moved to another file are told apart.
// Commit first: a file Git does not know yet has no lines in the diff.
//
//   npm run quality:report -- [--base <ref>]

const sum = (list, of) => list.reduce((total, item) => total + of(item), 0);
const isManifest = (path) => /(^|\/)package\.json$/.test(path);
/** Tests and what only tests use: fixtures and `testing` entries. */
const isTestCode = (path) => isTest(path) || /[/.-](testing|fixtures?)\b/.test(path);
const kindOf = (path) => {
  if (isTestCode(path)) return 'test';
  if (/^(apps|packages)\/.*\.([mc]?[tj]s|[tj]sx|css)$/.test(path)) return 'product';
  return /^scripts\/.*\.m?js$|\.py$/.test(path) ? 'tools' : 'other';
};

/** Added and removed lines, each side also without those the other side holds unchanged. */
export function changedLines(patch) {
  const lines = {};
  let kind;
  for (const line of patch.split('\n')) {
    const header = /^diff --git a\/.* b\/(.*)$/.exec(line);
    if (header) kind = lines[kindOf(header[1])] ??= { added: [], removed: [] };
    else if (/^\+(?!\+\+ )/.test(line)) kind.added.push(line.slice(1).trim());
    else if (/^-(?!-- )/.test(line)) kind.removed.push(line.slice(1).trim());
  }
  const all = Object.values(lines);
  const left = new Map();
  // Short lines (braces, `return;`) are everywhere: they tell nothing about a move.
  for (const { removed } of all)
    for (const line of removed) if (line.length > 8) left.set(line, (left.get(line) ?? 0) + 1);
  return Object.fromEntries(
    Object.entries(lines).map(([name, { added, removed }]) => {
      const moved = added.filter((line) => {
        const count = left.get(line) ?? 0;
        if (count) left.set(line, count - 1);
        return count > 0;
      }).length;
      return [name, { added: added.length, removed: removed.length, moved }];
    }),
  );
}

const dependenciesOf = (text) => {
  const { dependencies, devDependencies } = text ? JSON.parse(text) : {};
  return Object.keys({ ...dependencies, ...devDependencies }).length;
};

/** The figures of one side: `texts` holds the changed files as they are there. */
function figures(texts) {
  const measured = texts
    .filter(([path]) => isTypeScript(path) && !isTestCode(path))
    .map(([path, text]) => measureFile(path, text));
  const functions = measured.flatMap((file) => file.functions);
  return {
    functions: functions.length,
    types: sum(measured, (file) => file.types),
    dependencies: sum(texts, ([path, text]) => (isManifest(path) ? dependenciesOf(text) : 0)),
    complexity: sum(functions, (f) => f.complexity),
    complexFunctions: functions.filter((f) => f.complexity > large.complexity).length,
    longFunctions: functions.filter((f) => f.lines > large.functionLines).length,
  };
}

export function changeReport(root, { base = 'origin/main' } = {}) {
  const commit = mergeBase(root, base);
  const changes = changedFiles(root, commit, (path) => isTypeScript(path) || isManifest(path));
  const before = changes.filter((c) => c.from).map((c) => [c.from, textAt(root, commit, c.from)]);
  const after = changes
    .filter((c) => c.to)
    .map((c) => [c.to, readFileSync(join(root, c.to), 'utf8')]);
  return {
    lines: changedLines(git(root, 'diff', '-M', '--unified=0', commit)),
    before: figures(before),
    after: figures(after),
  };
}

const signed = (n) => (n > 0 ? `+${n}` : `${n}`).replace('-', '−');

export function toMarkdown({ lines, before, after }) {
  const names = { product: '製品コード', test: 'テストコード', tools: '検査・開発の道具' };
  const figure = {
    functions: '関数の数',
    types: '型・クラスの数',
    dependencies: 'package.json の依存の数',
    complexity: '循環的複雑度の合計',
    complexFunctions: `複雑度が ${large.complexity} を超える関数`,
    longFunctions: `${large.functionLines} 行を超える関数`,
  };
  return [
    '| 行数 | 追加 | 削除 | 純増減 | 追加のうち移しただけの行 |',
    '| --- | ---: | ---: | ---: | ---: |',
    ...Object.entries(names).map(([kind, name]) => {
      const { added, removed, moved } = lines[kind] ?? { added: 0, removed: 0, moved: 0 };
      return `| ${name} | ${added} | ${removed} | ${signed(added - removed)} | ${moved} |`;
    }),
    '',
    '| 変更したファイルの製品コード | 前 | 後 | 増減 |',
    '| --- | ---: | ---: | ---: |',
    ...Object.entries(figure).map(
      ([key, name]) =>
        `| ${name} | ${before[key]} | ${after[key]} | ${signed(after[key] - before[key])} |`,
    ),
  ].join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { base: { type: 'string' } } });
  console.log(toMarkdown(changeReport(process.cwd(), values)));
}
