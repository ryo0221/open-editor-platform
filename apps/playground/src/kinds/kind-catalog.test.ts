import { describe, expect, it } from 'vitest';
import { displaySampleOf, summarizeChange } from '@editor-platform/artifact-kinds';
import { catalogKinds, summarizeCatalogChange } from '@editor-platform/kind-catalog';
import { engineeringDefinitions } from './engineering';
import { officeDefinitions } from './office';

// The headless display catalog must stay the Playground's built-in kinds: a kind added here and
// not there would show as unknown on a Host's server (docs/deliverable-display-design.md).
const hostKinds = [...officeDefinitions, ...engineeringDefinitions];

describe('kind display catalog', () => {
  it('lists the same kinds, areas, names and display declarations as the Playground', () => {
    const catalog = catalogKinds();
    expect(catalog.map((k) => k.kind)).toEqual(hostKinds.map((k) => k.kind));
    for (const [i, entry] of catalog.entries()) {
      const host = hostKinds[i]!;
      expect([entry.area, entry.label, entry.icon], entry.kind).toEqual([
        host.area,
        host.label,
        host.icon,
      ]);
      expect(entry.display?.family, entry.kind).toBe(host.display?.family);
      expect(entry.display?.iconName, entry.kind).toBe(host.display?.iconName);
      expect(
        entry.display?.units?.map((u) => [u.id, u.at, u.label, u.sameMembersAs]),
        entry.kind,
      ).toEqual(host.display?.units?.map((u) => [u.id, u.at, u.label, u.sameMembersAs]));
      expect(entry.registered.operations?.review?.domain, entry.kind).toBe(
        host.operations?.review?.domain,
      );
    }
  });

  it('counts every kind sample exactly as the Playground counts it', async () => {
    let compared = 0;
    for (const [i, entry] of catalogKinds().entries()) {
      const host = hostKinds[i]!;
      const sample = await displaySampleOf(host);
      if (!sample) continue;
      if (entry.validate)
        for (const content of [sample.before, sample.after, {}])
          expect(entry.validate(content), entry.kind).toBe(host.validate(content));
      expect(summarizeCatalogChange(entry, sample.before, sample.after), entry.kind).toEqual(
        summarizeChange(host, sample.before, sample.after),
      );
      compared++;
    }
    expect(compared).toBeGreaterThan(20);
  });
});
