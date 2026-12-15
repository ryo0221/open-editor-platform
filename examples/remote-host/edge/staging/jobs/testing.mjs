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
  return new Promise((resolve, reject) => {
    const child = spawn(
      'python3',
      ['-B', path('local.py'), entry, process.execPath, classFor(job.kind, entries)],
      {
        env: { PATH: process.env.PATH },
        stdio: ['pipe', 'pipe', 'inherit'],
      },
    );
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
