import type { AnimationEmbed2 } from '@editor-platform/animation-core/v2';
import { canonicalJson } from '@editor-platform/artifact-core';
import {
  assertVideoContentV3,
  migrateVideoV3,
  type VideoContentV3,
} from '@editor-platform/video-core';
import type { AnimationSourcePort } from './host-v3';
import { prepareVideoAnimationPin } from './native-pin';

/** Called after explicit confirmation. The host applies synchronously inside the lease scope.
 * A retained version proves identity for migration, not authorization for a later render. */
export async function applyReviewedMigration(
  reviewed: VideoContentV3,
  port: AnimationSourcePort,
  signal: AbortSignal,
  assertEditable: () => void,
  execute: (operation: ReturnType<typeof migrateVideoV3>) => void,
) {
  signal.throwIfAborted();
  assertEditable();
  assertVideoContentV3(reviewed);
  const draft = structuredClone(reviewed);
  const retained = new Map<string, Awaited<ReturnType<AnimationSourcePort['retain']>>>();
  let active = true;
  try {
    const versions = new Map<string, AnimationEmbed2>();
    for (const clip of draft.sequence.clips) {
      if (clip.kind !== 'animation') continue;
      const ref = clip.embed.source;
      const key = canonicalJson(ref);
      if (retained.has(key)) continue;
      const lease = await port.retain({ ...ref }, signal);
      retained.set(key, lease);
      signal.throwIfAborted();
      lease.assertAuthorized();
      const pin = prepareVideoAnimationPin(ref, lease.snapshot);
      versions.set(key, { ...clip.embed, snapshot: pin.snapshot });
    }
    const command = migrateVideoV3(draft, (ref) => {
      const key = canonicalJson(ref);
      retained.get(key)?.assertAuthorized();
      return versions.get(key);
    });
    const apply = command.apply;
    execute({
      ...command,
      apply(value) {
        if (!active) throw Error('Migration review expired');
        signal.throwIfAborted();
        assertEditable();
        return apply(value);
      },
    });
  } finally {
    active = false;
    for (const lease of retained.values()) lease.release();
  }
}
