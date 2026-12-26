/** Test sources only. The codec, ownership, muxing, readback and metadata are the Host path. */
import { time } from '@editor-platform/video-core';
import { createProductCodec } from './product-codec-v2.mjs';

const count = 480000;
const output = { width: 320, height: 180, background: '#000000' };
function signal(i) {
  for (const start of [0, 96000, 240000, 384000, count - 4096]) {
    const t = (i - start) / 48000;
    if (t >= 0 && t < 4096 / 48000) return 0.52 * Math.cos(2 * Math.PI * (600 * t + 32000 * t * t));
  }
  return 0;
}
const codec = createProductCodec({
  plan: () => ({ duration: time(10), frames: 250, count, output, content: { sources: [] } }),
  pcm: async () => ({
    render: async (first, end) => ({
      first,
      planes: [Float32Array.from({ length: end - first }, (_, i) => signal(first + i))],
      release() {},
    }),
    dispose() {},
  }),
  video: async () => ({
    frameAt: async (at) => ({ index: Math.round((at.value * 25) / at.timescale), release() {} }),
    dispose() {},
  }),
  draw(canvas, row) {
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = row.index < 125 ? '#cc2020' : '#2020cc';
    ctx.fillRect(0, 0, 320, 180);
    // A neutral lane isolates position from chroma subsampling at the moving edges.
    ctx.fillStyle = '#333333';
    ctx.fillRect(0, 80, 320, 20);
    ctx.fillStyle = 'white';
    ctx.fillRect(16 + 2 * (row.index % 125), 10, 8, 160);
    for (const index of [0, 50, 125, 200, 249]) if (row.index === index) ctx.fillRect(0, 0, 320, 8);
  },
});
globalThis.runEdges = async () => {
  const snapshot = { output, hash: 'verification', native: { revision: 1 } };
  const signal = new globalThis.AbortController().signal;
  const bytes = await codec.encode(snapshot, signal);
  await codec.verify(bytes, snapshot, signal);
  const timing = codec.provenance(bytes).timing;
  const response = await globalThis.fetch('/edges.mp4', { method: 'POST', body: bytes });
  if (!response.ok) throw Error('Saving test output failed');
  return { timing, userAgent: globalThis.navigator.userAgent };
};
