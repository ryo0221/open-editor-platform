// These scripts run with exactly the same prlimit, bubblewrap and timer as the SDK.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { runWorker, isolated } from './isolation.mjs';

test('worker limits classify real subprocess exits and release the slot', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'oep-limit-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'probe.mjs');
  for (const [name, probe, reason] of [
    ['CPU', 'for (;;) {}', 'resource-limit:cpu'],
    ['memory', 'new ArrayBuffer(384 * 1024 * 1024)', 'resource-limit:memory'],
    ['wall', 'setInterval(()=>{},1000)', 'resource-limit:time'],
    ['unrelated abort', 'process.abort()', 'worker-failed'],
  ]) {
    await t.test(name, async () => {
      writeFileSync(
        file,
        `import {readFileSync} from 'node:fs'; readFileSync(0); ${probe}; process.stdout.write('{}')`,
      );
      await assert.rejects(runWorker(file, 'owner', {}), { message: reason });
      assert.ok(
        (
          await isolated('owner', {
            task: 'create',
            kind: 'schedule',
            inputs: { timeZone: 'UTC' },
            actor: 'test',
          })
        ).version,
      );
    });
  }
});
