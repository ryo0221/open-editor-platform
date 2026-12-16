import { classFor } from '../../../templates.mjs';
import { spawn } from 'node:child_process';
import { URL, fileURLToPath } from 'node:url';
import process from 'node:process';
import { Buffer } from 'node:buffer';
export const limits = () =>
  Object.fromEntries(
    ['globalDay', 'globalMonth', 'personDay', 'personMonth'].map((g) => [
      g,
      { storageBytes: 64 * 1024 * 1024, wallMs: 600000 },
    ]),
  );
const path = (p) => fileURLToPath(new URL(p, import.meta.url));
export function supervise(
  job,
  entry = path('../../../../../work/remote-host/worker.mjs'),
  entries,
) {
  return launch(job, entry, [classFor(job.kind, entries)]);
}

export function superviseShape(document, entry, dir) {
  return launch(document, entry, [dir, 'heavy']);
}

function launch(job, entry, args) {
  return new Promise((resolve, reject) => {
    const child = spawn('python3', ['-B', path('local.py'), entry, process.execPath, ...args], {
      env: { PATH: process.env.PATH },
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    const chunks = [];
    child.stdout.on('data', (chunk) => chunks.push(chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      try {
        if (code !== 0) throw Error('supervisor-failed');
        resolve(JSON.parse(Buffer.concat(chunks).toString()));
      } catch (e) {
        reject(e);
      }
    });
    child.stdin.end(JSON.stringify(job));
  });
}

export function storage() {
  let rows = new Map(),
    last = Promise.resolve();
  return {
    get: (key) => globalThis.structuredClone(rows.get(key)),
    attempts: () => [...rows.keys()].filter((key) => key.startsWith('attempt:')).length,
    transaction(fn) {
      const work = last.then(async () => {
        const next = globalThis.structuredClone(rows);
        const result = await fn({
          get: (key) => next.get(key),
          put: (key, value) => next.set(key, value),
        });
        rows = next;
        return result;
      });
      last = work.catch(() => {});
      return work;
    },
  };
}
