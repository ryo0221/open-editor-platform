import { fileURLToPath, URL } from 'node:url';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { build } from 'esbuild';

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import assert from 'node:assert/strict';

export async function harness(t, { withBodies = false } = {}) {
  const bundle = await build({
    bundle: true,
    format: 'esm',
    platform: 'browser',
    entryPoints: [fileURLToPath(new URL('./fixture.mjs', import.meta.url))],
    write: false,
    external: ['cloudflare:workers'],
  });
  const resourcePersistencePath = await mkdtemp(join(tmpdir(), 'oep-issuer-'));
  const options = {
    ...convertV4MiniflareOptions({
      host: '127.0.0.1',
      workers: [
        {
          name: 'edge',
          modules: true,
          script: bundle.outputFiles[0].text,
          compatibilityDate: '2026-10-01',
          compatibilityFlags: ['global_fetch_strictly_public'],
          outboundService: () => {
            throw Error('no outbound requests');
          },
          durableObjects: { AUTH: { className: 'TestIssuer', useSQLite: true } },
          d1Databases: ['DB'],
          r2Buckets: withBodies ? ['BODIES'] : [],
        },
      ],
    }),
    resourcePersistencePath,
  };
  let mf, ns, db, bucket;
  async function start() {
    await mf?.dispose();
    mf = new Miniflare(options);
    ns = await mf.getDurableObjectNamespace('AUTH', 'edge');

    db = await mf.getD1Database('DB', 'edge');
    if (withBodies) bucket = await mf.getR2Bucket('BODIES', 'edge');
  }
  t.after(async () => {
    try {
      await mf?.dispose();
    } finally {
      await rm(resourcePersistencePath, { recursive: true, force: true });
    }
  });
  await start();
  async function call(action, args = {}, status = 200, subject = 'synthetic', route = subject) {
    const r = await ns.get(ns.idFromName(route)).fetch('https://test.invalid/', {
      method: 'POST',
      body: JSON.stringify({ action, args, subject }),
    });
    assert.equal(r.status, status);
    return r.json();
  }
  return {
    call,
    start,
    get bucket() {
      return bucket;
    },
    get db() {
      return db;
    },
  };
}
