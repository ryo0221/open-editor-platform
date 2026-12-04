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
const quantity_ = { namespace: 'oep', name: 'quantity', version: 1 };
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
      representation: quantity_,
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
      representation: quantity_,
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
  it('registers matching adapters and refuses a declaration without them (O2a)', async () => {
    const registry = new ExtensionRegistry();
    const quantity = (amount: string) =>
      new TextEncoder().encode(`{"amount":"${amount}","scale":0,"unit":"mm"}`);
    const source = {
      listTargets: () => ({ items: [] }),
      checkSelector: () => [],
      project: async (snapshot: { content: unknown }) => ({
        bytes: quantity(String((snapshot.content as { value: number }).value)),
        requires: [],
      }),
      compareTargets: () => 'unknown' as const,
    };
    const base = counterExtension(hash);
    for (const definition of [
      { ...base, manifest: manifest({ references: referencesV1 }) as never },
      { ...base, manifest: manifest({ citations }) as never },
      {
        ...base,
        manifest: manifest({ references: { version: REFERENCES_ADDON } }) as never,
        citationSource: source,
      },
      {
        ...base,
        manifest: manifest({ references: referencesV1 }) as never,
        citationSource: { ...source, compareTargets: undefined as never },
      },
    ])
      expect(() => registry.install(definition, admission)).toThrow(/mismatch/);
    const registration = registry.install(
      {
        ...base,
        manifest: manifest({ references: referencesV1 }) as never,
        citationSource: source,
      },
      admission,
    );
    const snapshot = {
      artifactId: 'one',
      domain: 'example.counter',
      versionId: 'v1',
      revision: 1,
      contentHash: 'a'.repeat(64),
      content: { id: 'counter', value: 12 },
      dependencies: [],
    };
    const request = {
      target: { kind: 'cell', version: 1, selector: null },
      usage: 'value' as const,
      representation: quantity_,
      recipe: { schema: 'counter', version: 1, value: null },
    };
    const projected = await registration.citationSource!.project(
      snapshot,
      request,
      new AbortController().signal,
    );
    expect(new TextDecoder().decode(projected.bytes)).toBe('{"amount":"12","scale":0,"unit":"mm"}');
    await expect(
      registration.citationSource!.project(
        { ...snapshot, domain: 'other' },
        request,
        new AbortController().signal,
      ),
    ).rejects.toThrow();
    registration.uninstall();
    await expect(
      registration.citationSource!.project(snapshot, request, new AbortController().signal),
    ).rejects.toThrow('revoked');
    // references@0-draft packages keep working.
    expect(registry.install(counterReferenceExtension(hash), admission).references).toBeDefined();
  });
  it('requires local-edit for a citation destination', () => {
    const base = counterExtension(hash);
    const destination = {
      list: () => [],
      withoutCitations: (d: unknown) => d,
      checkPlace: () => [],
      insert: () => ({ type: 'x', label: 'x', apply: (c: never) => c }),
      update: () => ({ type: 'x', label: 'x', apply: (c: never) => c }),
      move: () => ({ type: 'x', label: 'x', apply: (c: never) => c }),
      remove: () => ({ type: 'x', label: 'x', apply: (c: never) => c }),
      duplicate: () => ({ type: 'x', label: 'x', apply: (c: never) => c }),
    };
    const ok = new ExtensionRegistry().install(
      { ...base, manifest: manifest({ citations }) as never, citationDestination: destination },
      admission,
    );
    expect(ok.citationDestination?.list({ id: 'counter', value: 1 })).toEqual([]);
    expect(() =>
      new ExtensionRegistry().install(
        {
          ...base,
          mount: undefined,
          manifest: {
            ...(manifest({ citations }) as typeof base.manifest),
            capabilities: ['persistence'],
          },
          citationDestination: destination,
        },
        admission,
      ),
    ).toThrow(/local-edit/);
    expect(() =>
      new ExtensionRegistry().install(
        {
          ...base,
          manifest: manifest({ citations }) as never,
          citationDestination: { ...destination, duplicate: undefined as never },
        },
        admission,
      ),
    ).toThrow(/mismatch/);
    expect(() =>
      new ExtensionRegistry().install(
        {
          ...base,
          manifest: manifest({ citations }) as never,
          citationDestination: { ...destination, withoutCitations: undefined as never },
        },
        admission,
      ),
    ).toThrow(/mismatch/);
  });
});
