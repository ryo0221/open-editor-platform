import process from 'node:process';
import { Buffer } from 'node:buffer';
// Run from the workspace root. Reuse the editor's material checks on local kernel results.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { buildSync } from 'esbuild';
import assert from 'node:assert/strict';
const dir = process.argv[2];
const read = (key) => JSON.parse(readFileSync(join(dir, key + '.json'), 'utf8'));
const module = buildSync({
  stdin: {
    contents: "export {assess} from './packages/simulation/src/assessment';",
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
  platform: 'node',
  format: 'esm',
  tsconfig: 'tsconfig.json',
}).outputFiles[0].text;
const { assess } = await import(
  'data:text/javascript;base64,' + Buffer.from(module).toString('base64')
);
const tolerance = 0.02;
const relative = (a, b) => Math.abs(a - b) / Math.max(Math.abs(a), Math.abs(b));
const change = (a, b) =>
  Object.fromEntries(['vm', 'principal', 'displacement'].map((k) => [k, relative(a[k], b[k])]));
const shift = (a, b) => Math.hypot(...a.map((x, i) => x - b[i]));
const cases = read('cad');
assert.deepEqual(
  cases.map((c) => c.limit),
  [0, 0.05, 0.1, 0.3],
);
for (const c of cases) {
  assert(['bar', 'tight', 'fine', 'coarse'].includes(c.name));
  assert.equal(
    c.stepHash,
    createHash('sha256')
      .update(readFileSync(join(dir, c.name + '.step')))
      .digest('hex'),
  );
  assert(
    c.controlBound <= c.limit + 1e-9 &&
      c.minSampledR >= 1 &&
      c.radiusCheckDepth >= 0 &&
      Math.abs(c.fraction - 0.7960155095748785) < 1e-8,
  );
  c.levels = [1, 2, 3].map((level) => {
    const l = read(c.name + level);
    assert(
      l.stepHash === c.stepHash &&
        l.level === level &&
        l.order === 2 &&
        l.minJacobianRatio > 0 &&
        Math.abs(l.reaction + 500) < 1e-5 &&
        l.residual < 1e-8 &&
        Math.abs(l.volume - c.volume) < 1e-3 &&
        Math.abs(l.cad - c.volume) < 1e-3,
    );
    assert([l.vm, l.principal, l.displacement].every((x) => Number.isFinite(x) && x > 0));
    return l;
  });
  const [a, b, d] = c.levels;
  assert(a.elements < b.elements && b.elements < d.elements);
  c.changes = [change(a, b), change(b, d)];
  c.drift = [shift(a.vmAt, b.vmAt), shift(b.vmAt, d.vmAt)];
  c.principalDrift = [shift(a.principalAt, b.principalAt), shift(b.principalAt, d.principalAt)];
  c.localAxialStepMm = [1.25, 0.625, 0.3125];
  c.localized =
    c.levels.every((l) => [l.vmAt, l.principalAt].every(([x]) => x >= 8.125 && x <= 10.625)) &&
    [c.drift, c.principalDrift].every((ds) => ds.every((s, i) => s <= c.localAxialStepMm[i]));
  c.converged = c.localized && Object.values(c.changes[1]).every((v) => v <= tolerance);
}
const reference = cases[0],
  base = reference.levels[2];
const material = {
  source: 'Synthetic 250 MPa static verification fixture',
  conditions: '20 °C, isotropic static tension, uncracked',
  strength: 250,
  unit: 'MPa',
  applicable: true,
  required: 2,
};
for (const c of cases) {
  const d = c.levels[2],
    valid = c.converged && reference.converged;
  c.error = valid
    ? Object.fromEntries(
        ['vm', 'principal', 'displacement'].map((k) => {
          const delta = d[k] - base[k],
            relative = Math.abs(delta / base[k]);
          return [k, { delta, absolute: Math.abs(delta), relative, pass: relative <= tolerance }];
        }),
      )
    : null;
  c.shift = valid
    ? { vm: shift(d.vmAt, base.vmAt), principal: shift(d.principalAt, base.principalAt) }
    : null;
  c.accepted = valid && Object.values(c.error).every((m) => m.pass);
  for (const mode of ['yield', 'brittle']) {
    const check = (strength) =>
      assess({ ...material, mode, strength }, d.vm, d.principal, d.compression, c.accepted);
    c[mode] = check(material.strength);
    if (!c.accepted) {
      assert.equal(c[mode].factor, undefined);
      continue;
    }
    const demand = mode === 'yield' ? d.vm : d.principal;
    assert.equal(c[mode].factor, 250 / demand);
    assert.equal(c[mode].margin, 125 / demand - 1);
    for (const f of [1.99, 2, 2.01]) {
      const control = check(f * demand);
      assert.equal(control.result, f < 2 ? '指定基準未達' : '指定基準内');
      assert(Math.abs(control.factor - f) < 1e-10);
    }
  }
}
const { original, preview, ...fit } = read('shape');
const report = { tolerance, material, fit, forceN: 500, youngMPa: 210000, poisson: 0.3, cases };
writeFileSync(join(dir, 'results.json'), JSON.stringify(report, null, 2));
const js = buildSync({
  entryPoints: ['scripts/fem-mesher/round-view.js'],
  bundle: true,
  minify: true,
  write: false,
  platform: 'browser',
}).outputFiles[0].text;
const payload = JSON.stringify({ original, preview, report }).replaceAll('<', '\\u003c');
writeFileSync(
  join(dir, 'study.html'),
  `<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>SIMP • 曲面再構成の検証</title><body><script type="application/json" id="input">${payload}</script><script>${js}</script></body></html>`,
);
