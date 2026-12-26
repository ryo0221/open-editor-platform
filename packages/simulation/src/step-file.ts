export async function stepFile(reference: File, limit = 4500000) {
  if (!reference.size || reference.size > limit) throw Error();
  const bytes = new Uint8Array(await reference.arrayBuffer());
  const chunks = [];
  for (let i = 0; i < bytes.length; i += 8192)
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
  return { bytes, encoded: btoa(chunks.join('')) };
}
