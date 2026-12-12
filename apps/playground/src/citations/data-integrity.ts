/**
 * The code identity of the bundled Data projector: a digest over the sources of
 * `@editor-platform/structured-data` and every workspace package it depends on (its declared
 * dependency closure), so a change anywhere in the code that can shape a projection changes the
 * identity. The sources load lazily, once, the first time a Data citation is issued.
 */
import { contentHash } from '@editor-platform/artifact-core';

/** Kept equal to the dependency closure by `data-integrity.test.ts`. */
export const DATA_PROJECTOR_PACKAGES = Object.freeze([
  'artifact-core',
  'artifact-kinds',
  'artifact-references',
  'calculation-core',
  'canvas-ui',
  'collaboration-core',
  'editor-core',
  'editor-host',
  'editor-ui',
  'extension-contract',
  'extension-runtime',
  'property-input',
  'reuse-core',
  'spatial-index',
  'structured-data',
  'time-axis',
]);
const sources = import.meta.glob<string>(
  [
    '../../../../packages/{artifact-core,artifact-kinds,artifact-references,calculation-core,canvas-ui,collaboration-core,editor-core,editor-host,editor-ui,extension-contract,extension-runtime,property-input,reuse-core,spatial-index,structured-data,time-axis}/src/**/*.{ts,tsx}',
    '!**/*.test.{ts,tsx}',
    '!**/testing/**',
  ],
  { query: '?raw', import: 'default' },
);
const prefix = '../../../../packages/';
/** Paths (relative to `packages/`) the digest covers. */
export const dataProjectorSourcePaths = () =>
  Object.keys(sources)
    .map((k) => k.slice(prefix.length))
    .sort();

let digest: Promise<string> | undefined;
export function dataProjectorIntegrity(): Promise<string> {
  digest ??= (async () => {
    const keys = Object.keys(sources).sort();
    const texts = await Promise.all(keys.map((k) => sources[k]()));
    return `sha256:${await contentHash(keys.map((k, i) => [k.slice(prefix.length), texts[i]]))}`;
  })().catch((error: unknown) => {
    digest = undefined;
    throw error;
  });
  return digest;
}
