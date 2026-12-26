import process from 'node:process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { mux } from './mux.mjs';
import { audioTime, videoTime } from './profile.mjs';
import console from 'node:console';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fixture, frame, length, measure, preroll } from './audio.mjs';

// Exercise the same edit measurement against an independent AAC-LC encoder/decoder.
// FFmpeg is confined to this oracle and never used by the browser probe.
const pcm = fixture();
for (const delay of [0, frame, 2 * frame]) {
  const decoded = new Float32Array(pcm.length + delay);
  decoded.set(pcm, delay);
  assert.equal(measure(decoded).primingSamples, preroll + delay);
  decoded.fill(0, preroll + delay, preroll + delay + 512);
  assert.throws(() => measure(decoded), /edge RMSE/);
}
assert.throws(() => measure(pcm.slice(0, length)), /Incomplete/);
assert.throws(() => measure(new Float32Array(pcm.length)), /Unresolved/);
function oracle(input, args) {
  const result = spawnSync('ffmpeg', ['-v', 'error', '-xerror', ...args, 'pipe:1'], {
    input,
    maxBuffer: 4 * 1024 * 1024,
  });
  assert.equal(result.status, 0, result.stderr?.toString());
  return result.stdout;
}
const aac = oracle(pcm, [
  '-f',
  'f32le',
  '-ar',
  '48000',
  '-ac',
  '1',
  '-i',
  'pipe:0',
  '-c:a',
  'aac',
  '-b:a',
  '128k',
  '-f',
  'adts',
]);
const raw = oracle(aac, ['-f', 'aac', '-i', 'pipe:0', '-f', 'f32le']);
const result = measure(new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4));
assert.equal(result.sourceSamples, length);
assert.equal(result.primingSamples + length + result.paddingSamples, raw.byteLength / 4);
console.log(result);

// Optional end-to-end oracle: use the probe's own AVC output, never a user file.
if (process.argv[2]) {
  const data = readFileSync(join(process.argv[2], 'h264-only.mp4'));
  const avc = data.indexOf('avcC');
  assert.ok(avc >= 4);
  const description = data.subarray(avc + 4, avc - 4 + data.readUInt32BE(avc - 4));
  const packets = spawnSync(
    'ffprobe',
    [
      '-v',
      'error',
      '-select_streams',
      'v',
      '-show_packets',
      '-show_entries',
      'packet=pos,size,flags',
      '-of',
      'json',
      'pipe:0',
    ],
    { input: data },
  );
  assert.equal(packets.status, 0);
  const video = {
    description,
    samples: JSON.parse(packets.stdout.toString()).packets.map((p, i) => ({
      bytes: data.subarray(Number(p.pos), Number(p.pos) + Number(p.size)),
      pts: videoTime(i),
      key: p.flags.includes('K'),
    })),
  };
  const samples = [];
  for (let offset = 0; offset < aac.length; ) {
    assert.equal(aac.readUInt16BE(offset) & 0xfff1, 0xfff1);
    const size = (aac.readUInt32BE(offset + 3) >>> 13) & 8191;
    assert.ok(size > 7 && offset + size <= aac.length);
    samples.push({
      bytes: aac.subarray(offset + 7, offset + size),
      pts: audioTime(samples.length * frame),
    });
    offset += size;
  }
  const file = mux(video, { description: Uint8Array.of(0x11, 0x88), samples }, result);
  const bytes = new Uint8Array(await file.arrayBuffer());
  writeFileSync(join(process.argv[2], 'oracle.mp4'), bytes, { flag: 'wx' });
}
