import { time } from '@editor-platform/video-core';
import { requireMedia, type AudioTrack, type VideoTrack } from './tracks';

export function decoderTimestamp(ticks: number, timescale: number) {
  const scaled = BigInt(ticks) * 1_000_000n;
  const scale = BigInt(timescale);
  const absolute = scaled < 0n ? -scaled : scaled;
  const rounded = (absolute + scale / 2n) / scale;
  const stamp = Number(scaled < 0n ? -rounded : rounded);
  requireMedia(Number.isSafeInteger(stamp), 'WebCodecs timestamp overflow');
  return stamp;
}

// Software AVC decoders can expose a padded coded surface around the visible rectangle.
export const paddedDimension = (pixels: number) => Math.ceil(pixels / 16) * 16 + 32;

export interface FilmFrame {
  /** Exact original track clock. The VideoFrame timestamp is only a decoder timestamp. */
  pts: number;
  duration: number;
  timescale: number;
  /** The caller owns this frame and must close it. */
  frame: VideoFrame;
}

export async function decodeGop(
  bytes: Uint8Array<ArrayBuffer>,
  track: VideoTrack,
  start: number,
  end: number,
  signal: AbortSignal,
  only?: number,
) {
  signal.throwIfAborted();
  const packets = track.packets.slice(start, end);
  const byTimestamp = new Map<number, number>();
  const seen = new Set<number>();
  const frames = new Map<number, FilmFrame>();
  const timestamps = packets.map(({ pts }, i) => {
    const stamp = decoderTimestamp(pts, track.timescale);
    requireMedia(!byTimestamp.has(stamp), 'Ambiguous WebCodecs video timestamp');
    byTimestamp.set(stamp, i);
    return stamp;
  });
  let error: unknown;
  const decoder = new VideoDecoder({
    error: (cause) => {
      error ??= cause;
    },
    output: (frame) => {
      const local = byTimestamp.get(frame.timestamp);
      if (
        local === undefined ||
        seen.has(local) ||
        frame.displayWidth !== track.config.codedWidth ||
        frame.displayHeight !== track.config.codedHeight ||
        frame.visibleRect?.width !== track.config.codedWidth ||
        frame.visibleRect.height !== track.config.codedHeight ||
        frame.codedWidth > paddedDimension(track.config.codedWidth!) ||
        frame.codedHeight > paddedDimension(track.config.codedHeight!)
      ) {
        error ??= new Error(
          'Unexpected decoded frame dimensions or timestamp. ' +
            JSON.stringify({
              pts: frame.timestamp,
              local,
              display: [frame.displayWidth, frame.displayHeight],
              coded: [frame.codedWidth, frame.codedHeight],
            }),
        );
        frame.close();
        return;
      }
      seen.add(local);
      const index = start + local;
      if (only !== undefined && only !== index) {
        frame.close();
        return;
      }
      const { pts, duration } = packets[local];
      frames.set(index, { pts, duration, timescale: track.timescale, frame });
    },
  });
  const close = () => {
    if (decoder.state !== 'closed') decoder.close();
  };
  signal.addEventListener('abort', close, { once: true });
  let succeeded = false;
  try {
    decoder.configure(track.config);
    for (const [i, packet] of packets.entries()) {
      decoder.decode(
        new EncodedVideoChunk({
          type: packet.key ? 'key' : 'delta',
          timestamp: timestamps[i],
          duration: decoderTimestamp(packet.pts + packet.duration, track.timescale) - timestamps[i],
          data: bytes.subarray(packet.offset, packet.offset + packet.size),
        }),
      );
    }
    await decoder.flush();
    signal.throwIfAborted();
    if (error) throw error;
    requireMedia(seen.size === packets.length, 'Missing decoded video frames');
    succeeded = true;
    return frames;
  } catch (cause) {
    signal.throwIfAborted();
    throw decoderFailure('Video', error ?? cause);
  } finally {
    signal.removeEventListener('abort', close);
    close();
    if (!succeeded) for (const { frame } of frames.values()) frame.close();
  }
}

