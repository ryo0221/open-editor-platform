import { canonicalJson } from '@editor-platform/artifact-core';
import type { ProposalDiffAdapter, SemanticChange } from '@editor-platform/editor-core';

/** One reviewable element of a kind's content: a stable ID, a label and its own properties. */
export interface DiffEntry {
  id: string;
  label: string;
  properties: Record<string, unknown>;
}

/** An entry from an item with an `id`: every other field is a property. */
export const diffEntry = <T extends { id: string }>(label: string, item: T): DiffEntry => ({
  id: item.id,
  label,
  properties: Object.fromEntries(Object.entries(item).filter(([key]) => key !== 'id')),
});

/**
 * A domain diff made from a kind's own list of entries (docs/agent-operations-design.md K4): added
 * and removed entries, and each changed property of an entry, named by the kind's labels. Kinds
 * whose content is lists of identified items use this instead of writing their own diff.
 */
export function entriesDiff<T>(
  domain: string,
  entries: (content: T) => DiffEntry[],
): ProposalDiffAdapter<T> {
  return {
    domain,
    has: (content, id) => entries(content).some((item) => item.id === id),
    diff(before, after) {
      const prev = new Map(entries(before).map((item) => [item.id, item]));
      const next = new Map(entries(after).map((item) => [item.id, item]));
      const changes: SemanticChange[] = [];
      for (const id of new Set([...prev.keys(), ...next.keys()])) {
        const earlier = prev.get(id);
        const later = next.get(id);
        const element = earlier ?? later!;
        const address = { domain, elementId: id, elementLabel: element.label };
        if (!earlier || !later) {
          changes.push({
            ...address,
            property: element.label,
            kind: earlier ? 'removed' : 'added',
            before: earlier?.properties,
            after: later?.properties,
          });
          continue;
        }
        for (const property of new Set([
          ...Object.keys(earlier.properties),
          ...Object.keys(later.properties),
        ])) {
          const a = earlier.properties[property];
          const b = later.properties[property];
          if (
            a !== b &&
            (a === undefined || b === undefined || canonicalJson(a) !== canonicalJson(b))
          )
            changes.push({ ...address, property, kind: 'property', before: a, after: b });
        }
      }
      return { changes, view: [], fallback: [] };
    },
  };
}
