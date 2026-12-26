/**
 * One line for the requests of a view's material (#375, #374): shapes, fields and variants that
 * the Host may have to make, each possibly on a kernel of its own. Whoever asks, at most a few
 * run at a time, and a request nobody wants any more when its turn comes is not made at all.
 * It only decides when a request starts: what is asked, and what is kept of the answer, stays
 * with the caller. No clock, no store and no state of a view.
 */

/** How many requests of one source run at a time. */
export const requestsAtOnce = 2;

export interface RequestLine {
  /**
   * Adds a job. `first` puts it ahead of the ones waiting. `wanted` is asked when the job's turn
   * comes: where it says no, the job is dropped without being started.
   */
  (job: () => Promise<void>, first?: boolean, wanted?: () => boolean): void;
}

/**
 * A line of its own: at most `atOnce` jobs run at a time, in the order added. A job that throws
 * gives its turn back.
 */
export function turns(atOnce: number): RequestLine {
  const waiting: { job: () => Promise<void>; wanted?: () => boolean }[] = [];
  let running = 0;
  const next = () => {
    while (running < Math.max(1, atOnce) && waiting.length) {
      const { job, wanted } = waiting.shift()!;
      if (wanted && !wanted()) continue;
      running += 1;
      void Promise.resolve()
        .then(job)
        .catch(() => {})
        .then(() => {
          running -= 1;
          next();
        });
    }
  };
  return (job, first = false, wanted) => {
    if (first) waiting.unshift({ job, wanted });
    else waiting.push({ job, wanted });
    next();
  };
}

const lines = new WeakMap<object, RequestLine>();
/**
 * The one line of everything asked of `owner` (a view's source of material): every view that
 * reads from it waits in the same line, so together they never ask for more than
 * `requestsAtOnce` at a time.
 */
export function requestLineOf(owner: object): RequestLine {
  let line = lines.get(owner);
  if (!line) lines.set(owner, (line = turns(requestsAtOnce)));
  return line;
}

/** Takes out of `waiting` the entry whose place `n` is nearest to `at` (the earlier on a tie). */
export function takeNearest<T extends { n: number }>(waiting: T[], at: number): T | undefined {
  let best = -1;
  for (let i = 0; i < waiting.length; i += 1)
    if (best < 0 || Math.abs(waiting[i].n - at) < Math.abs(waiting[best].n - at)) best = i;
  return best < 0 ? undefined : waiting.splice(best, 1)[0];
}
