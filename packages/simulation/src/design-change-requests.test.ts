import { describe, expect, it } from 'vitest';
import { askChangeComparisons } from './design-change-requests';
import { turns } from './request-line';

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('the requests behind the faces a changed dimension moves', () => {
  /** A source that counts what is out at a time. */
  const counting = () => {
    const seen = { out: 0, most: 0, asked: [] as string[] };
    const request = async (name: string) => {
      seen.asked.push(name);
      seen.out += 1;
      seen.most = Math.max(seen.most, seen.out);
      await pause(3);
      seen.out -= 1;
      return name;
    };
    return { seen, request };
  };

  it('never has more than two requests out, the shape of the parent included', async () => {
    const { seen, request } = counting();
    const line = turns(2);
    const done: [string, string][] = [];
    askChangeComparisons(line, {
      parameterIds: ['t', 'rib', 'r', 'toString'],
      before: () => request('parent'),
      variant: (id) => request(`variant:${id}`),
      compare: (was, is) => `${was}|${is}`,
      wanted: () => true,
      failed: () => 'failed',
      done: (id, result) => done.push([id, result]),
    });
    // Another view asks of the same source meanwhile (the replay's frames): the same line.
    for (const n of [0, 1, 2]) line(async () => void (await request(`frame:${n}`)));
    await pause(80);
    expect(seen.most).toBe(2);
    expect(seen.asked.filter((a) => a === 'parent')).toHaveLength(1);
    expect(seen.asked[0]).toBe('parent');
    expect(done).toEqual(['t', 'rib', 'r', 'toString'].map((id) => [id, `parent|variant:${id}`]));
    expect(seen.asked).toHaveLength(8);
  });

  it('asks first for the dimension looked at, and for nothing once it is not wanted', async () => {
    const { seen, request } = counting();
    let focus: string | undefined = 'r';
    let wanted = true;
    const done: string[] = [];
    askChangeComparisons(turns(2), {
      parameterIds: ['t', 'rib', 'r', 'w'],
      before: () => request('parent'),
      variant: (id) => request(`variant:${id}`),
      compare: (was, is) => `${was}|${is}`,
      first: () => focus,
      wanted: () => wanted,
      failed: () => 'failed',
      done: (id) => {
        done.push(id);
        // Left after the first answer: what still waits is not asked.
        focus = undefined;
        wanted = false;
      },
    });
    await pause(60);
    expect(done).toEqual(['r']);
    expect(seen.most).toBeLessThanOrEqual(2);
    // The parent, the dimension looked at, and at most the one already out beside it.
    expect(seen.asked.slice(0, 2)).toEqual(['parent', 'variant:r']);
    expect(seen.asked.length).toBeLessThanOrEqual(3);

    // Left before the first turn came: nothing at all is asked, the parent's shape neither.
    const idle = counting();
    const busy = turns(1);
    let still = true;
    busy(async () => {
      still = false;
      await pause(2);
    });
    askChangeComparisons(busy, {
      parameterIds: ['t', 'rib'],
      before: () => idle.request('parent'),
      variant: (id) => idle.request(id),
      compare: () => '',
      wanted: () => still,
      failed: () => 'failed',
      done: () => {},
    });
    await pause(20);
    expect(idle.seen.asked).toEqual([]);
  });

  it('takes a request that throws, at once or later, as a comparison that failed', async () => {
    const done: [string, string][] = [];
    askChangeComparisons<string, string>(turns(2), {
      parameterIds: ['t', 'rib'],
      before: async () => 'parent',
      variant: (id) => {
        if (id === 't') throw new Error('refused at once');
        return Promise.reject(new Error('refused later'));
      },
      compare: (was, is) => `${was}|${is}`,
      wanted: () => true,
      failed: () => 'failed',
      done: (id, result) => done.push([id, result]),
    });
    await pause(20);
    expect(done).toEqual([
      ['t', 'parent|failed'],
      ['rib', 'parent|failed'],
    ]);
  });
});
