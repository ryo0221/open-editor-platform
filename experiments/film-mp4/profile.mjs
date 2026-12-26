import { rate } from './audio.mjs';
export const width = 320,
  height = 180,
  fps = 24,
  seconds = 10;

export const flashes = [48, 120, 192];

export const stripes = [
  [32, 128, 128],
  [96, 90, 160],
  [144, 170, 85],
  [208, 128, 128],
];
export const color = { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false };
export const video = {
  codec: 'avc1.42001f',
  width,
  height,
  framerate: fps,
  bitrate: 800000,
  hardwareAcceleration: 'no-preference',
  latencyMode: 'realtime',
  avc: { format: 'avc' },
};
export const audio = { codec: 'mp4a.40.2', sampleRate: rate, numberOfChannels: 1, bitrate: 128000 };
export const videoTime = (i) => Math.round((i * 1000000) / fps);
export const audioTime = (i) => Math.round((i * 1000000) / rate);
