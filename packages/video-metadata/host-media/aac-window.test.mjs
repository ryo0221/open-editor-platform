import assert from 'node:assert/strict';
import { test } from 'node:test';
import { aacWindow } from './aac-window.mjs';
for (const delay of [0, 256, 1024, 2112]) {
  test('reads actual AAC packet clock with delay ' + delay, () => {
    const packets = Array.from({ length: 16 }, (_, i) => ({
      pts: i * 1024 - delay,
      duration: 1024,
    }));
    assert.deepEqual(aacWindow(packets, 0, 4800, 4096), {
      delay,
      edit: delay + 4096,
      tail: 16 * 1024 - delay - 4096 - 4800,
    });
    assert.throws(() => aacWindow(packets.slice(0, 10), 0, 4800, 4096));
    packets[1].pts++;
    assert.throws(() => aacWindow(packets, 0, 4800, 4096));
  });
}
test('refuses absent or non-integer packet timing', () => {
  for (const packets of [
    [],
    [{ pts: -0.2, duration: 10000 }],
    [{ pts: 5, duration: 8000 }],
    [{ pts: 0, duration: 0 }],
  ]) {
    assert.throws(() => aacWindow(packets, 0, 1500));
  }
});
