import { isTest } from './files.mjs';
import { large, siteMetrics } from './measure.mjs';
import { movedLines, pairLarge, risenPlaces } from './moved.mjs';

/** How far something already large may grow in one change before it asks for a review. */
export const growth = { fileLines: 100, functionLines: 50, complexity: 10 };

/** The totals against the recorded limits. */
export function compareTotals(current, limits) {
  const worse = [];
  const better = [];
  for (const [metric, value] of Object.entries(current)) {
    if (!(metric in limits)) worse.push({ metric, value, reason: 'no recorded limit' });
    else if (value > limits[metric]) worse.push({ metric, value, limit: limits[metric] });
    else if (value < limits[metric]) better.push({ metric, value, limit: limits[metric] });
  }
  return { worse, better };
}

/**
 * What a change made worse, whatever the totals say. `changes` holds the measured file before and
 * after ({ from, to, before, after }, each side undefined for a new or removed file). Each file is
 * judged on its own: only code that moved between the changed files is no increase.
 */
export function compareChange(changes) {
  const findings = siteMetrics.flatMap((metric) => risenPlaces(changes, metric));
  const moved = movedLines(changes, large.fileLines);
  for (const { to, before, after } of changes) {
    if (!after || after.lines <= large.fileLines) continue;
    const was = before?.lines ?? 0;
    const limit = was > large.fileLines ? was + growth.fileLines : large.fileLines;
    if (after.lines - (moved.get(to) ?? 0) > limit)
      findings.push({ metric: 'fileLines', file: to, was, value: after.lines, limit });
  }
  const product = changes.filter((c) => !isTest(c.to ?? c.from));
  for (const [size, metric, start, step] of [
    ['lines', 'functionLines', large.functionLines, growth.functionLines],
    ['complexity', 'complexity', large.complexity, growth.complexity],
  ])
    for (const { was, now } of pairLarge(product, size, start)) {
      const old = was?.[size] ?? 0;
      const limit = old > start ? old + step : start;
      if (now[size] > limit)
        findings.push({
          metric,
          file: now.path,
          line: now.line,
          name: now.name,
          was: old,
          value: now[size],
          limit,
        });
    }
  return findings;
}

/** What a baseline must hold to be compared with: a wrong value would let everything pass. */
const isLimit = (value) => Number.isSafeInteger(value) && value >= 0;
function wrongValues({ limits, reviewed }) {
  const wrong = [];
  for (const [metric, value] of Object.entries(limits))
    if (!isLimit(value))
      wrong.push({
        metric,
        reason: `${typeof value === 'number' ? value : JSON.stringify(value)} is no limit: use a whole number from 0 up`,
      });
  for (const entry of reviewed)
    if (!entry?.metric || !isLimit(entry.to) || !entry.reason?.trim?.() || !entry.issue)
      wrong.push({ reason: 'an entry needs metric, to, reason and issue', entry });
  return wrong;
}

/** The text of baseline.json as limits and reviewed entries, and what is wrong with its shape. */
export function readBaseline(text) {
  const { limits, reviewed } = JSON.parse(text) ?? {};
  const isObject = !!limits && typeof limits === 'object' && !Array.isArray(limits);
  const problems = [];
  if (!isObject) problems.push({ metric: 'limits', reason: 'must be an object' });
  if (!Array.isArray(reviewed)) problems.push({ metric: 'reviewed', reason: 'must be a list' });
  const baseline = {
    limits: isObject ? limits : {},
    reviewed: Array.isArray(reviewed) ? reviewed : [],
  };
  return { baseline, problems: [...problems, ...wrongValues(baseline)] };
}

/**
 * Every raised limit needs its own new entry in `reviewed`, with the reason a reviewer reads.
 * Returns the entries this change adds and the raises that have none.
 */
export function compareBaselines(before, after) {
  const known = new Set((before?.reviewed ?? []).map((entry) => JSON.stringify(entry)));
  const added = after.reviewed.filter((entry) => !known.has(JSON.stringify(entry)));
  const problems = [];
  for (const [metric, limit] of Object.entries(before?.limits ?? {})) {
    if (!(metric in after.limits)) problems.push({ metric, reason: 'the limit was removed' });
    else if (
      isLimit(after.limits[metric]) &&
      after.limits[metric] > limit &&
      !added.some((e) => e.metric === metric && !e.file && e.to === after.limits[metric])
    )
      problems.push({
        metric,
        reason: `raised from ${limit} to ${after.limits[metric]} without a reviewed entry`,
      });
  }
  return { added, problems };
}

/** The findings no entry added by this change allows. */
export function withoutReviewed(findings, added, before, after) {
  const open = findings.filter(
    (f) =>
      !added.some(
        (e) => e.metric === f.metric && e.file === f.file && e.name === f.name && e.to >= f.value,
      ),
  );
  // A limit raised with its entry allows as many new places as it was raised by, in all files.
  const raised = (metric) =>
    added.some((e) => e.metric === metric && !e.file)
      ? after.limits[metric] - (before?.limits[metric] ?? 0)
      : 0;
  const risen = (metric) =>
    open.reduce((sum, f) => sum + (f.metric === metric ? (f.by ?? 0) : 0), 0);
  return open.filter((f) => !f.by || risen(f.metric) > raised(f.metric));
}
