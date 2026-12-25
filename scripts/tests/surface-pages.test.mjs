import { test } from 'node:test';
import assert from 'node:assert/strict';
import { surfacePages } from '../dev/surface-pages.mjs';

test('STEP display retains full small fields and pages only matching elements of large ones', () => {
  const host = surfacePages();
  const small = { mesh: 'a', surface: { owners: Array(6000).fill(7) } };
  const seq = (n) => Array.from({ length: n * 6001 }, (_, i) => i);
  const large = {
    mesh: 'b',
    surface: {
      nodes: seq(18),
      displacement: seq(18),
      owners: seq(1),
      principal: seq(6),
      mises: seq(6),
    },
  };
  const result = JSON.parse(host.prepare(JSON.stringify({ ...small, trials: [large] })));
  assert.deepEqual(result.surface, small.surface);
  const { preview, nodes, principal, triangles } = result.trials[0].surface;
  assert.equal(nodes.length, 6001 * 9);
  assert.equal(triangles.length, 6001 * 3);
  assert.deepEqual(principal.slice(0, 6), [0, 1, 2, 6, 7, 8]);
  const part = JSON.parse(host.get(preview.id, 11));
  assert.equal(part.first, 5632);
  assert.equal(part.owners.at(-1), 6000);
  assert.equal(part.mesh, 'b');
  assert.equal(part.principal.at(-1), large.surface.principal.at(-1));
  for (const i of [-1, 1.5, 12, '0']) assert.equal(host.get(preview.id, i), undefined);
  assert.equal(host.get('missing', 0), undefined);
});
