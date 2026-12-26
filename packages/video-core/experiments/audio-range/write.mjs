import { resolve } from 'node:path';
import process from 'node:process';
import { encodePcmWav } from '@editor-platform/video-core/audio';
import { writeFileSync } from 'node:fs';
const target = process.argv[2];
if (!target) throw Error('Specify an empty output directory');
for (const rate of [44100, 48000])
  for (const bits of [16, 24])
    for (const channels of [1, 2]) {
      const planes = Array.from({ length: channels }, (_, ch) =>
        Float32Array.from(
          { length: rate + 20 },
          (_, i) => (((i * 179 + ch * 61) % 2048) - 1024) / 1024,
        ),
      );
      writeFileSync(
        resolve(target, 'pcm-' + rate + '-' + bits + '-' + channels + '.wav'),
        encodePcmWav(
          { first: 0, rate, planes },
          { space: 'source-media', start: 17, end: rate + 18 },
          bits,
          500000,
        ),
        { flag: 'wx' },
      );
    }
