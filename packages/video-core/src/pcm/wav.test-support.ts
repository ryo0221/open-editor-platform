export function wavFixture(
  bitDepth: 16 | 24,
  rate: number,
  channels: number,
  samples: number[],
  { extensible = false, oddChunk = false } = {},
): Uint8Array {
  const fmtSize = extensible ? 40 : 16;
  const bytesPerSample = bitDepth / 8;
  const dataSize = samples.length * bytesPerSample;
  const dataHeader = 20 + fmtSize + (oddChunk ? 10 : 0);
  const bytes = new Uint8Array(dataHeader + 8 + dataSize + (dataSize % 2));
  const view = new DataView(bytes.buffer);
  bytes.set([82, 73, 70, 70], 0); // RIFF
  view.setUint32(4, bytes.length - 8, true);
  bytes.set([87, 65, 86, 69, 102, 109, 116, 32], 8); // WAVEfmt
  view.setUint32(16, fmtSize, true);
  view.setUint16(20, extensible ? 0xfffe : 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * bytesPerSample * channels, true);
  view.setUint16(32, bytesPerSample * channels, true);
  view.setUint16(34, bitDepth, true);
  if (extensible) {
    view.setUint16(36, 22, true);
    view.setUint16(38, bitDepth, true);
    view.setUint32(40, channels === 1 ? 4 : 3, true);
    bytes.set([1, 0, 0, 0, 0, 0, 16, 0, 128, 0, 0, 170, 0, 56, 155, 113], 44);
  }
  if (oddChunk) {
    bytes.set([74, 85, 78, 75], dataHeader - 10); // JUNK
    view.setUint32(dataHeader - 6, 1, true);
    view.setUint8(dataHeader - 2, 42);
  }
  bytes.set([100, 97, 116, 97], dataHeader); // data
  view.setUint32(dataHeader + 4, dataSize, true);
  for (const [index, sample] of samples.entries()) {
    const at = dataHeader + 8 + index * bytesPerSample;
    view.setUint16(at, sample & 0xffff, true);
    if (bitDepth === 24) view.setUint8(at + 2, (sample >> 16) & 0xff);
  }
  return bytes;
}
