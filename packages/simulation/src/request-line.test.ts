import { describe, expect, it } from 'vitest';
import { requestLineOf, requestsAtOnce, takeNearest, turns } from './request-line';

describe('the line of the requests of a view', () => {
  it('asks for the material of the frames a few at a time, and stops when it is no longer wanted', async () => {
    let running = 0;
    let most = 0;
    const done: number[] = [];
    const line = turns(2);
    const job = (n: number) => async () => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((r) => setTimeout(r, 1));
      running -= 1;
      done.push(n);
    };
    // Two callers add to the same line (the first pass and the frames asked again): together
    // they never run more than two, and a job put first goes ahead of the ones waiting.
    for (const n of [0, 1, 2, 3, 4]) line(job(n));
    line(job(9), true);
    line(job(5));
    await new Promise((r) => setTimeout(r, 60));
    expect(most).toBe(2);
    expect([...done].sort()).toEqual([0, 1, 2, 3, 4, 5, 9]);
    expect(done.indexOf(9)).toBeLessThan(done.indexOf(2));
    // A job that throws gives its turn back.
    const after: number[] = [];
    const one = turns(1);
    one(async () => {
      throw new Error('refused');
    });
    one(async () => void after.push(1));
    await new Promise((r) => setTimeout(r, 5));
    expect(after).toEqual([1]);
    // A job nobody wants when its turn comes is not started, and the next takes the turn.
    const started: number[] = [];
    const busy = turns(1);
    let wanted = true;
    busy(async () => {
      wanted = false;
      await new Promise((r) => setTimeout(r, 2));
    });
    busy(
      async () => void started.push(1),
      false,
      () => wanted,
    );
    busy(async () => void started.push(2));
    await new Promise((r) => setTimeout(r, 10));
    expect(started).toEqual([2]);
    // Everything asked of one source waits in one line; another source has its own.
    const source = {};
    expect(requestLineOf(source)).toBe(requestLineOf(source));
    expect(requestLineOf({})).not.toBe(requestLineOf(source));
    expect(requestsAtOnce).toBe(2);
    // Which frame a turn asks for is decided when the turn comes: the one nearest to the frame
    // looked at then, so a frame moved to while the pass runs is not left behind the rest.
    const waiting = [0, 1, 2, 3, 4, 5, 6, 7].map((n) => ({ n }));
    expect(takeNearest(waiting, 7)?.n).toBe(7);
    expect(takeNearest(waiting, 7)?.n).toBe(6);
    expect(takeNearest(waiting, 0)?.n).toBe(0);
    expect(takeNearest(waiting, 0)?.n).toBe(1);
    expect(takeNearest(waiting, 3)?.n).toBe(3);
    expect(waiting.map((w) => w.n)).toEqual([2, 4, 5]);
    expect(takeNearest([], 0)).toBeUndefined();
  });
});
