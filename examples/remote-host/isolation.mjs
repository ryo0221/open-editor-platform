import { constants } from 'node:os';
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

export function isolated(owner, job, signal) {
  return runWorker(worker, owner, job, signal);
}
// Only the Host supplies the executable. Never read it from a job.
export async function runWorker(entry, owner, job, signal) {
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
          entry,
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
        { env: {}, stdio: ['pipe', 'pipe', 'pipe'] },
      );
      // Drain stderr without returning worker diagnostics or buffering an unbounded stream.
      let diagnostics = '';
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (text) => {
        if (diagnostics.length < 8192) diagnostics += text.slice(0, 8192 - diagnostics.length);
      });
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
        if (stopped || code !== 0) {
          // bubblewrap can translate the child signal to a shell exit code.
          const cpu = sig === 'SIGXCPU' || code === 128 + constants.signals.SIGXCPU;
          // SIGABRT or SIGKILL alone cannot distinguish an allocation failure from a crash.
          const oom =
            /^(?:RangeError: Array buffer allocation failed|FATAL ERROR: .*out of memory|.*std::bad_alloc)/im.test(
              diagnostics,
            );
          return reject(
            new Failure(
              stopped ??
                (cpu ? 'resource-limit:cpu' : oom ? 'resource-limit:memory' : 'worker-failed'),
              503,
            ),
          );
        }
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
