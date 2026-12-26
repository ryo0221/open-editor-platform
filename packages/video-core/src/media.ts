import { isTime, type Time } from './time';
import type { MediaAssetRef } from './model';
import { assertMediaAsset } from './validation';
/** Host promises verified immutable bytes pinned for lease lifetime. Never a URL. */
export interface MediaLease {
  asset: MediaAssetRef;
  read(offset: number, length: number, signal: AbortSignal): Promise<Uint8Array>;
  release(): void | Promise<void>;
}
export interface MediaReader {
  open(asset: MediaAssetRef, signal: AbortSignal): Promise<MediaLease>;
}
export interface ProbeBudget {
  maxReadBytes: number;
  maxTotalBytes: number;
  maxReads: number;
}
export interface ProbeInput {
  asset: Readonly<MediaAssetRef>;
  read(offset: number, length: number): Promise<Uint8Array>;
}
/** Probe remains injected and untrusted; it receives no release or URL capability. */
export interface MediaProbe<T> {
  probe(input: ProbeInput, signal: AbortSignal): Promise<unknown>;
  validate(result: unknown): T;
}
export async function probeMedia<T>(
  asset: MediaAssetRef,
  reader: MediaReader,
  probe: MediaProbe<T>,
  budget: ProbeBudget,
  signal: AbortSignal,
): Promise<T> {
  assertMediaAsset(asset);
  const pin = Object.freeze({ ...asset });
  const limits = { ...budget };
  if (
    ![limits.maxReadBytes, limits.maxTotalBytes, limits.maxReads].every(
      (n) => Number.isSafeInteger(n) && n > 0,
    )
  )
    throw new Error('Invalid probe budget');
  signal.throwIfAborted();
  const lease = await reader.open({ ...pin }, signal);
  let active = true;
  let total = 0;
  let reads = 0;
  const pending = new Set<Promise<Uint8Array>>();
  let validated: T;
  try {
    signal.throwIfAborted();
    assertMediaAsset(lease.asset);
    if (
      lease.asset.assetId !== pin.assetId ||
      lease.asset.sha256 !== pin.sha256 ||
      lease.asset.byteLength !== pin.byteLength
    )
      throw new Error('Media lease identity mismatch');
    const input: ProbeInput = {
      asset: pin,
      read(offset, length) {
        const work = (async () => {
          signal.throwIfAborted();
          if (!active) throw new Error('Probe reader expired');
          if (
            !Number.isSafeInteger(offset) ||
            !Number.isSafeInteger(length) ||
            offset < 0 ||
            length <= 0 ||
            offset > pin.byteLength - length ||
            length > limits.maxReadBytes ||
            total > limits.maxTotalBytes - length ||
            reads >= limits.maxReads
          )
            throw new Error('Probe read budget/range exceeded');
          total += length;
          reads++;
          const bytes = await lease.read(offset, length, signal);
          signal.throwIfAborted();
          if (!(bytes instanceof Uint8Array) || bytes.byteLength !== length)
            throw new Error('Short or invalid media read');
          return bytes.slice();
        })();
        pending.add(work);
        // Observe even a probe's unawaited rejection; drain before releasing the lease.
        void work.then(
          () => pending.delete(work),
          () => pending.delete(work),
        );
        return work;
      },
    };
    const result = await probe.probe(input, signal);
    signal.throwIfAborted();
    validated = probe.validate(result);
  } finally {
    active = false;
    await Promise.allSettled([...pending]);
    await lease.release();
  }
  // Validation is provisional until outstanding reads and asynchronous release finish.
  // A cancellation during either await must not become a successful probe result.
  signal.throwIfAborted();
  return validated;
}

/** Packet clocks in decode order, in ticks of the original track timebase. */
export interface MediaFrameClock {
  pts: number;
  duration: number;
  key: boolean;
}

/** Locate a frame by its half-open presentation interval and the GOP in decode order. */
export function indexMediaFrames(packets: readonly MediaFrameClock[], timescale: number) {
  if (!Number.isSafeInteger(timescale) || timescale <= 0 || !packets[0]?.key)
    throw new Error('Invalid media frame clock or missing initial keyframe');
  const frames = packets
    .map(({ pts, duration }, packet) => {
      const end = pts + duration;
      if (
        !Number.isSafeInteger(pts) ||
        !Number.isSafeInteger(duration) ||
        duration <= 0 ||
        !Number.isSafeInteger(end)
      )
        throw new Error('Invalid media frame interval');
      return Object.freeze({ pts, end, packet });
    })
    .sort((a, b) => a.pts - b.pts);
  if (frames.some((frame, i) => i > 0 && frames[i - 1].end > frame.pts))
    throw new Error('Overlapping media frame intervals');

  const groups = packets.flatMap((packet, i) => (packet.key ? [i] : []));
  const groupByPacket: number[] = [];
  groups.forEach((start, group) => {
    const end = groups[group + 1] ?? packets.length;
    for (let i = start; i < end; i++) groupByPacket.push(group);
  });
  return {
    frames: Object.freeze(frames),
    groups: Object.freeze(groups),
    locate(at: Time) {
      if (!isTime(at)) throw new Error('Invalid media seek time');
      const numerator = BigInt(at.value) * BigInt(timescale);
      const denominator = BigInt(at.timescale);
      let lo = 0;
      let hi = frames.length;
      while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (BigInt(frames[mid].pts) * denominator <= numerator) lo = mid + 1;
        else hi = mid;
      }
      const frame = frames[lo - 1];
      if (!frame || BigInt(frame.end) * denominator <= numerator)
        throw new Error('Seek outside a source frame interval');
      const group = groupByPacket[frame.packet];
      return {
        packet: frame.packet,
        start: groups[group],
        end: groups[group + 1] ?? packets.length,
      };
    },
  };
}
