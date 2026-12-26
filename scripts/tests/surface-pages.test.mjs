import { Buffer } from 'node:buffer';
import process from 'node:process';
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

test('audit uses the STEP host page store for the first oversized P2 surface', async (t) => {
  const { roundingHost } = await import('../dev/round-host.mjs');
  const { Readable } = await import('node:stream');
  const routes = new Map();
  const env = {
    FEM_STEP_SERVICE: '1',
    CAD_CONTROL_DIR: 'fixture',
    SIMP_ROUND_ORIGIN: 'http://localhost',
  };
  for (const [key, value] of Object.entries(env)) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
  }
  let calls = 0;
  const host = roundingHost((_, args, options, done) => {
    calls++;
    assert.ok(args.includes('--audit-control'));
    const seq = (n) => Array.from({ length: 6001 * n }, (_, i) => i);
    return {
      stdin: {
        on() {},
        end() {
          done(
            null,
            JSON.stringify({
              mesh: 'audit',
              surface: {
                nodes: seq(18),
                displacement: seq(18),
                mises: seq(6),
                principal: seq(6),
                owners: seq(1),
              },
            }),
          );
        },
      },
    };
  });
  host.configureServer({ middlewares: { use: (path, fn) => routes.set(path, fn) } });
  async function post(path, body) {
    const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: env.SIMP_ROUND_ORIGIN },
      socket: { remoteAddress: '127.0.0.1' },
    });
    let response;
    await routes.get(path)(req, {
      setHeader() {},
      on() {},
      end(text) {
        response = JSON.parse(text);
      },
    });
    return response;
  }
  const { surface } = await post('/__cad-audit', { displaySurface: true });
  assert.equal(surface.nodes.length, 6001 * 9);
  assert.equal(surface.preview.count, 6001);
  const part = await post('/__step-study', { surfacePage: surface.preview.id, page: 1 });
  assert.equal(part.mesh, 'audit');
  assert.equal(part.first, 512);
  assert.equal(part.nodes[0], 512 * 18);
  assert.equal(calls, 1);
});

test('versions name both environments, the programs and the CAD model, and need every one', async (t) => {
  const { roundingHost } = await import('../dev/round-host.mjs');
  const { mkdtemp, rm, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { Readable } = await import('node:stream');
  const dir = await mkdtemp(join(tmpdir(), 'cad-model-'));
  t.after(() => rm(dir, { recursive: true }));
  await writeFile(join(dir, 'cad.json'), '[]');
  const env = {
    FEM_STEP_SERVICE: '1',
    CAD_CONTROL_DIR: dir,
    CAD_CONTROL_PYTHON: 'cad-python',
    CAD_GRADED_PYTHON: 'solver-python',
    SIMP_ROUND_ORIGIN: 'http://localhost',
  };
  for (const [key, value] of Object.entries(env)) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
  }
  let broken = false;
  const host = roundingHost((python, _args, _options, done) => {
    if (broken) done(new Error('no python'), '');
    else done(null, JSON.stringify(python === 'cad-python' ? { cadquery: '2' } : { ngsolve: '6' }));
  });
  const routes = new Map();
  host.configureServer({ middlewares: { use: (path, fn) => routes.set(path, fn) } });
  const ask = async (origin = env.SIMP_ROUND_ORIGIN) => {
    const req = Object.assign(Readable.from([Buffer.from('{}')]), {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin },
      socket: { remoteAddress: '127.0.0.1' },
    });
    const res = {
      statusCode: 200,
      setHeader() {},
      on() {},
      end: (x) => (res.body = JSON.parse(x)),
    };
    await routes.get('/__cad-versions')(req, res);
    return res;
  };
  const first = (await ask()).body;
  assert.deepEqual(first.cad, { cadquery: '2' });
  assert.deepEqual(first.solver, { ngsolve: '6' });
  assert.match(first.programs, /^[0-9a-f]{64}$/);
  await writeFile(join(dir, 'cad.json'), '[1]');
  const edited = (await ask()).body;
  assert.equal(edited.programs, first.programs);
  assert.notEqual(edited.model, first.model);
  assert.equal((await ask('http://elsewhere')).statusCode, 403);
  broken = true;
  assert.equal((await ask()).statusCode, 422);
});
