// Local-only candidate. Keep build.sh, the release pins and the development
// directory unchanged even when the Wasm stays identical and only JS changes.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { cadKernelBuild as spec } from './build.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../..');
export function candidateConfig(source) {
  const marker = /^ {2}emccFlags:$/gm;
  if (source.match(marker)?.length !== 1 || source.includes('DYNAMIC_EXECUTION'))
    throw Error('Review the CAD compiler options before building a CSP candidate');
  return source.replace(marker, '  emccFlags:\n    - -sDYNAMIC_EXECUTION=0');
}

export async function buildCandidate(out, run = execFileSync) {
  const config = candidateConfig(await readFile(join(here, spec.config), 'utf8'));
  await mkdir(dirname(out), { recursive: true });
  await mkdir(out); // Refuse a stale build, including a symlink.
  const recipe = await mkdtemp(join(tmpdir(), 'cad-csp-'));
  try {
    for (const file of ['build.sh', 'build.mjs', 'patch-destructors.py', 'sort-link-order.py'])
      await copyFile(join(here, file), join(recipe, file));
    await writeFile(join(recipe, spec.config), config);
    await run('sh', [join(recipe, 'build.sh'), out], { stdio: 'inherit' });
  } finally {
    await rm(recipe, { recursive: true, force: true });
  }
}

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
export async function readCandidate(dir, jsHash, wasmHash) {
  const loader = await readFile(join(dir, spec.js));
  const wasm = await readFile(join(dir, spec.wasm));
  if (digest(loader) !== jsHash || digest(wasm) !== wasmHash)
    throw Error('CAD candidate loader or Wasm digest mismatch');
  return { loader, wasm };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const out = resolve(process.argv[2] || join(root, 'work/cad-kernel-csp'));
  await buildCandidate(out);
  const pins = {
    CAD_CSP_JS_SHA256: digest(await readFile(join(out, spec.js))),
    CAD_CSP_WASM_SHA256: digest(await readFile(join(out, spec.wasm))),
  };
  process.stdout.write(JSON.stringify(pins) + '\n');
  execFileSync(
    process.execPath,
    ['--test', 'examples/remote-host/edge/staging/jobs/cad-candidate-check.mjs'],
    {
      cwd: root,
      env: { ...process.env, ...pins, CAD_CSP_DIST: out },
      stdio: 'inherit',
    },
  );
}
