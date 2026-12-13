import { spawn } from 'node:child_process';
import { URL, fileURLToPath } from 'node:url';
import process from 'node:process';
import { Buffer } from 'node:buffer';
import { setTimeout, clearTimeout } from 'node:timers';

export class Failure extends Error {
  constructor(code, status = 400) {
    super(code);
    this.status = status;
  }
}
export const check = (ok, code, status) => {
  if (!ok) throw new Failure(code, status);
};
const worker = fileURLToPath(new URL('../../work/remote-host/worker.mjs', import.meta.url));
const sdk = fileURLToPath(new URL('../../work/remote-host/sdk/index.js', import.meta.url));
const maxBytes = 1024 * 1024;
const active = new Set();

export async function isolated(owner, job, signal) {
  check(!signal?.aborted, 'cancelled', 409);
  const input = JSON.stringify(job);
  check(Buffer.byteLength(input) <= maxBytes, 'resource-limit:input', 413);
  check(active.size < 2 && !active.has(owner), 'resource-limit:concurrency', 429);
  active.add(owner);
  try {
    return await new Promise((resolve, reject) => {
      // V8 reserves address space even in jitless mode. Bound data, address
      // space and CPU separately. The PID namespace dies with its last supervisor.
      const child = spawn(
        '/usr/bin/prlimit',
        [
          '--data=335544320:335544320',
          '--as=805306368:805306368',
          '--cpu=5:6',
          '--core=0:0',
          '--',
          '/usr/bin/bwrap',
          '--unshare-user',
          '--unshare-all',
          '--disable-userns',
          '--die-with-parent',
          '--new-session',
          '--cap-drop',
          'ALL',
          '--clearenv',
          '--setenv',
          'MALLOC_ARENA_MAX',
          '1',
          '--setenv',
          'UV_THREADPOOL_SIZE',
          '1',
          '--setenv',
          'TZ',
          'UTC',
          '--ro-bind',
          '/usr/lib/x86_64-linux-gnu',
          '/lib/x86_64-linux-gnu',
          '--symlink',
          'lib/x86_64-linux-gnu',
          '/lib64',
          '--ro-bind',
          process.execPath,
          '/node',
          '--ro-bind',
          worker,
          '/worker.mjs',
          '--ro-bind',
          sdk,
          '/sdk/index.js',
          '--remount-ro',
          '/',
          '--',
          '/node',
          '--jitless',
          '--v8-pool-size=1',
          '--no-addons',
          '--max-old-space-size=160',
          '/worker.mjs',
        ],
        { env: {}, stdio: ['pipe', 'pipe', 'ignore'] },
      );
      const chunks = [];
      let size = 0,
        stopped;
      const stop = (code) => {
        stopped ??= code;
        child.kill('SIGKILL');
      };
      const cancel = () => stop('cancelled');
      const timer = setTimeout(() => stop('resource-limit:time'), 10_000);
      signal?.addEventListener('abort', cancel, { once: true });
      child.on('error', () => {
        stopped = 'isolation-failed';
      });
      child.stdin.on('error', () => {
        stopped ??= 'worker-failed';
      });
      child.stdout.on('data', (chunk) => {
        size += chunk.length;
        if (size > maxBytes) stop('resource-limit:output');
        else chunks.push(chunk);
      });
      child.once('close', (code, sig) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', cancel);
        if (stopped || code !== 0)
          return reject(
            new Failure(
              stopped ?? (sig === 'SIGXCPU' ? 'resource-limit:cpu' : 'worker-failed'),
              503,
            ),
          );
        try {
          const reply = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (reply.error) reject(new Failure(reply.error));
          else resolve(reply);
        } catch {
          reject(new Failure('worker-failed', 503));
        }
      });
      child.stdin.end(input);
    });
  } finally {
    active.delete(owner);
  }
}
