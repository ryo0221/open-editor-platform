/** Packet times are PCM sample indices from the encoder, before muxer normalization.
 * Never guess a codec delay from the codec, packet size, platform or source waveform. */
export function aacWindow(rawPackets, originSamples, count, guard = 0) {
  if (
    !Array.isArray(rawPackets) ||
    !rawPackets.length ||
    ![originSamples, count, guard].every(Number.isSafeInteger) ||
    originSamples < 0 ||
    count <= 0 ||
    guard < 0
  )
    throw Error('Invalid AAC window');
  const first = rawPackets[0].pts;
  let cursor = first;
  for (const { pts, duration } of rawPackets) {
    if (
      !Number.isSafeInteger(pts) ||
      !Number.isSafeInteger(duration) ||
      pts !== cursor ||
      duration <= 0 ||
      !Number.isSafeInteger(pts + duration)
    )
      throw Error('Discontinuous AAC packet clock');
    cursor += duration;
  }
  const delay = originSamples - first;
  const edit = delay + guard;
  const tail = cursor - originSamples - guard - count;
  if (delay < 0 || edit > 0x7fffffff || tail < guard || originSamples + count > 0xffffffff)
    throw Error('Incomplete AAC presentation window');
  return { delay, edit, tail };
}
