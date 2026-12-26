import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ESLint } from 'eslint';
import ts from 'typescript';
import tseslint from 'typescript-eslint';
import { code, longestFile, qualityRules } from './rules.mjs';

export const git = (root, ...args) =>
  execFileSync('git', ['-c', 'core.quotePath=false', ...args], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 1 << 28,
  });

/** The rows of a patch without context, each with its file, line and block of neighbours. */
function readPatch(patch) {
  const change = { removed: [], added: [], renamed: new Map() };
  let from, to, oldLine, newLine;
  let block = 0;
  const name = (line) =>
    line.endsWith('/dev/null') ? undefined : line.slice(6).replace(/\t$/, '');
  for (const line of patch.split('\n')) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (line.startsWith('diff --git ')) oldLine = undefined;
    else if (hunk) {
      [oldLine, newLine] = [Number(hunk[1]), Number(hunk[2])];
      block++;
    } else if (oldLine === undefined) {
      if (line.startsWith('rename from ')) from = line.slice(12);
      if (line.startsWith('rename to ')) change.renamed.set(from, line.slice(10));
      if (line.startsWith('--- ')) from = name(line);
      if (line.startsWith('+++ ')) to = name(line);
    } else if (line[0] === '-')
      change.removed.push({ file: from, line: oldLine++, text: line.slice(1), block });
    else if (line[0] === '+')
      change.added.push({ file: to, line: newLine++, text: line.slice(1), block });
  }
  return change;
}

/** What a change is read for: code, styles and package manifests. */
const isCode = (path) => /\.([cm]?[jt]s|[jt]sx|py|css)$|(^|\/)package\.json$/.test(path);

const rowsOf = (text) => text.replace(/\n$/, '').split('\n');

/** What differs between `commit` and the working tree, files Git does not know yet included. */
export function readChange(root, commit) {
  const format = [
    '--unified=0',
    '--no-color',
    '--no-ext-diff',
    '--src-prefix=a/',
    '--dst-prefix=b/',
  ];
  const change = readPatch(git(root, 'diff', '--find-renames', ...format, commit));
  const list = (...args) =>
    git(root, ...args)
      .split('\0')
      .filter(isCode);
  const untracked = list('ls-files', '-z', '--others', '--exclude-standard');
  for (const file of untracked)
    rowsOf(readFileSync(join(root, file), 'utf8')).forEach((text, index) =>
      change.added.push({ file, line: index + 1, text, block: file }),
    );
  const names = (filter) =>
    list('diff', '-z', '--name-only', '--no-renames', `--diff-filter=${filter}`, commit);
  return {
    ...change,
    before: new Map(names('MD').map((file) => [file, git(root, 'show', `${commit}:${file}`)])),
    after: new Map(
      [...names('MA'), ...untracked].map((file) => [file, readFileSync(join(root, file), 'utf8')]),
    ),
  };
}

const isLinted = (path) => /\.([cm]?[jt]s|[jt]sx|py)$/.test(path);

/**
 * The findings of the quality rules in some files, also those a comment hides from `npm run lint`.
 * @param {Map<string, string>} texts by path
 */
export async function findingsOf(root, texts, rules = qualityRules) {
  const eslint = new ESLint({
    cwd: root,
    overrideConfigFile: true,
    allowInlineConfig: false,
    overrideConfig: [
      { files: [`**/${code}`], languageOptions: { parser: tseslint.parser } },
      ...rules,
    ],
  });
  const findings = [];
  for (const [file, text] of texts) {
    if (!isLinted(file)) continue;
    const lines = rowsOf(text).length;
    const wholeFile = { rule: 'max-lines', file, line: 1, endLine: lines };
    // ESLint reads no Python; its files have the same limit.
    if (file.endsWith('.py')) {
      if (lines > longestFile) findings.push(wholeFile);
      continue;
    }
    const [result] = await eslint.lintText(text, { filePath: join(root, file) });
    for (const { fatal, ruleId: rule, line, endLine = line, message } of result?.messages ?? []) {
      if (fatal) throw new Error(`${file}:${line}: ${message}`);
      findings.push(rule === 'max-lines' ? wholeFile : { rule, file, line, endLine, message });
    }
  }
  return findings;
}

/** The lines of the declaration of `name` in a file; none for a name that is only passed on. */
export function declarationIn(file, text, name) {
  if (text === undefined || !isLinted(file) || file.endsWith('.py')) return undefined;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found = source.statements.find((statement) =>
    (statement.declarationList?.declarations ?? [statement]).some(
      (declaration) => declaration.name?.getText(source) === name,
    ),
  );
  if (!found) return undefined;
  const lineAt = (position) => source.getLineAndCharacterOfPosition(position).line + 1;
  return { line: lineAt(found.getStart(source)), endLine: lineAt(found.end) };
}
