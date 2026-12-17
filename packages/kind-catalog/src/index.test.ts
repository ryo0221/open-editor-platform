import { describe, expect, it } from 'vitest';
import {
  displayProblems,
  displaySampleOf,
  formatChangeSummary,
} from '@editor-platform/artifact-kinds';
import { catalogDisplayOf, catalogKindOf, catalogKinds, summarizeCatalogChange } from './index';

// Runs in Node with no DOM: the catalog is what a Host's server reads.
describe('built-in kind display catalog', () => {
  it('loads without a DOM and lists each kind once', () => {
    expect(typeof (globalThis as { document?: unknown }).document).toBe('undefined');
    const kinds = catalogKinds().map((k) => k.kind);
    expect(new Set(kinds).size).toBe(kinds.length);
    expect(kinds.length).toBeGreaterThanOrEqual(30);
    for (const entry of catalogKinds()) {
      expect(catalogKindOf(entry.kind)).toBe(entry);
      expect(entry.display, entry.kind).toBeDefined();
      expect(displayProblems(entry.display!), entry.kind).toEqual([]);
      expect(catalogDisplayOf(entry).family).toBe(entry.display!.family);
    }
    expect(catalogKindOf('example.unknown')).toBeUndefined();
  });

  it('validates content only for kinds whose validity needs no Host input', () => {
    const without = catalogKinds()
      .filter((k) => !k.validate)
      .map((k) => k.kind);
    expect(without).toEqual(['structured-graph']);
    for (const entry of catalogKinds()) {
      expect(entry.validate?.(null) ?? false, entry.kind).toBe(false);
      expect(entry.validate?.('text') ?? false, entry.kind).toBe(false);
    }
  });

  it('is frozen', () => {
    expect(Object.isFrozen(catalogKinds())).toBe(true);
    for (const entry of catalogKinds()) expect(Object.isFrozen(entry)).toBe(true);
  });

  it('summarizes each kind sample without Host inputs', async () => {
    let summarized = 0;
    for (const entry of catalogKinds()) {
      // Kinds built from Host inputs make their samples from them; the Host's test covers those.
      let sample: { before: unknown; after: unknown } | undefined;
      try {
        sample = await displaySampleOf({ ...entry.registered, validate: () => true });
      } catch (error) {
        expect(String(error), entry.kind).toMatch(/has no Host input/);
        continue;
      }
      if (!sample) continue;
      expect(entry.validate?.(sample.before), entry.kind).toBe(true);
      expect(entry.validate?.(sample.after), entry.kind).toBe(true);
      const summary = summarizeCatalogChange(entry, sample.before, sample.after);
      expect(summary.kind, entry.kind).toBe(entry.kind);
      expect(formatChangeSummary(summary), entry.kind).not.toBe('');
      expect(summarizeCatalogChange(entry, sample.before, sample.before).changes).toBe(0);
      summarized++;
    }
    expect(summarized).toBeGreaterThan(20);
  });
});
