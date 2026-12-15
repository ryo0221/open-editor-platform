// Opt-in. No import of the candidate into Node. Chromium is offline, and
// receives only the exact buffers verified against both local build digests.
import assert from 'node:assert/strict';
import process from 'node:process';
import { test } from 'node:test';
import { readCandidate } from '../../../../../scripts/cad-kernel/build-csp.mjs';
import { cadCspBuild, profileOf } from '../../../../../scripts/cad-kernel/distribution.mjs';
import { cadKernelBuild } from '../../../../../scripts/cad-kernel/build.mjs';
import { checkNative } from './cad-browser-check.mjs';
import { plateFixture } from './cad-plate-fixture.mjs';

test('the local CSP build evaluates fresh geometry in the native CAD Worker', async (t) => {
  const { CAD_CSP_DIST } = process.env;
  const pinned = process.env.CAD_CSP_REQUIRE_PIN === '1';
  const CAD_CSP_JS_SHA256 = pinned ? cadCspBuild.jsSha256 : process.env.CAD_CSP_JS_SHA256;
  const CAD_CSP_WASM_SHA256 = pinned ? cadCspBuild.wasmSha256 : process.env.CAD_CSP_WASM_SHA256;
  assert.ok(
    CAD_CSP_DIST && CAD_CSP_JS_SHA256 && CAD_CSP_WASM_SHA256,
    'Missing local CAD candidate pins',
  );
  const files = await readCandidate(CAD_CSP_DIST, CAD_CSP_JS_SHA256, CAD_CSP_WASM_SHA256);
  const reviewed =
    CAD_CSP_JS_SHA256 === cadCspBuild.jsSha256 && CAD_CSP_WASM_SHA256 === cadCspBuild.wasmSha256;

  const kernel = reviewed
    ? profileOf(cadCspBuild)
    : {
        id: 'cad-csp-local-' + CAD_CSP_JS_SHA256,
        buildHash: 'sha256:' + CAD_CSP_WASM_SHA256,
      };
  const { model } = await plateFixture(t);
  const plate = model.f02Plate();
  // Reopen a document bearing the existing profile without migration.
  plate.kernelProfile = {
    ...plate.kernelProfile,
    ...(reviewed ? profileOf(cadKernelBuild) : kernel),
  };
  if (reviewed) assert.deepEqual(profileOf(cadKernelBuild), kernel);
  const resize = (part, value) =>
    model.applyCadOperation(part, {
      type: 'setParameter',
      parameterId: 'W',
      value,
    });
  const content = resize(plate, 100);
  const results = await checkNative(t, { content, kernel, ...files });
  let expected = plate;
  for (const width of [100, 120, 121]) {
    expected = resize(expected, width);
    const hash = model.cadContentHash(expected);
    const result = results.find(({ evaluation }) => evaluation.contentHash === hash);
    assert.ok(result, 'No Worker result for width ' + width);
    const { evaluation, triangles } = result;
    assert.equal(evaluation.status, 'ok');
    assert.equal(evaluation.buildHash, kernel.buildHash);
    const body = evaluation.bodies.plate;
    assert.equal(body.kind, 'solid');
    assert.ok(Math.abs(body.bounds[1][0] - width) < 1e-6);
    assert.ok(Math.abs(body.volumeMm3 - model.f02Volume(width)) < 1e-7 * model.f02Volume(width));
    assert.ok(Number.isInteger(triangles) && triangles > 0);
    t.diagnostic(JSON.stringify({ widthMm: width, volumeMm3: body.volumeMm3, triangles }));
  }
});
