import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const git = (root, ...args) =>
  execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 });

export const isTest = (path) => /\.(test|spec)\.|(^|\/)tests?\//.test(path);
export const isTypeScript = (path) => /\.tsx?$/.test(path) && !path.endsWith('.d.ts');
/** The source files the quality figures are about: written here, no generated declarations. */
export const isMeasured = (path) =>
  /\.(tsx?|mjs|py)$/.test(path) && !path.endsWith('.d.ts') && !path.includes('/fixtures/owd-');

/** Every measured file of the working tree (tracked or new), with its text. */
export function workingFiles(root) {
  const names = git(root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard')
    .split('\0')
    .filter((path) => path && isMeasured(path) && existsSync(join(root, path)));
  return new Map([...new Set(names)].sort().map((path) => [path, read(root, path)]));
}
const read = (root, path) => readFileSync(join(root, path), 'utf8');

/** The commit this work started from. */
export const mergeBase = (root, base) => git(root, 'merge-base', base, 'HEAD').trim();

/** The text of a file at a commit, or undefined when the commit has no such file. */
export function textAt(root, commit, path) {
  if (!git(root, 'ls-tree', '--name-only', commit, '--', path).trim()) return undefined;
  return git(root, 'show', `${commit}:${path}`);
}

/**
 * The files (`keep`: the measured ones) that differ from `commit`, new and uncommitted ones included. A renamed
 * file is one entry: `from` is its old path.
 */
export function changedFiles(root, commit, keep = isMeasured) {
  const fields = git(root, 'diff', '--name-status', '-M', '-z', commit).split('\0');
  const changes = [];
  while (fields.length > 1) {
    const status = fields.shift();
    const from = fields.shift();
    const to = /^[RC]/.test(status) ? fields.shift() : from;
    changes.push({
      from: status === 'A' || status[0] === 'C' ? undefined : from,
      to: status === 'D' ? undefined : to,
    });
  }
  const untracked = git(root, 'ls-files', '-z', '--others', '--exclude-standard').split('\0');
  for (const to of untracked.filter(Boolean)) changes.push({ from: undefined, to });
  return changes.filter(({ from, to }) => keep(to ?? from));
}

/** Every file that names code: sources of any kind, package manifests, pages and styles. */
export function linkedFiles(root) {
  const names = git(root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard')
    .split('\0')
    .filter((path) => /\.([mc]?[tj]s|[tj]sx|html|css)$|(^|\/)package\.json$/.test(path));
  return new Map(
    [...new Set(names)]
      .filter((path) => existsSync(join(root, path)))
      .map((path) => [path, read(root, path)]),
  );
}
