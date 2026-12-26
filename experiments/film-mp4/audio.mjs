// A6a diagnostic only. These markers are never added to user media.
export const frame = 1024;
export const preroll = 4 * frame;
export const rate = 48000;
export const length = rate * 10;
export const marks = [0, 96000, 240000, 384000, length - 4096];
export function chirp(i) {
  const t = i / rate;
  return 0.52 * Math.sin(2 * Math.PI * (600 * t + 32000 * t * t) + Math.PI / 2);
}

export function fixture() {
  const pcm = new Float32Array(Math.ceil((preroll + length + 4096) / frame) * frame);
  for (const mark of marks) for (let i = 0; i < 4096; i++) pcm[preroll + mark + i] = chirp(i);
  return pcm;
}

// Measure only additional codec delay. elst.media_time also excludes our prefix.
// Correlation alone misses a muted attack: check both edges before publishing.
export function measure(pcm) {
  if (pcm.length < preroll + length || pcm.length % frame) throw Error('Incomplete AAC frames');
  let delay = 0,
    correlation = -1;
  for (let lag = 0; lag <= 4096; lag++) {
    let dot = 0,
      power = 0,
      reference = 0;
    for (let i = 1536; i < 3072; i += 12) {
      const value = chirp(i),
        sample = pcm[preroll + lag + i];
      dot += sample * value;
      power += sample * sample;
      reference += value * value;
    }
    const score = power ? dot / Math.sqrt(power * reference) : -1;
    if (score > correlation) {
      correlation = score;
      delay = lag;
    }
  }
  const primingSamples = preroll + delay;
  const paddingSamples = pcm.length - primingSamples - length;
  if (correlation < 0.9 || paddingSamples < 0) throw Error('Unresolved AAC presentation window');
  const edgesRmse = [0, length - 128].map((offset) => {
    let error = 0;
    for (let i = 0; i < 128; i++)
      error += (pcm[primingSamples + offset + i] - chirp(offset === 0 ? i : 4096 - 128 + i)) ** 2;
    return Math.sqrt(error / 128);
  });
  if (!edgesRmse.every((v) => v <= 0.18)) throw Error('AAC edge RMSE: ' + edgesRmse.join(', '));
  return {
    primingSamples,
    paddingSamples,
    preroll,
    delay,
    sourceSamples: length,
    decodedSamples: pcm.length,
    correlation,
    edgesRmse,
  };
}
