import console from 'node:console';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { findingsOf, git, readChange } from './change.mjs';
import { matchMoves } from './moves.mjs';
import { code, qualityRules } from './rules.mjs';

// What a pull request reports: lines, functions, types, dependencies and complexity before and
// after, over the files it changed. Lines that only moved to another file are told apart.
//
//   npm run quality:report -- [--base <ref>]

const large = { complexity: 20, lines: 100 };
const sum = (numbers) => numbers.reduce((total, number) => total + number, 0);
const isManifest = (path) => /(^|\/)package\.json$/.test(path);
/** Tests and what only tests use: fixtures and `testing` entries. */
const isTestCode = (path) => /\.(test|spec)\.|(^|\/)tests?\/|[/.-](testing|fixtures?)\b/.test(path);
const kindOf = (path) => {
  if (isTestCode(path)) return 'test';
  if (/^(apps|packages)\/.*\.([mc]?[tj]s|[tj]sx|css)$/.test(path)) return 'product';
  return /^scripts\/.*\.m?js$|\.py$/.test(path) ? 'tools' : 'other';
};

/** Added and removed lines of each kind of file; `moved` are the added ones that were elsewhere. */
export function changedLines({ removed, added }) {
  const lines = {};
  const count = (rows, side) => {
    for (const { file } of rows)
      (lines[kindOf(file)] ??= { added: 0, removed: 0, moved: 0 })[side]++;
  };
  count(added, 'added');
  count(removed, 'removed');
  count(
    matchMoves(removed, added).map(({ now }) => now),
    'moved',
  );
  return lines;
}

const dependenciesOf = (text) => {
  const { dependencies, devDependencies } = JSON.parse(text);
  return Object.keys({ ...dependencies, ...devDependencies }).length;
};

/** Every function with its complexity, and every type: rules that allow none report them all. */
const counting = [
  {
    ...qualityRules[0],
    files: [`**/${code}`],
    rules: {
      'quality/complexity-20': ['error', 0],
      'quality/function-100-lines': ['error', { max: large.lines, IIFEs: true }],
      'no-restricted-syntax': [
        'error',
        ':matches(TSInterfaceDeclaration, TSTypeAliasDeclaration, ClassDeclaration, TSEnumDeclaration)',
      ],
    },
  },
];

/** The figures of one side: `texts` holds the changed files as they are there. */
async function figures(root, texts) {
  const files = [...texts];
  const product = new Map(
    files.filter(([file]) => /\.([cm]?[jt]s|[jt]sx)$/.test(file) && kindOf(file) === 'product'),
  );
  const found = Map.groupBy(await findingsOf(root, product, counting), ({ rule }) => rule);
  const complexities = (found.get('quality/complexity-20') ?? []).map(({ message }) =>
    Number(/complexity of (\d+)/.exec(message)[1]),
  );
  return {
    functions: complexities.length,
    types: found.get('no-restricted-syntax')?.length ?? 0,
    dependencies: sum(
      files.filter(([file]) => isManifest(file)).map(([, text]) => dependenciesOf(text)),
    ),
    complexity: sum(complexities),
    complexFunctions: complexities.filter((complexity) => complexity > large.complexity).length,
    longFunctions: found.get('quality/function-100-lines')?.length ?? 0,
  };
}

export async function changeReport(root, base) {
  const change = readChange(root, git(root, 'merge-base', base, 'HEAD').trim());
  const [before, after] = await Promise.all([
    figures(root, change.before),
    figures(root, change.after),
  ]);
  return { lines: changedLines(change), before, after };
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
    longFunctions: `${large.lines} 行を超える関数`,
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
  const { values } = parseArgs({ options: { base: { type: 'string', default: 'origin/main' } } });
  console.log(toMarkdown(await changeReport(process.cwd(), values.base)));
}
