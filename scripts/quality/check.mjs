import console from 'node:console';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  compareBaselines,
  compareChange,
  compareTotals,
  readBaseline,
  withoutReviewed,
} from './compare.mjs';
import { findCycles } from './cycles.mjs';
import { findDuplicates } from './duplicates.mjs';
import { changedFiles, linkedFiles, mergeBase, textAt, workingFiles } from './files.mjs';
import { measureFile, summarize } from './measure.mjs';
import { unusedClasses, unusedDependencies } from './unused-parts.mjs';
import { unusedDeclarations } from './unused.mjs';

// Fails when the code gets worse, over the whole repository or in this change alone.
// See docs/quality/quality-check.md.
//
//   npm run check:quality -- [--base <ref>] [--update] [--json <file>]

const baselinePath = 'scripts/quality/baseline.json';

function manifests(root) {
  const found = new Map();
  for (const group of ['apps', 'packages'])
    for (const name of readdirSync(join(root, group))) {
      const path = join(root, group, name, 'package.json');
      if (!existsSync(path)) continue;
      const manifest = JSON.parse(readFileSync(path, 'utf8'));
      found.set(manifest.name, { ...manifest, dir: `${group}/${name}` });
    }
  return found;
}

/** Every figure of the working tree. */
export function measureRepository(root) {
  const files = workingFiles(root);
  const measured = new Map([...files].map(([path, text]) => [path, measureFile(path, text)]));
  const { limits, trends } = summarize(measured);
  const duplicates = findDuplicates(files);
  const cycles = findCycles(files, manifests(root));
  const linked = linkedFiles(root);
  const unused = {
    unusedDeclarations: unusedDeclarations(linked),
    unusedDependencies: unusedDependencies(linked),
    unusedClasses: unusedClasses(linked),
  };
  const members = (groups) => groups.reduce((sum, group) => sum + group.length, 0);
  return {
    measured,
    duplicates,
    cycles,
    unused,
    limits: {
      ...limits,
      duplicatesPer10000: duplicates.per10000,
      copiedFunctionGroups: duplicates.copies.length,
      filesInCycles: members(cycles.files),
      packagesInCycles: members(cycles.packages),
      ...Object.fromEntries(Object.entries(unused).map(([metric, list]) => [metric, list.length])),
    },
    trends,
  };
}

/** The change since `commit`, each file measured on both sides. */
function measureChange(root, commit, measured) {
  return changedFiles(root, commit).map(({ from, to }) => {
    const text = from && textAt(root, commit, from);
    return {
      from,
      to,
      before: text === undefined ? undefined : measureFile(from, text),
      after: to && measured.get(to),
    };
  });
}

const describe = (f) => {
  if (f.by) return `${f.metric}: +${f.by} (${f.file}:${f.lines.join(',')})`;
  const place = f.file
    ? ` ${f.file}${f.line ? `:${f.line}` : ''}${f.name ? ` ${f.name}` : ''}`
    : '';
  return `${f.metric}${place}: ${f.was === undefined ? '' : `${f.was} -> `}${f.value} (limit ${f.limit ?? f.reason})`;
};

export function check(root, { base = 'origin/main', update = false } = {}) {
  const file = join(root, baselinePath);
  const { baseline, problems: wrong } = readBaseline(readFileSync(file, 'utf8'));
  const commit = mergeBase(root, base);
  const old = textAt(root, commit, baselinePath);
  const before = old && readBaseline(old).baseline;
  const result = measureRepository(root);
  const totals = compareTotals(result.limits, baseline.limits);
  const { added, problems } = compareBaselines(before, baseline);
  const changes = measureChange(root, commit, result.measured);
  const change = withoutReviewed(compareChange(changes), added, before, baseline);
  // Only ever lower: raising a limit is an edit by hand, with its reviewed entry.
  if (update && !wrong.length && totals.better.length) {
    for (const { metric, value } of totals.better) baseline.limits[metric] = value;
    writeFileSync(file, `${JSON.stringify(baseline, null, 2)}\n`);
  }
  return { ...result, commit, changes, totals, change, added, problems: [...wrong, ...problems] };
}

function report(result) {
  const { limits, trends, commit, changes, totals, change, added, problems } = result;
  console.log(`Quality: ${changes.length} changed files since ${commit.slice(0, 7)}`);
  for (const [name, value] of Object.entries({ ...limits, ...trends }))
    console.log(`  ${name} ${value}`);
  const list = (title, items) => {
    if (!items.length) return;
    console.log(`\n${title}`);
    for (const item of items) console.log(`  ${item}`);
  };
  list('Worse over the whole repository:', totals.worse.map(describe));
  const changed = new Set(changes.map((c) => c.to));
  if (totals.worse.some((w) => w.metric === 'copiedFunctionGroups'))
    list(
      'Copied functions in the changed files:',
      result.duplicates.copies
        .filter((group) => group.some((f) => changed.has(f.path)))
        .map((group) => group.map((f) => `${f.path}:${f.line} ${f.name}`).join(' = ')),
    );
  if (totals.worse.some((w) => w.metric.endsWith('InCycles')))
    list(
      'Cycles through the changed files:',
      result.cycles.files
        .filter((group) => group.some((path) => changed.has(path)))
        .map((group) => group.join(', ')),
    );
  for (const [metric, found] of Object.entries(result.unused))
    if (totals.worse.some((w) => w.metric === metric))
      list(
        `Nothing uses (${metric}):`,
        found.map((f) => `${f.path}${f.line ? `:${f.line}` : ''} ${f.name}`),
      );
  list('Worse in this change:', change.map(describe));
  list(
    'Baseline:',
    problems.map((p) => `${p.metric ?? JSON.stringify(p.entry)}: ${p.reason}`),
  );
  list(
    'REVIEW NEEDED, raised on purpose by this change:',
    added.map(
      (e) => `${e.metric}${e.file ? ` ${e.file}` : ''} to ${e.to} (${e.issue}): ${e.reason}`,
    ),
  );
  list(
    'Better than recorded (npm run check:quality -- --update lowers the limits):',
    totals.better.map((b) => `${b.metric}: ${b.limit} -> ${b.value}`),
  );
  const failed = totals.worse.length + change.length + problems.length > 0;
  console.log(failed ? '\nFAIL: see docs/quality/quality-check.md' : '\nPASS');
  return failed;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: { base: { type: 'string' }, update: { type: 'boolean' }, json: { type: 'string' } },
  });
  const result = check(process.cwd(), values);
  if (values.json) {
    const { commit, limits, trends, totals, change, problems, unused } = result;
    const kept = { commit, limits, trends, worse: totals.worse, change, problems, unused };
    writeFileSync(values.json, `${JSON.stringify(kept, null, 2)}\n`);
  }
  process.exitCode = report(result) ? 1 : 0;
}
