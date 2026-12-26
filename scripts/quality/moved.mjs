// Tells code that moved from code that is only alike. What one file lost excuses what another
// gained only when it is the same code; otherwise an improvement would hide a new problem.

/** From this many equal characters around a place on (spaces aside), it is the same place. */
const sameRun = 100;
/** Formatting and `export` change in a move: neither counts. */
const plain = (text) => text.replace(/\bexport\b|\s+/g, '').replace(/,(?=[)\]}])/g, '');

const equalFromStart = (a, b) => {
  let count = 0;
  while (count < a.length && a[count] === b[count]) count++;
  return count;
};
const reversed = (text) => [...text].reverse().join('');

/** One place a metric counts, with the code it stands in. */
function placeAt(file, line) {
  const { rows } = file;
  const near = 40;
  const holds = (f) => f.name !== '(anonymous)' && f.line <= line && line < f.line + f.lines;
  const row = rows[line - 1];
  return {
    line,
    own: plain(row).length,
    from: plain(rows.slice(line - 1, line + near).join('\n')),
    until: reversed(plain(rows.slice(Math.max(0, line - 1 - near), line - 1).join('\n'))),
    // The named functions around it, and the line itself when it declares something at the top.
    units: [
      ...file.functions
        .filter(holds)
        .map((f) => `${f.name} ${plain(rows.slice(f.line - 1, f.line - 1 + f.lines).join('\n'))}`),
      ...(/^(export )?(const|let|type|interface|class|function) .*;$/.test(row)
        ? [plain(row)]
        : []),
    ],
  };
}
const samePlace = (a, b) => {
  if (a.units.some((unit) => b.units.includes(unit))) return true;
  const ahead = equalFromStart(a.from, b.from);
  return ahead >= a.own && ahead + equalFromStart(a.until, b.until) >= sameRun;
};

/** The places of each side with no equal one on the other side. */
function unmatched(before, after) {
  const gone = [...before];
  const fresh = after.filter((place) => {
    const index = gone.findIndex((old) => samePlace(old, place));
    if (index >= 0) gone.splice(index, 1);
    return index < 0;
  });
  return { gone, fresh };
}

/**
 * The files that hold more places of a metric than before, without the places that moved there
 * from another changed file. A file gives away no more places than it has fewer of now.
 */
export function risenPlaces(changes, metric) {
  const places = (file) => (file?.sites[metric] ?? []).map((line) => placeAt(file, line));
  const count = (file) => file?.sites[metric]?.length ?? 0;
  const givers = changes
    .filter((c) => count(c.before) > count(c.after))
    .map((c) => ({
      left: count(c.before) - count(c.after),
      gone: unmatched(places(c.before), places(c.after)).gone,
    }));
  const take = (place) => {
    for (const giver of givers) {
      const index = giver.left ? giver.gone.findIndex((old) => samePlace(old, place)) : -1;
      if (index < 0) continue;
      giver.gone.splice(index, 1);
      giver.left--;
      return true;
    }
    return false;
  };
  return changes.flatMap(({ to, before, after }) => {
    const was = count(before);
    const value = count(after);
    let by = value - was;
    if (by <= 0) return [];
    const { fresh } = unmatched(places(before), places(after));
    const added = fresh.filter((place) => {
      const moved = by > 0 && take(place);
      if (moved) by--;
      return !moved;
    });
    return by ? [{ metric, file: to, was, value, by, lines: added.map((p) => p.line) }] : [];
  });
}

/** This many rows in a line that are the same are moved code; fewer are only alike. */
const sameRows = 5;
/** Every run of that many rows in a file (empty ones aside), with the lines it covers. */
function runsOf(file) {
  const rows = (file?.rows ?? [])
    .map((row, index) => ({ text: plain(row), line: index + 1 }))
    .filter((row) => row.text);
  return rows.slice(sameRows - 1).map((last, index) => ({
    key: rows
      .slice(index, index + sameRows)
      .map((row) => row.text)
      .join('\n'),
    first: rows[index].line,
    last: last.line,
  }));
}
/** The runs with no equal one on the other side. */
function runsWithout(runs, other) {
  const left = Map.groupBy(other, (run) => run.key);
  return runs.filter((run) => !left.get(run.key)?.pop());
}

