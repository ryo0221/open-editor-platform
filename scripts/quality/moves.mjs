// Which findings a change adds, when code also moves between files. Everything rests on one pairing
// of removed and added rows, in which each row stands for one other row at most: so a copy is no
// move, and an improvement in one file never pays for a new problem in another.

/** Fewer equal rows in a row, or less text, are only alike: no proof that code moved. */
const least = { rows: 3, text: 40 };

const plain = (text) => text.replace(/^\s*export\s+(default\s+)?|\s+/g, '');
const byPlace = (a, b) => (a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1);
const placeOf = ({ file, line }) => `${file}\n${line}`;

/** The rows that hold text, in an order that does not depend on how the files were listed. */
const ordered = (rows) =>
  rows
    .map((row) => ({ ...row, text: plain(row.text) }))
    .filter((row) => row.text)
    .sort(byPlace);

/** Every run of equal rows, as long as it gets: where it starts on both sides, and its length. */
function equalRuns(removed, added) {
  const follows = (rows, at) => at > 0 && rows[at]?.block === rows[at - 1].block;
  /** Whether the pair one row further belongs to the same run. */
  const goesOn = (from, to) =>
    follows(removed, from) && follows(added, to) && removed[from].text === added[to].text;
  const places = Map.groupBy(removed.keys(), (at) => removed[at].text);
  const runs = [];
  for (const to of added.keys())
    for (const from of places.get(added[to].text) ?? []) {
      if (goesOn(from, to) && removed[from - 1].text === added[to - 1].text) continue;
      let length = 1;
      while (goesOn(from + length, to + length)) length++;
      runs.push({ from, to, length });
    }
  return runs;
}

/**
 * Pairs removed rows with the added rows they moved to, the longest runs first.
 * @param {{file: string, line: number, text: string, block: number}[]} removedRows rows of one
 *   `block` stand next to each other in one file
 * @returns {{was: object, now: object}[]} each row is in one pair at most
 */
export function matchMoves(removedRows, addedRows) {
  const removed = ordered(removedRows);
  const added = ordered(addedRows);
  const proves = ({ from, length }) =>
    length >= least.rows &&
    removed.slice(from, from + length).reduce((sum, row) => sum + row.text.length, 0) >= least.text;
  const longestLast = (a, b) => a.length - b.length || b.from - a.from || b.to - a.to;
  const runs = equalRuns(removed, added).filter(proves).sort(longestLast);
  const moved = new Map();
  const taken = new Set();
  const isFree = (from, to) => !moved.has(from) && !taken.has(to);
  while (runs.length) {
    const { from, to, length } = runs.pop();
    const free = [...Array(length).keys()].filter((at) => isFree(from + at, to + at));
    if (free.length === length)
      for (const at of free) {
        moved.set(from + at, to + at);
        taken.add(to + at);
      }
    else {
      // Others took some of its rows: each part that is left waits for its turn by its length.
      const parts = Map.groupBy(free, (at, index) => at - index);
      const left = [...parts.values()]
        .map((part) => ({ from: from + part[0], to: to + part[0], length: part.length }))
        .filter(proves);
      if (left.length) {
        runs.push(...left);
        runs.sort(longestLast);
      }
    }
  }
  return [...moved].map(([from, to]) => ({ was: removed[from], now: added[to] }));
}

/**
 * The findings that moved: each with the old one it was. More than half of the rows of both must be
 * the same code, and an old finding stands for one new one.
 */
function movedFindings(before, after, pairs) {
  const origin = new Map(pairs.map(({ was, now }) => [placeOf(now), was]));
  const candidates = after.flatMap((now) => {
    const rows = [];
    for (let line = now.line; line <= now.endLine; line++) {
      const was = origin.get(placeOf({ file: now.file, line }));
      if (was) rows.push(was);
    }
    if (!rows.length) return [];
    return before
      .filter((was) => was.rule === now.rule)
      .map((was) => {
        const shared = rows.filter(
          (row) => row.file === was.file && row.line >= was.line && row.line <= was.endLine,
        );
        const longer = Math.max(was.endLine - was.line, now.endLine - now.line) + 1;
        return { was, now, share: shared.length / longer };
      })
      .filter(({ share }) => share > 0.5);
  });
  candidates.sort((a, b) => b.share - a.share || byPlace(a.was, b.was) || byPlace(a.now, b.now));
  const used = new Set();
  return candidates.filter(({ was, now }) => {
    if (used.has(was) || used.has(now)) return false;
    used.add(was).add(now);
    return true;
  });
}

/**
 * The files that hold more findings of a rule than they may: as many as before, less those that
 * moved out, and those that moved in. All files together so never get more than there were.
 * @param {{rule: string, file: string, line: number, endLine: number}[]} before
 * @param {Map<string, string>} renamed the new path of a renamed file, by its old one
 */
export function addedFindings(before, after, pairs, renamed = new Map()) {
  const keyOf = ({ rule, file }) => `${rule}\n${file}`;
  const allowed = new Map();
  const allow = (key, count) => allowed.set(key, (allowed.get(key) ?? 0) + count);
  const old = before.map((was) => ({ ...was, now: renamed.get(was.file) ?? was.file }));
  for (const { rule, now } of old) allow(keyOf({ rule, file: now }), 1);
  for (const { was, now } of movedFindings(old, after, pairs)) {
    allow(keyOf({ rule: was.rule, file: was.now }), -1);
    allow(keyOf(now), 1);
  }
  return [...Map.groupBy(after, keyOf)]
    .map(([key, found]) => ({
      rule: found[0].rule,
      file: found[0].file,
      by: found.length - (allowed.get(key) ?? 0),
      lines: found.map(({ line }) => line).sort((a, b) => a - b),
    }))
    .filter(({ by }) => by > 0)
    .sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : 1));
}
