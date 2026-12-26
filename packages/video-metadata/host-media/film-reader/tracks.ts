import type { MediaFrameClock, Time } from '@editor-platform/video-core';

export interface PacketBytes {
  offset: number;
  size: number;
}

export interface VideoPacket extends PacketBytes, MediaFrameClock {}

export interface AudioPacket extends PacketBytes {
  /** Decoder output before container priming and padding are removed. */
  start: number;
  frames: number;
}

export interface MediaWindow {
  mediaStart: Time;
  mediaEnd: Time;
  presentationStart: Time;
}

export interface VideoTrack extends MediaWindow {
  id: string;
  config: VideoDecoderConfig;
  timescale: number;
  packets: VideoPacket[];
}

export interface AudioTrack extends MediaWindow {
  id: string;
  config: AudioDecoderConfig;
  firstSample: number;
  sampleCount: number;
  packets: AudioPacket[];
}

export interface FilmTracks {
  container: 'webm' | 'mp4';
  video: VideoTrack;
  audio?: AudioTrack;
}

export function requireMedia(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

export const MAX_FILM_BYTES = 8 * 1024 * 1024;
export const MAX_PACKET_BYTES = 1024 * 1024;
export const MAX_PACKETS_PER_TRACK = 100000;
export const MAX_VIDEO_PIXELS = 1920 * 1080;

export function checkDimensions(width: number, height: number) {
  requireMedia(
    width > 0 &&
      height > 0 &&
      width <= 1920 &&
      height <= 1080 &&
      width * height <= MAX_VIDEO_PIXELS,
    'Video dimensions outside film reader profile',
  );
}
