import { spawnSync } from 'node:child_process';
import console from 'node:console';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { findingsOf, git, readChange } from './change.mjs';
import { addedFindings, matchMoves } from './moves.mjs';

// Fails when this change makes the code worse: `npm run lint` keeps every file from gaining
// findings, this looks at what moved, at what ESLint cannot see (knip, jscpd) and at the records.
// See docs/quality/quality-check.md.
//
//   npm run check:quality -- [--base <ref>]

const reviewedFile = 'scripts/quality/reviewed.json';
const knipRecord = '.knip-suppressions.json';

/** The JSON of a file in the working tree or, with a commit, at that commit. */
function readJson(root, file, commit) {
  if (!commit)
    return existsSync(join(root, file))
      ? JSON.parse(readFileSync(join(root, file), 'utf8'))
      : undefined;
  const known = git(root, 'ls-tree', '--name-only', commit, '--', file).trim();
  return known ? JSON.parse(git(root, 'show', `${commit}:${file}`)) : undefined;
}

/** The exceptions this change adds: those of earlier changes have done their work. */
export function newExceptions(before = [], after = []) {
  const known = new Set(before.map((entry) => JSON.stringify(entry)));
  const added = after.filter((entry) => !known.has(JSON.stringify(entry)));
  const isComplete = ({ rule, file, by, reason, issue }) =>
    [rule, file, reason, issue].every((text) => typeof text === 'string' && text.trim()) &&
    Number.isSafeInteger(by) &&
    by > 0;
  return { added: added.filter(isComplete), wrong: added.filter((entry) => !isComplete(entry)) };
}

/** What the record of knip holds more than before; the same name in another file has moved. */
export function addedToRecord(before, after, renamed = new Map()) {
  const now = (path) => renamed.get(path) ?? path;
  // The name of a file or a cycle is made of paths, and a cycle starts at the first of them.
  const entries = (record, pathOf = (path) => path) =>
    Object.entries(record?.suppressions ?? {}).flatMap(([file, byRule]) =>
      Object.entries(byRule).flatMap(([rule, names]) =>
        Object.keys(names).map((name) => {
          const paths = name.split(' → ').map(pathOf).sort();
          return rule === 'cycles'
            ? { rule, file: paths[0], name: paths.join(' → ') }
            : { rule, file: pathOf(file), name: paths[0] };
        }),
      ),
    );
  const without = (list, others, keyOf) => {
    const left = Map.groupBy(others, keyOf);
    return list.filter((entry) => !left.get(keyOf(entry))?.pop());
  };
  const here = ({ rule, file, name }) => `${rule}\n${file}\n${name}`;
  const anywhere = ({ rule, name }) => `${rule}\n${name}`;
  const [old, current] = [entries(before, now), entries(after)];
  const added = without(without(current, old, here), without(old, current, here), anywhere);
  return [...Map.groupBy(added, ({ rule, file }) => `${rule}\n${file}`).values()].map((group) => ({
    rule: group[0].rule,
    file: group[0].file,
    by: group.length,
    names: group.map(({ name }) => name),
  }));
}

/** Runs a tool of this repository. */
const run = (root, tool, ...args) =>
  spawnSync('npx', ['--no-install', tool, ...args], { cwd: root, encoding: 'utf8' });

/** All the copied code jscpd finds. */
function readClones(root) {
  const folder = mkdtempSync(join(tmpdir(), 'clones-'));
  try {
    const { status, stderr } = run(root, 'jscpd', '--reporters', 'json', '--output', folder);
    if (status !== 0) throw new Error(`jscpd: ${stderr}`);
    return JSON.parse(readFileSync(join(folder, 'jscpd-report.json'), 'utf8')).duplicates;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/**
 * The clones a change wrote: more than half of the rows on one side are new and moved from nowhere.
 * One that is new to jscpd may only be what is left of a longer one.
 */
export function writtenClones(clones, addedRows, pairs) {
  const placeOf = ({ file, line }) => `${file}\n${line}`;
  const written = new Set(addedRows.map(placeOf));
  for (const { now } of pairs) written.delete(placeOf(now));
  const isWritten = ({ name: file, start, end }) => {
    let rows = 0;
    for (let line = start; line <= end; line++) if (written.has(placeOf({ file, line }))) rows++;
    return rows > (end - start + 1) / 2;
  };
  const found = clones.flatMap(({ firstFile, secondFile }) => {
    const [side, other] = isWritten(firstFile) ? [firstFile, secondFile] : [secondFile, firstFile];
    return isWritten(side)
      ? [{ file: side.name, name: `line ${side.start} as ${other.name}:${other.start}` }]
      : [];
  });
  return [...Map.groupBy(found, ({ file }) => file)].map(([file, group]) => ({
    rule: 'clones',
    file,
    by: group.length,
    names: group.map(({ name }) => name),
  }));
}

/** What this change adds, by the rules of ESLint, the record of knip and `clones`, less its exceptions. */
export async function checkChange(root, commit, clones = []) {
  const change = readChange(root, commit);
  const [before, after] = await Promise.all([
    findingsOf(root, change.before),
    findingsOf(root, change.after),
  ]);
  const { added, wrong } = newExceptions(
    readJson(root, reviewedFile, commit),
    readJson(root, reviewedFile),
  );
  const allowed = ({ rule, file, by }) =>
    added.some((entry) => entry.rule === rule && entry.file === file && entry.by >= by);
  const record = readJson(root, knipRecord, commit);
  const pairs = matchMoves(change.removed, change.added);
  const found = [
    ...addedFindings(before, after, pairs, change.renamed),
    ...writtenClones(clones, change.added, pairs),
    // Nothing to compare with in the change that starts the record.
    ...(record ? addedToRecord(record, readJson(root, knipRecord), change.renamed) : []),
  ];
  return { worse: found.filter((entry) => !allowed(entry)), exceptions: added, wrong };
}

async function main() {
  const { values } = parseArgs({ options: { base: { type: 'string', default: 'origin/main' } } });
  const root = process.cwd();
  const commit = git(root, 'merge-base', values.base, 'HEAD').trim();
  const { worse, exceptions, wrong } = await checkChange(root, commit, readClones(root));
  for (const { rule, file, by, lines, names } of worse)
    console.log(
      `WORSE ${rule} +${by} ${file}: ${names?.join(', ') ?? `lines ${lines.join(', ')}`}`,
    );
  for (const entry of wrong)
    console.log(
      `WRONG ${reviewedFile} ${JSON.stringify(entry)}: needs rule, file, by, reason, issue`,
    );
  for (const { rule, file, by, reason, issue } of exceptions)
    console.log(`REVIEW NEEDED ${rule} +${by} ${file} (${issue}): ${reason}`);
  // Its report says what to remove, or that the record holds more than there is.
  const knip = run(root, 'knip', '--no-progress', '--check-suppressions');
  if (knip.status !== 0) console.log(knip.stdout + knip.stderr);
  const passed = !worse.length && !wrong.length && knip.status === 0;
  console.log(passed ? 'PASS' : 'FAIL: see docs/quality/quality-check.md');
  return passed ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = await main();
