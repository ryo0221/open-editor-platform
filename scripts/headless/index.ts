import process from 'node:process';
import { contentHash } from '@editor-platform/artifact-core';
import {
  prepareOperations,
  recheckPrepared,
  reviewDiffOf,
  matchesPrepared,
} from '@editor-platform/artifact-kinds/operations';
import { assemble } from './registry';
import type { HeadlessModule, Source } from './api';

// The build supplies the hash of the complete executable bundle. Host inputs are scoped by kind.
declare const OEP_BUILD: string;
const runtime = [OEP_BUILD, process.versions.node, process.versions.icu, process.versions.tz];
const fixed = (source: Source) =>
  [source.base?.artifactId, source.base?.versionId, source.base?.contentHash].every(
    (id) => typeof id === 'string' && id.trim().length > 0,
  );
const createHeadless: HeadlessModule['createHeadless'] = async (inputs = {}) => {
  const { registry, pins, unavailable } = await assemble(inputs);
  const platform = (kind: string) => JSON.stringify([...runtime, pins.get(kind) ?? null]);
  return {
    unavailable,
    kinds: () => registry.all().map((k) => k.kind),
    operationsOf: registry.operationsOf,
    writableOf: (kind) => registry.get(kind)?.operations?.patch?.writable ?? [],
    validate: registry.validate,
    create(kind, count) {
      const entry = registry.get(kind);
      if (!entry?.creatable) throw Error('Kind not available for creation: ' + kind);
      const initial = entry.create(count);
      if (!entry.validate(initial.content)) throw Error('Invalid initial content: ' + kind);
      return initial;
    },
    async prepare(kind, current, proposal) {
      const entry = registry.get(kind);
      if (!fixed(current))
        return {
          status: 'refused',
          reason: 'invalid-input',
          message: 'A saved source is required',
        };
      if (entry && !entry.validate(current.content))
        return { status: 'refused', reason: 'invalid-content', message: 'Invalid source' };
      const result = await prepareOperations(
        entry,
        structuredClone(current),
        {
          ...structuredClone(proposal),
          platform: platform(kind),
        },
        reviewDiffOf(entry),
      );
      if (result.status === 'refused') return result;
      const review = result.review.review;
      if (review.status !== 'ready')
        return { status: 'refused', reason: 'command-failed', message: 'Review unavailable' };
      const { domain, elementIds, changes, view, fallback } = review;
      return {
        status: 'ready',
        record: result.record,
        result: result.result,
        diff: { domain, elementIds, changes, view, fallback },
      };
    },
    async recheck(kind, record, current) {
      const entry = registry.get(kind);
      if (!fixed(current))
        return { ok: false, reason: 'stale-source', message: 'A saved source is required' };
      return recheckPrepared(
        entry,
        structuredClone(record),
        structuredClone(current),
        platform(kind),
        reviewDiffOf(entry),
      );
    },
  };
};
export { createHeadless, contentHash, matchesPrepared };