function decoderFailure(kind: string, cause: unknown) {
  return new Error(
    kind + ' decode failed. ' + (cause instanceof Error ? cause.message : String(cause)),
    { cause },
  );
}

function waitForDequeue(decoder: AudioDecoder, stopped: Promise<never>) {
  let listener: () => void;
  const dequeued = new Promise<void>((resolve) => {
    listener = resolve;
    decoder.addEventListener('dequeue', listener, { once: true });
  });
  return Promise.race([dequeued, stopped]).finally(() => {
    decoder.removeEventListener('dequeue', listener);
  });
}

export async function decodeAudio(
  bytes: Uint8Array<ArrayBuffer>,
  track: AudioTrack,
  start: number,
  end: number,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const { sampleRate, numberOfChannels } = track.config;
  requireMedia(
    Number.isSafeInteger(start) &&
      Number.isSafeInteger(end) &&
      start >= track.firstSample &&
      end > start &&
      end <= track.firstSample + track.sampleCount &&
      (end - start) * numberOfChannels <= 8_000_000,
    'Audio seek outside source sample interval or above PCM quota',
  );
  const planes = Array.from({ length: numberOfChannels }, () => new Float32Array(end - start));
  let stop!: (cause: unknown) => void;
  const stopped = new Promise<never>((_resolve, reject) => {
    stop = reject;
  });
  void stopped.catch(() => undefined);
  let received = 0;
  let wanted = 0;
  let copied = 0;
  const decoder = new AudioDecoder({
    error: stop,
    output: (audio) => {
      try {
        const packet = track.packets[received++];
        requireMedia(
          packet &&
            // Chrome may truncate the codec clock to microseconds. Sample indices remain exact.
            Math.abs(audio.timestamp - decoderTimestamp(packet.start, sampleRate)) <= 1 &&
            audio.sampleRate === sampleRate &&
            audio.numberOfChannels === numberOfChannels &&
            audio.numberOfFrames === packet.frames,
          'Unexpected decoded audio sample clock or count. Packet ' +
            (received - 1) +
            ', timestamp ' +
            audio.timestamp +
            ', rate ' +
            audio.sampleRate +
            ', channels ' +
            audio.numberOfChannels +
            ', frames ' +
            audio.numberOfFrames,
        );
        const first = Math.max(start, packet.start);
        const last = Math.min(end, packet.start + packet.frames);
        if (first >= last) return;
        planes.forEach((plane, planeIndex) => {
          audio.copyTo(plane.subarray(first - start, last - start), {
            planeIndex,
            format: 'f32-planar',
            frameOffset: first - packet.start,
            frameCount: last - first,
          });
        });
        copied += last - first;
      } catch (cause) {
        stop(cause);
      } finally {
        audio.close();
      }
    },
  });
  const close = () => {
    if (decoder.state !== 'closed') decoder.close();
  };
  const abort = () => {
    stop(signal.reason);
    close();
  };
  signal.addEventListener('abort', abort, { once: true });
  try {
    decoder.configure(track.config);
    for (const packet of track.packets) {
      if (packet.start >= end) break;
      if (decoder.decodeQueueSize >= 16) await waitForDequeue(decoder, stopped);
      signal.throwIfAborted();
      wanted++;
      const timestamp = decoderTimestamp(packet.start, sampleRate);
      decoder.decode(
        new EncodedAudioChunk({
          type: 'key',
          timestamp,
          duration: decoderTimestamp(packet.start + packet.frames, sampleRate) - timestamp,
          data: bytes.subarray(packet.offset, packet.offset + packet.size),
        }),
      );
    }
    await Promise.race([decoder.flush(), stopped]);
    signal.throwIfAborted();
    requireMedia(received === wanted && copied === end - start, 'Missing decoded audio samples');
    return { start, end, sampleRate, planes, sourceStart: time(start, sampleRate) };
  } catch (cause) {
    signal.throwIfAborted();
    throw decoderFailure('Audio', cause);
  } finally {
    signal.removeEventListener('abort', abort);
    close();
  }
}
