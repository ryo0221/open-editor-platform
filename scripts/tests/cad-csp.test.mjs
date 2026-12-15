import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { URL } from 'node:url';
import { cadKernelBuild as spec } from '../cad-kernel/build.mjs';
import { buildCandidate, candidateConfig, readCandidate } from '../cad-kernel/build-csp.mjs';

test('the CSP candidate changes only the dynamic execution option, exactly once', async () => {
  const source = await readFile(new URL('../cad-kernel/' + spec.config, import.meta.url), 'utf8');
  const changed = candidateConfig(source);
  assert.notEqual(changed, source);
  assert.equal(changed.replace('    - -sDYNAMIC_EXECUTION=0\n', ''), source);
  for (const ambiguous of [changed, source + source, '', source + ' -sDYNAMIC_EXECUTION=1'])
    assert.throws(() => candidateConfig(ambiguous), /compiler options/);
});

test('a candidate cannot reuse existing outputs or silently change either pin', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'test-cad-csp-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const out = join(dir, 'out');
  await mkdir(out);
  await symlink(out, join(dir, 'old'), 'junction');
  for (const path of [out, join(dir, 'old')])
    await assert.rejects(buildCandidate(path), { code: 'EEXIST' });
  const write = (file, value) => writeFile(join(out, file), value);
  const sha = (value) => createHash('sha256').update(value).digest('hex');
  await write(spec.js, 'js');
  await write(spec.wasm, 'wasm');
  const read = () => readCandidate(out, sha('js'), sha('wasm'));
  assert.equal((await read()).loader.toString(), 'js');
  await assert.rejects(readCandidate(out), /digest mismatch/);
  await write(spec.js, 'changed');
  await assert.rejects(read(), /digest mismatch/);
  await write(spec.js, 'js');
  await write(spec.wasm, 'changed');
  await assert.rejects(read(), /digest mismatch/);
});

test('the build command uses a private recipe with the pinned toolchain and the CSP flag', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'test-cad-recipe-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const out = join(dir, 'candidate');
  const source = (file) => readFile(new URL('../cad-kernel/' + file, import.meta.url), 'utf8');
  let recipe;
  await buildCandidate(out, async (shell, [script, destination]) => {
    assert.equal(shell, 'sh');
    assert.equal(destination, out);
    recipe = dirname(script);
    for (const file of ['build.sh', 'build.mjs', 'patch-destructors.py', 'sort-link-order.py'])
      assert.equal(await readFile(join(recipe, file), 'utf8'), await source(file));
    assert.equal(
      await readFile(join(recipe, spec.config), 'utf8'),
      candidateConfig(await source(spec.config)),
    );
  });
  assert.ok(recipe);
  await assert.rejects(readFile(join(recipe, spec.config)), { code: 'ENOENT' });
});
