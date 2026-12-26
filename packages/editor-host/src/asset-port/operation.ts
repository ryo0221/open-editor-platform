import type { HostAccess } from './runs';

/** A fresh check can narrow an in-flight operation without extending its original authorization. */
export function intersectAccess(before: HostAccess, after: HostAccess): HostAccess {
  const { signal } = before;
  return {
    expiresAt: Math.min(before.expiresAt, after.expiresAt),
    signal:
      signal && after.signal ? AbortSignal.any([signal, after.signal]) : (signal ?? after.signal),
  };
}

/** Keep Host I/O interruptible until its absolute deadline, including long deadlines. */
export function assetOperation(deadline: number, now: () => number, signals: AbortSignal[]) {
  const timer = new AbortController();
  let handle: ReturnType<typeof setTimeout> | undefined;
  function schedule() {
    const remaining = deadline - now();
    if (remaining <= 0) timer.abort();
    else handle = setTimeout(schedule, Math.min(remaining, 2 ** 31 - 1));
  }
  schedule();
  return {
    signal: AbortSignal.any([...signals, timer.signal]),
    dispose: () => clearTimeout(handle),
  };
}
