import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { exportWebmOpus, type WebmOpusPcm } from '../export';
import type { EncodedOpus, EncodedVp8, Vp8Packet } from '../writer';
import { fixturePcm } from './pcm';

// Run this file after bundling with OEP's esbuild, passing a scratch output directory.
// FFmpeg supplies encoded packets for the test inputs. The WebM is produced by A2.
const directory = process.argv[2];
if (!directory) throw new Error('Expected a scratch output directory');
const output = resolve(directory);
mkdirSync(output, { recursive: true });

function packetBytes(dump: string): Buffer {
  const hex = dump
    .trim()
    .split('\n')
    .map((line) => line.split(': ')[1].split('  ')[0])
    .join('');
  return Buffer.from(hex.replaceAll(' ', ''), 'hex');
}

function encodeOpus(pcm: WebmOpusPcm, originUs: number, path: string, frameMs: number): EncodedOpus {
  const input = Buffer.alloc(pcm.planes[0].length * pcm.planes.length * 4);
  for (let index = 0; index < pcm.planes[0].length; index++) {
    pcm.planes.forEach((plane, channel) =>
      input.writeFloatLE(plane[index], (index * pcm.planes.length + channel) * 4),
    );
  }
  writeFileSync(`${path}.f32`, input);
  execFileSync('ffmpeg', [
    '-nostdin',
    '-v',
    'error',
    '-y',
    '-f',
    'f32le',
    '-ar',
    '48000',
    '-ac',
    String(pcm.planes.length),
    '-i',
    `${path}.f32`,
    '-c:a',
    'libopus',
    '-b:a',
    '192k',
    '-frame_duration',
    String(frameMs),
    `${path}.opus`,
  ]);
  const probe = JSON.parse(
    execFileSync(
      'ffprobe',
      [
        '-v',
        'error',
        '-show_streams',
        '-show_packets',
        '-show_data',
        '-of',
        'json',
        `${path}.opus`,
      ],
      { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 },
    ),
  ) as {
    streams: [{ extradata: string }];
    packets: { data: string }[];
  };
  const head = packetBytes(probe.streams[0].extradata);
  if (head.subarray(0, 8).toString() !== 'OpusHead') throw new Error('Missing encoder pre-skip');
  return {
    channels: pcm.planes.length,
    preSkip: head.readUInt16LE(10),
    originUs,
    packets: probe.packets.map((packet) => packetBytes(packet.data)),
  };
}

function encodeVp8(path: string, originUs: number, frames: number, flashes: number[]): EncodedVp8 {
  const width = 128;
  const height = 72;
  const pixels = width * height;
  const frameSize = (pixels * 3) / 2;
  const input = Buffer.alloc(frames * frameSize, 128);
  const flashFrames = new Set(flashes);
  for (let index = 0; index < frames; index++) {
    input.fill(flashFrames.has(index) ? 220 : 32, index * frameSize, index * frameSize + pixels);
  }
  writeFileSync(`${path}.i420`, input);
  execFileSync('ffmpeg', [
    '-nostdin',
    '-v',
    'error',
    '-y',
    '-f',
    'rawvideo',
    '-pix_fmt',
    'yuv420p',
    '-s',
    `${width}x${height}`,
    '-r',
    '25',
    '-i',
    `${path}.i420`,
    '-c:v',
    'libvpx',
    '-threads',
    '1',
    '-g',
    '25',
    '-keyint_min',
    '25',
    '-lag-in-frames',
    '0',
    '-auto-alt-ref',
    '0',
    '-b:v',
    '250k',
    '-f',
    'ivf',
    `${path}.ivf`,
  ]);
  const ivf = readFileSync(`${path}.ivf`);
  if (ivf.subarray(0, 4).toString() !== 'DKIF') throw new Error('Expected IVF');
  const packets: Vp8Packet[] = [];
  for (let offset = 32; offset < ivf.length; ) {
    const size = ivf.readUInt32LE(offset);
    const frame = Number(ivf.readBigUInt64LE(offset + 4));
    const bytes = ivf.subarray(offset + 12, offset + 12 + size);
    packets.push({
      timestampUs: originUs + frame * 40_000,
      durationUs: 40_000,
      keyframe: (bytes[0] & 1) === 0,
      bytes,
    });
    offset += 12 + size;
  }
  return { width, height, packets };
}

async function emit(
  id: string,
  pcm: WebmOpusPcm,
  originUs: number,
  frames = 0,
  flashes: number[] = [],
  opusFrameMs = 20,
) {
  const path = join(output, id);
  await exportWebmOpus(pcm, {
    reserve: async () => path,
    encode: async () => ({
      audio: encodeOpus(pcm, originUs, path, opusFrameMs),
      video: frames ? encodeVp8(path, originUs, frames, flashes) : undefined,
    }),
    finalize: async (name, bytes) => writeFileSync(`${name}.webm`, bytes),
    recordUnaccepted: async (_name, { cause }) => {
      throw cause;
    },
  });
}

async function main() {
  const cases = [
    ['G07', 960, 48000, 0],
    ['G08', 960, 48000, 125_000],
    ['G09', 961, 48000, 0],
    ['G10', 961, 48000, 125_000],
    ['G11', 48000, 48000, 0],
    ['G12', 48000, 48000, 125_000],
    ['G13', 48123, 48000, 0],
    ['G14', 48123, 48000, 125_000],
    ['G15', 44100, 44100, 0],
    ['G16', 44100, 44100, 125_000],
    ['Q2-44100-882', 882, 44100, 0],
    ['Q2-44100-883', 883, 44100, 0],
  ] as const;
  for (const [id, samples, rate, origin] of cases) {
    const video = id === 'G11' || id === 'G12';
    await emit(id, fixturePcm(samples, rate), origin, video ? 25 : 0, video ? [0, 12, 24] : []);
  }

  const mix = [new Float32Array(480_000), new Float32Array(480_000)] as const;
  fixturePcm(17, 48000).planes.forEach((clip, channel) => mix[channel].set(clip, 48_000));
  await emit('Q2-SHORT-CLIP', { sampleRate: 48000, planes: mix }, 0);

  const sync = [new Float32Array(240_000), new Float32Array(240_000)] as const;
  const flashes = [12, 37, 87];
  for (const frame of flashes) {
    fixturePcm(1200, 48000).planes.forEach((beep, channel) =>
      sync[channel].set(beep, frame * 1920),
    );
  }
  // Keep the seek fixture's Opus packet duration distinct from the 20 ms output minimum.
  await emit('FLASH-BEEP', { sampleRate: 48000, planes: sync }, 0, 125, flashes, 10);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
