/** Host-private experimental format. Never passed through Basic/controlled messages. */
import type { ArtifactVersion } from '@editor-platform/artifact-core';
import type { Pin } from '@editor-platform/geo-core';
export const sourceBudgets = {
  actions: 10,
  bytes: 65536,
  depth: 24,
  layers: 10,
  features: 200,
  vertices: 1000,
};
export const sourceLimits = {
  originals: 100000,
  record: 262144,
  versions: 16,
  total: 4194304,
  sources: 10,
};
export interface SourceManifest {
  schemaVersion: 1;
  name: string;
  format: 'csv' | 'geojson' | 'png' | 'jpeg';
  byteLength: number;
  bytesHash: string;
}
export interface SourceClosure {
  sourceId: string;
  resourceId: string;
  pin: Pin;
  sourceVersion: ArtifactVersion<SourceManifest>;
  /** Exact explicit import mapping, axis, field types and exclusion decision. */
  recipe: { [key: string]: unknown };
  encoding: 'base64';
  bytes: string;
}
function requireValue(ok: unknown, code: string): asserts ok {
  if (!ok) throw Error(code);
}
export function decodeOriginal(text: string): Uint8Array {
  requireValue(
    typeof text === 'string' &&
      text.length <= Math.ceil(sourceLimits.originals / 3) * 4 &&
      /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(text),
    'SourceEncoding',
  );
  const raw = atob(text);
  requireValue(btoa(raw) === text, 'SourceEncoding');
  return Uint8Array.from(raw, (ch) => ch.charCodeAt(0));
}
export async function originalHash(bytes: Uint8Array) {
  return (
    'sha256:' +
    Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes))), (b) =>
      b.toString(16).padStart(2, '0'),
    ).join('')
  );
}
