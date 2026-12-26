import { isTest } from './files.mjs';
import { large, siteMetrics } from './measure.mjs';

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

/** Pairs functions of one name, the largest first, so that a moved function keeps its size. */
function pairByName(before, after, size) {
  const byName = Map.groupBy(before, (f) => f.name);
  const pairs = [];
  for (const [name, list] of Map.groupBy(after, (f) => f.name)) {
    const old = (byName.get(name) ?? []).toSorted((a, b) => b[size] - a[size]);
    list
      .toSorted((a, b) => b[size] - a[size])
      .forEach((now, index) => pairs.push({ was: old[index], now }));
  }
  return pairs;
}

/**
 * What a change made worse, whatever the totals say. `changes` holds the measured file before and
 * after ({ from, to, before, after }, each side undefined for a new or removed file); a place
 * that only moved between the changed files is no increase.
 */
export function compareChange(changes) {
  const findings = [];
  for (const metric of siteMetrics) {
    const count = (file) => file?.sites[metric]?.length ?? 0;
    const by = changes.reduce((sum, c) => sum + count(c.after) - count(c.before), 0);
    if (by <= 0) continue;
    const places = changes
      .filter((c) => count(c.after) > count(c.before))
      .map((c) => `${c.to}:${c.after.sites[metric].join(',')}`);
    findings.push({ metric, by, places });
  }
  for (const { to, before, after } of changes) {
    if (!after || after.lines <= large.fileLines) continue;
    const was = before?.lines ?? 0;
    const limit = was > large.fileLines ? was + growth.fileLines : large.fileLines;
    if (after.lines > limit)
      findings.push({ metric: 'fileLines', file: to, was, value: after.lines, limit });
  }
  const functions = (side) =>
    changes.filter((c) => !isTest(c.to ?? c.from)).flatMap((c) => c[side]?.functions ?? []);
  for (const [size, metric, start, step] of [
    ['lines', 'functionLines', large.functionLines, growth.functionLines],
    ['complexity', 'complexity', large.complexity, growth.complexity],
  ])
    for (const { was, now } of pairByName(functions('before'), functions('after'), size)) {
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

/**
 * Every raised limit needs its own new entry in `reviewed`, with the reason a reviewer reads.
 * Returns the entries this change adds and the raises that have none.
 */
export function compareBaselines(before, after) {
  const known = new Set((before?.reviewed ?? []).map((entry) => JSON.stringify(entry)));
  const added = after.reviewed.filter((entry) => !known.has(JSON.stringify(entry)));
  const problems = [];
  for (const entry of after.reviewed)
    if (!entry.metric || !Number.isFinite(entry.to) || !entry.reason?.trim() || !entry.issue)
      problems.push({ reason: 'an entry needs metric, to, reason and issue', entry });
  for (const [metric, limit] of Object.entries(before?.limits ?? {})) {
    if (!(metric in after.limits)) problems.push({ metric, reason: 'the limit was removed' });
    else if (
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
  return findings.filter((f) =>
    f.file
      ? !added.some(
          (e) => e.metric === f.metric && e.file === f.file && e.name === f.name && e.to >= f.value,
        )
      : // A place count: the limit itself was raised by at least as much, with its entry.
        !(
          added.some((e) => e.metric === f.metric && !e.file) &&
          after.limits[f.metric] - (before?.limits[f.metric] ?? 0) >= f.by
        ),
  );
}
