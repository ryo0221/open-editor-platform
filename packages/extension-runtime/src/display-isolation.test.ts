import { describe, expect, it, vi } from 'vitest';

const forks: { env?: Record<string, string>; stdio?: unknown }[] = [];
vi.mock('node:child_process', async (load) => {
  const real = await load<typeof import('node:child_process')>();
  return {
    ...real,
    fork: (...args: Parameters<typeof real.fork>) => {
      forks.push((args[2] ?? {}) as (typeof forks)[number]);
      return real.fork(...args);
    },
  };
});

describe('display isolation child', () => {
  it('starts with none of the Host environment and no inherited output streams', async () => {
    process.env.OEP_ISOLATION_PARENT_SECRET = 'parent-only';
    try {
      const { runIsolatedDisplay } = await import('./display-isolation');
      expect(
        await runIsolatedDisplay('export function outline() { return ["ok"]; }', 'outline', [{}]),
      ).toEqual({ ok: true, value: ['ok'] });
      expect(forks).toHaveLength(1);
      expect(forks[0].env).toEqual({ UV_THREADPOOL_SIZE: '1' });
      expect(forks[0].stdio).toEqual(['ignore', 'ignore', 'ignore', 'ipc']);
    } finally {
      delete process.env.OEP_ISOLATION_PARENT_SECRET;
    }
  });
});
