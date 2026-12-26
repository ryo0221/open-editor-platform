import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import process from 'node:process';
import { time } from '@editor-platform/video-core';
import {
  applyAudioCommand,
  createAudioDocument,
  encodePcmWav,
  importAudioWav,
  mixAudioWindow,
} from '@editor-platform/video-core/audio';

const target = process.argv[2];
if (!target) throw Error('Specify an empty output directory');
let doc = createAudioDocument();
const sources = new Map();
const signal = new globalThis.AbortController().signal;
for (const [id, rate, level, pan, offset, bits] of [
  ['A', 48000, 0.25, -1, 0, 16],
  ['B', 44100, -0.125, 0.5, 2400, 24],
]) {
  const length = rate / 5;
  const wav = encodePcmWav(
    { first: 0, rate, planes: [new Float32Array(length).fill(level)] },
    { space: 'source-media', start: 0, end: length },
    bits,
    65536,
  );
  const imported = importAudioWav(doc, id, wav);
  sources.set(id, imported.pcm);
  doc = applyAudioCommand(imported.document, { type: 'stem.add', id, name: id });
  doc = applyAudioCommand(doc, {
    type: 'clip.add',
    id,
    sourceId: id,
    stemId: id,
    start: { space: 'timeline', time: time(offset, 48000) },
    source: { space: 'source-media', start: 0, end: length },
  });
  doc = applyAudioCommand(doc, { type: 'clip.gain-pan', id, pan, gain: 0.5 });
  doc = applyAudioCommand(doc, {
    type: 'clip.fade',
    id,
    fade: { inFrames: rate / 100, outFrames: rate / 100 },
  });
}
doc = JSON.parse(JSON.stringify(doc));
for (const stemId of [undefined, 'A', 'B']) {
  const planes = [new Float32Array(12000), new Float32Array(12000)];
  for (let first = 0; first < 12000; first += 4096) {
    const block = mixAudioWindow(doc, {
      first,
      end: Math.min(first + 4096, 12000),
      signal,
      stemId,
      read: ({ id }, start, end) => {
        const pcm = sources.get(id);
        return { ...pcm, first: start, planes: pcm.planes.map((p) => p.subarray(start, end)) };
      },
    });
    block.planes.forEach((p, i) => planes[i].set(p, first));
  }
  for (const bits of [16, 24])
    writeFileSync(
      resolve(target, (stemId ?? 'master') + '-' + bits + '.wav'),
      encodePcmWav(
        { first: 0, rate: 48000, planes },
        { space: 'source-media', start: 0, end: 12000 },
        bits,
        100000,
      ),
      { flag: 'wx' },
    );
}
