import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, URL } from 'node:url';
import { build } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { check } from '../../../failure.mjs';
import { hold, unused } from './accounting.mjs';
import { toSlots } from './transport.mjs';

export async function cadSlotsFixture(t, limits, { now, db } = {}) {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('./cad-slots-worker.mjs', import.meta.url))],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    write: false,
    external: ['cloudflare:workers', 'node:*'],
  });
  const resourcePersistencePath = await mkdtemp(join(tmpdir(), 'oep-cad-slots-'));
  const options = {
    ...convertV4MiniflareOptions({
      host: '127.0.0.1',
      workers: [
        {
          name: 'cad',
          modules: true,
          script: bundle.outputFiles[0].text,
          compatibilityDate: '2026-10-01',
          compatibilityFlags: ['nodejs_compat', 'global_fetch_strictly_public'],
          bindings: {
            EXTERNAL_STORAGE: !!db,
            JOB_LIMITS: JSON.stringify(limits),
            ...(now === undefined ? {} : { TEST_NOW: now }),
          },
          durableObjects: { SLOTS: { className: 'TestCadSlots', useSQLite: true } },
          outboundService: () => {
            throw Error('no outbound requests');
          },
        },
      ],
    }),
    resourcePersistencePath,
  };
  let mf, namespace;
  async function restart() {
    await mf?.dispose();
    mf = new Miniflare(options);
    namespace = await mf.getDurableObjectNamespace('SLOTS', 'cad');
  }
  t.after(async () => {
    try {
      await mf?.dispose();
    } finally {
      await rm(resourcePersistencePath, { recursive: true, force: true });
    }
  });
  await restart();
  async function send(input) {
    const response = await toSlots(namespace, input);
    const data = await response.json();
    check(response.ok, data.error, response.status);
    return data;
  }
  return {
    restart,
    inspect: () => send({ op: 'inspect' }),
    async reserve(record) {
      const space = await send({ op: 'reserve', record });
      if (db && record.action !== 'geometry') {
        try {
          await hold(db, { ...record, at: space.at }, space);
        } catch (error) {
          // A refused D1 hold must not strand an unclaimed execution slot.
          if (record.action !== 'reject')
            await send({ op: 'settle', attempt: record.attempt }).catch((e) => {
              if (e.message !== 'job-not-started') throw e;
            });
          throw error;
        }
      }
      return space;
    },
    claim: (attempt, fingerprint) => send({ op: 'claim', attempt, fingerprint }),
    async settle({ attempt, action }, outcome) {
      const held = db && action !== 'geometry';
      try {
        await send({ op: 'settle', attempt, outcome });
      } catch (error) {
        if (held && error.message === 'job-not-started') await unused(db, attempt);
        throw error;
      }
      if (held && outcome.error) await unused(db, attempt);
    },
  };
}
