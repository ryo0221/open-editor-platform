import { describe, expect, it } from 'vitest';
import {
  CITATIONS_ADDON,
  REFERENCES_ADDON,
  REFERENCES_ADDON_V1,
  REFERENCES_ADDON_VERSIONS,
} from '@editor-platform/extension-contract';
import { counterExtension, counterReferenceExtension } from '@editor-platform/extension-sample';
import { ExtensionRegistry, parseManifest } from './index';

const hash = `sha256:${'3'.repeat(64)}`;
const admission = { trust: 'trusted' as const, verifiedPackageHash: hash };
const png = { namespace: 'oep', name: 'image-png', version: 1 };
const quantity = { namespace: 'oep', name: 'quantity', version: 1 };
const referencesV1 = {
  version: REFERENCES_ADDON_V1,
  provides: [
    {
      target: { kind: 'artifact', version: 1 },
      usage: 'display',
      representation: png,
      maxProjectionBytes: 2_000_000,
      reproducible: true,
    },
    {
      target: { kind: 'cell', version: 1 },
      usage: 'value',
      representation: quantity,
      maxProjectionBytes: 1024,
      reproducible: true,
    },
  ],
};
const citations = {
  version: CITATIONS_ADDON,
  accepts: [
    {
      usage: 'value',
      representation: quantity,
      destination: {
        address: { kind: 'sheet-cell', version: 1 },
        placement: 'input',
        dimensions: ['m'],
      },
    },
  ],
  operations: ['insert', 'update', 'move', 'remove', 'duplicate'],
};
const manifest = (addons: unknown) => ({ ...counterExtension(hash).manifest, addons });

describe('citation add-on declarations', () => {
  it('reads references@0-draft unchanged and references@1-draft with provides tuples', () => {
    expect(REFERENCES_ADDON_VERSIONS).toEqual([REFERENCES_ADDON, REFERENCES_ADDON_V1]);
    expect(parseManifest(manifest({ references: { version: REFERENCES_ADDON } })).addons).toEqual({
      references: { version: REFERENCES_ADDON },
    });
    const parsed = parseManifest(manifest({ references: referencesV1, citations }));
    expect(parsed.addons).toEqual({ references: referencesV1, citations });
    expect(Object.isFrozen(parsed.addons?.citations?.accepts[0].destination)).toBe(true);
  });
  it('refuses malformed declarations', () => {
    const bad: unknown[] = [
      { references: { version: REFERENCES_ADDON, provides: referencesV1.provides } },
      { references: { version: REFERENCES_ADDON_V1 } },
      { references: { version: REFERENCES_ADDON_V1, provides: [] } },
      { references: { ...referencesV1, extra: 1 } },
      {
        references: { ...referencesV1, provides: [{ ...referencesV1.provides[0], usage: 'run' }] },
      },
      {
        references: {
          ...referencesV1,
          provides: [referencesV1.provides[0], referencesV1.provides[0]],
        },
      },
      {
        references: {
          ...referencesV1,
          provides: [{ ...referencesV1.provides[0], purposes: ['compute'] }],
        },
      },
      { citations: { ...citations, version: 'citations@1-draft' } },
      { citations: { ...citations, operations: ['update'] } },
      { citations: { ...citations, operations: ['insert', 'insert'] } },
      { citations: { ...citations, operations: ['insert', 'rename'] } },
      { citations: { ...citations, accepts: [] } },
      {
        citations: {
          ...citations,
          accepts: [
            {
              ...citations.accepts[0],
              destination: { ...citations.accepts[0].destination, dimensions: ['parsec'] },
            },
          ],
        },
      },
      {
        citations: {
          ...citations,
          accepts: [{ ...citations.accepts[0], representation: { ...png, version: 0 } }],
        },
      },
    ];
    for (const addons of bad) expect(() => parseManifest(manifest(addons))).toThrow();
  });
  it('does not register a package that declares the new add-ons yet', () => {
    const registry = new ExtensionRegistry();
    for (const addons of [{ references: referencesV1 }, { citations }])
      expect(() =>
        registry.install(
          { ...counterExtension(hash), manifest: manifest(addons) as never },
          admission,
        ),
      ).toThrow('Citation add-ons are not supported');
    // references@0-draft packages keep working.
    expect(registry.install(counterReferenceExtension(hash), admission).references).toBeDefined();
  });
});
