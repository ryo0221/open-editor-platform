import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { test } from 'node:test';
import { fileURLToPath, URL } from 'node:url';
import { cadKernelBuild as original } from '../cad-kernel/build.mjs';
import {
  cadCspBuild as csp,
  profileOf,
  distributionKey,
  verifyCspSource,
} from '../cad-kernel/distribution.mjs';
import { cadKernelReleaseTag as tag, cadKernelSpec, fetchCadKernel } from '../cad-kernel/fetch.mjs';
const path = (file) => fileURLToPath(new URL('../cad-kernel/' + file, import.meta.url));
test('the same document profile has two independently addressed loader distributions', () => {
  assert.deepEqual(profileOf(original), profileOf(csp));
  assert.equal(cadKernelSpec(undefined), original);
  assert.equal(cadKernelSpec('443e3d7b'), original);
  assert.equal(cadKernelSpec('csp'), csp);
  assert.equal(tag(original), 'cad-kernel-443e3d7b6a1c');
  assert.match(tag(csp), /^cad-kernel-csp-[0-9a-f]{64}$/);
  for (const key of ['jsSha256', 'wasmSha256']) {
    assert.notEqual(tag(csp), tag({ ...csp, [key]: 'b'.repeat(64) }));
    assert.throws(() => distributionKey({ ...csp, [key]: undefined }), /digests/);
  }
});
test('a CSP download does not fall back to the old release', async () => {
  const requested = [];
  await assert.rejects(
    fetchCadKernel('unused', csp, {
      fetchImpl: async (url) => {
        requested.push(url);
        return { ok: false, status: 404 };
      },
      baseUrl: 'https://example.test',
    }),
    /404/,
  );
  assert.deepEqual(requested, ['https://example.test/' + tag(csp) + '/SHA256SUMS']);
});
test('bundle.sh packages the exact CSP input and rejects a rehashed development recipe', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'cad-source-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const bin = join(dir, 'bin');
  await mkdir(bin);
  await writeFile(join(dir, csp.wasm), 'wasm');
  await writeFile(
    join(bin, 'docker'),
    `#!/bin/sh
set -eu
test "$4" = "$PWD/source:/out"
for file in occt-bb368e2.tar.gz opencascade.js-src.tar.gz emscripten-version.txt occt-commit.txt; do
  echo test > "source/$file"
done
`,
    { mode: 0o700 },
  );
  execFileSync('sh', [path('bundle.sh'), dir, '--csp'], {
    cwd: dir,
    env: { ...process.env, PATH: bin + ':' + process.env.PATH },
  });
  await verifyCspSource(dir);
  const relative = 'source/editor-platform-cad-kernel/' + csp.config;
  const contents = await readFile(path(csp.config));
  const sums = join(dir, 'source/SHA256SUMS');
  const lines = (await readFile(sums, 'utf8')).split('\n');
  await writeFile(join(dir, relative), contents);
  await writeFile(
    sums,
    lines
      .map((line) =>
        line.endsWith('  ' + relative)
          ? createHash('sha256').update(contents).digest('hex') + '  ' + relative
          : line,
      )
      .join('\n'),
  );
  await assert.rejects(verifyCspSource(dir), /Incorrect CAD CSP source/);
});