/**
 * How many lines of each file over `start` came out of another changed file that was over `start`
 * itself, by the path of now. A file gives away no more lines than it has fewer of now.
 */
export function movedLines(changes, start) {
  const givers = changes
    .filter(({ before, after }) => before?.lines > start && before.lines > (after?.lines ?? 0))
    .map(({ before, after }) => ({
      left: before.lines - (after?.lines ?? 0),
      gone: Map.groupBy(runsWithout(runsOf(before), runsOf(after)), (run) => run.key),
    }));
  const moved = new Map();
  if (!givers.length) return moved;
  for (const { to, before, after } of changes) {
    if (!(after?.lines > start)) continue;
    const fresh = runsWithout(runsOf(after), runsOf(before));
    // Each run and each line counts once, whoever else had it too.
    const taken = new Set();
    const lines = new Set();
    let count = 0;
    for (const giver of givers) {
      const known = lines.size;
      for (const run of fresh) {
        if (taken.has(run) || !giver.gone.get(run.key)?.pop()) continue;
        taken.add(run);
        for (let line = run.first; line <= run.last; line++) lines.add(line);
      }
      const given = Math.min(lines.size - known, giver.left);
      giver.left -= given;
      count += given;
    }
    moved.set(to, count);
  }
  return moved;
}

const rowsOf = (file, f) =>
  file.rows
    .slice(f.line - 1, f.line - 1 + f.lines)
    .map(plain)
    .filter((row) => /\w/.test(row));
/** Whether at least half of a function's lines are still in another one. */
function isKeptIn(rows, other) {
  const left = Map.groupBy(other, (row) => row);
  const kept = rows.filter((row) => left.get(row)?.pop() !== undefined).length;
  return kept > 0 && kept * 2 >= rows.length;
}

/**
 * Each function that is over `start` now, with the one it was before: of the same file, or moved
 * from another changed file. A function of before stands for one function of now.
 */
export function pairLarge(changes, size, start) {
  const used = new Set();
  const pairs = [];
  const open = [];
  for (const { before, after } of changes)
    for (const now of (after?.functions ?? []).toSorted((a, b) => b[size] - a[size])) {
      if (now[size] <= start) break;
      const rows = rowsOf(after, now);
      const alike = (file) =>
        (file?.functions ?? []).filter((f) => f.name === now.name && f.scope === now.scope);
      const own = alike(before);
      // Rewritten, it is still the same one where no other has its name.
      const only = now.name !== '(anonymous)' && own.length === 1 && alike(after).length === 1;
      const was =
        own
          .filter((f) => !used.has(f))
          .toSorted((a, b) => b[size] - a[size])
          .find((f) => isKeptIn(rowsOf(before, f), rows)) ?? (only ? own[0] : undefined);
      if (was) used.add(was);
      if (was?.[size] > start) pairs.push({ was, now });
      else open.push({ was, now, rows });
    }
  const gone = changes.flatMap(({ before, after }) =>
    (before?.functions ?? [])
      .filter((f) => f[size] > start && !used.has(f))
      .map((f) => ({ f, rows: rowsOf(before, f), after })),
  );
  const waiting = new Set(open.map(({ now }) => now));
  const around = (a, b) => a.line <= b.line && b.line + b.lines <= a.line + a.lines;
  /** Whether the old file still has it, in a function that is not looking for its own old one. */
  const stays = (old, now) =>
    old.after?.functions.some(
      (f) =>
        !waiting.has(f) &&
        !(f.path === now.path && (around(f, now) || around(now, f))) &&
        isKeptIn(old.rows, rowsOf(old.after, f)),
    );
  // A rename where it stands comes before a move to another file.
  for (const inPlace of [true, false])
    for (const item of open) {
      if (item.from) continue;
      const index = gone.findIndex(
        (old) =>
          (old.after?.functions.includes(item.now) ?? false) === inPlace &&
          isKeptIn(old.rows, item.rows) &&
          !stays(old, item.now),
      );
      if (index >= 0) item.from = gone.splice(index, 1)[0].f;
    }
  pairs.push(...open.map(({ was, from, now }) => ({ was: from ?? was, now })));
  return pairs;
}
