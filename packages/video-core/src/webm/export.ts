import { checkWebmOpusLength } from './opus';
import { writeWebmOpus, type EncodedOpus, type EncodedVp8 } from './writer';

export interface WebmOpusPcm {
  sampleRate: 48_000;
  /** Complete output mix after resampling, including any silence between clips. */
  planes: readonly [Float32Array] | readonly [Float32Array, Float32Array];
}

export interface WebmOpusExportPort<Reservation> {
  /** Atomically create the run record and return its reservation. */
  reserve(): Promise<Reservation>;
  encode(
    pcm: WebmOpusPcm,
    signal?: AbortSignal,
  ): Promise<{ audio: EncodedOpus; video?: EncodedVp8 }>;
  /** Check cancellation before atomically publishing the output and receipt. A rejection leaves both unpublished. */
  finalize(reservation: Reservation, bytes: Uint8Array, signal?: AbortSignal): Promise<void>;
  /** Record the given reservation as unaccepted and remove any staged output. */
  recordUnaccepted(
    reservation: Reservation,
    failure: { status: 'failed' | 'cancelled'; cause: unknown },
  ): Promise<void>;
}

export async function exportWebmOpus<Reservation>(
  pcm: WebmOpusPcm,
  port: WebmOpusExportPort<Reservation>,
  signal?: AbortSignal,
): Promise<Reservation> {
  const outputSamples = pcm.planes[0]?.length ?? 0;
  checkWebmOpusLength(outputSamples);
  if (
    pcm.sampleRate !== 48_000 ||
    pcm.planes.length > 2 ||
    pcm.planes.some((plane) => plane.length !== outputSamples)
  ) {
    throw new RangeError('Expected matching 48 kHz PCM planes for WebM/Opus');
  }
  signal?.throwIfAborted();
  const reservation = await port.reserve();
  try {
    signal?.throwIfAborted();
    const { audio, video } = await port.encode(pcm, signal);
    signal?.throwIfAborted();
    if (audio.channels !== pcm.planes.length)
      throw new RangeError('Opus channel count differs from PCM');
    const bytes = writeWebmOpus(outputSamples, audio, video);
    signal?.throwIfAborted();
    await port.finalize(reservation, bytes, signal);
  } catch (cause) {
    await port.recordUnaccepted(reservation, {
      status: signal?.aborted ? 'cancelled' : 'failed',
      cause,
    });
    throw cause;
  }
  return reservation;
}
