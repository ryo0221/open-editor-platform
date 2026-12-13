import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { URL, fileURLToPath } from 'node:url';
import { buildHeadless } from '../headless/build.mjs';
import { checkVersions } from '../headless/versions.mjs';

test('a clean Node consumer discovers the catalog, prepares, reviews and rechecks pinned proposals', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'oep-headless-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const pkg = join(dir, 'sdk');
  const { inputs } = await buildHeadless(pkg);
  assert.ok(inputs.length);
  const cwd = join(dir, 'consumer');
  mkdirSync(cwd);
  const run = (cmd, args) =>
    execFileSync(cmd, args, {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, NODE_PATH: '', npm_config_cache: join(dir, 'cache') },
    });
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
  const [tarball] = JSON.parse(
    run('npm', ['pack', pkg, '--json', '--offline', '--ignore-scripts']),
  );
  run('npm', [
    'install',
    '--offline',
    '--ignore-scripts',
    '--no-audit',
    '--no-fund',
    './' + tarball.filename,
  ]);
  copyFileSync(new URL('../headless/consumer.mjs', import.meta.url), join(cwd, 'consumer.mjs'));
  run(process.execPath, ['consumer.mjs']);
  writeFileSync(
    join(cwd, 'consumer.ts'),
    `
    import {createHeadless,matchesPrepared, type OperationSchema, type Source, type Proposal} from '@editor-platform/headless';
    const sdk=await createHeadless({timeZone:'UTC'});
    const schema:OperationSchema=sdk.operationsOf('schedule')[0].inputSchema;
    async function review(source:Source, request:Proposal){
      const p=await sdk.prepare('schedule',source,request);
      if(p.status==='ready'){
        const checked=await sdk.recheck('schedule',p.record,source);
        return checked.ok && await matchesPrepared(p.record,checked.result);
      }
    }
  `,
  );
  const tsc = fileURLToPath(new URL('../../node_modules/typescript/bin/tsc', import.meta.url));
  run(process.execPath, [
    tsc,
    '--strict',
    '--noEmit',
    '--module',
    'nodenext',
    '--target',
    'es2022',
    'consumer.ts',
  ]);
});

test('operation declarations reject version rollback, unversioned schema changes and breaking additions', () => {
  const catalog = (version, required = [], writable = ['/name']) => ({
    format: 'oep.agent-operations-catalog@1',
    sharedOperations: [{ id: 'content.patch', version }],
    kinds: [
      {
        kind: 'example',
        operations: [{ id: 'example.set', version, inputSchema: { required } }],
        contentPatch: { writable },
      },
    ],
  });
  const before = catalog('1.0.1');
  const nested = (version, maxLength) => {
    const previous = catalog(version);
    previous.kinds[0].operations[0].inputSchema.properties = {
      names: { type: 'array', items: { type: 'string', maxLength } },
    };
    return previous;
  };
  assert.throws(() => checkVersions(nested('1.0.0', 10), nested('1.1.0', 9)), /requires major/);
  checkVersions(nested('1.0.0', 10), nested('1.1.0', 11));
  assert.throws(() => checkVersions(before, catalog('1.0.0')), /backwards/);
  assert.throws(
    () => checkVersions(before, catalog('1.0.2', [], ['/name', '/title'])),
    /requires minor/,
  );
  assert.throws(() => checkVersions(before, catalog('1.1.0', ['id'])), /requires major/);
  assert.throws(() => checkVersions(before, catalog('1.1.0', [], [])), /requires major/);
  checkVersions(before, catalog('1.0.2'));
  checkVersions(before, catalog('1.1.0', [], ['/name', '/title']));
  checkVersions(before, catalog('2.0.0', ['id'], []));
});
