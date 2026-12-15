// A loader change is a new distribution even when old documents continue
// to evaluate against the same kernelProfile. Do not infer compatibility
// with a future change to the default build.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { URL } from 'node:url';
import { candidateConfig } from './build-csp.mjs';

export const cadCspBuild = Object.freeze({
  image:
    'donalffons/opencascade.js@sha256:3069f4c2e3ab62bb82d81843bad2c0f8552ee92373208f8f655ef9bf71c0524d',
  config: 'opencascade.d0-leakcheck.yml',
  js: 'opencascade.d0-leakcheck.js',
  wasm: 'opencascade.d0-leakcheck.wasm',
  distribution: 'csp',
  id: 'opencascade.js-2.0.0-beta.b5ff984-cad-d1',
  wasmSha256: '443e3d7b6a1c68c44735833fd96c10380d5a63072f0bb36e30d366bc8c7c29c9',
  jsSha256: 'c27dd08e2ada013f9bd68262cd6e30bcb6e1fd98d778f662325dec8093563b6f',
});

export function distributionKey({ wasmSha256, jsSha256 }) {
  if (![wasmSha256, jsSha256].every((x) => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x)))
    throw Error('Expected both CAD distribution digests');
  return createHash('sha256')
    .update(wasmSha256 + ':' + jsSha256)
    .digest('hex');
}

export const profileOf = (spec) => ({ id: spec.id, buildHash: 'sha256:' + spec.wasmSha256 });

// The ordinary bundle recipe copies the development YAML. For the CSP
// distribution the corresponding source must reproduce the alternative JS.
export async function cspRecipe() {
  return candidateConfig(await readFile(new URL(cadCspBuild.config, import.meta.url), 'utf8'));
}
export async function verifyCspSource(dir) {
  const recipe = join(dir, 'source/editor-platform-cad-kernel');
  const manifest = await readFile(join(dir, 'source/SHA256SUMS'), 'utf8');
  const pins = {
    [cadCspBuild.config]: '4940bbabd419bdb0972843c47f3f8e84b881a6edc4a5f9bcef25f6e8e0e6990a',
    'build.sh': '793003ac0f39c52c723a9dd7db9132d5b1599c1a56d091c3bf92a5638116ca0c',
    'sort-link-order.py': 'fc029c61fa6173993c2764d42cfec15f0ed5e5ec589d9831eb470419db806f9a',
    'patch-destructors.py': 'a4dd3bf796d2b5313d207956b6b015ef6415c089d183823288334490e5c020d9',
  };
  for (const name of [
    'NOTICE.txt',
    'source/occt-bb368e2.tar.gz',
    'source/opencascade.js-src.tar.gz',
    'source/emscripten-version.txt',
    'source/occt-commit.txt',
    'source/image.txt',
    'source/editor-platform-cad-kernel/build.mjs',
    ...Object.keys(pins).map((x) => 'source/editor-platform-cad-kernel/' + x),
  ]) {
    const contents = await readFile(join(dir, name));
    const digest = createHash('sha256').update(contents).digest('hex');
    const expected =
      name.startsWith('source/editor-platform-cad-kernel/') && pins[name.split('/').at(-1)];
    if (
      !contents.length ||
      (expected && digest !== expected) ||
      !manifest.split('\n').includes(digest + '  ' + name)
    )
      throw Error('Incorrect CAD CSP source: ' + name);
  }
  const image = (await readFile(join(dir, 'source/image.txt'), 'utf8')).trim();
  if (
    image !== cadCspBuild.image ||
    !(await readFile(join(recipe, 'build.mjs'), 'utf8')).includes("'" + image + "'")
  )
    throw Error('Incorrect CAD CSP toolchain');
}
