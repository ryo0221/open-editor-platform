import { animationSceneSvg2 } from '@editor-platform/animation-player/v2';
import { launchTestChromium } from '../test-host/browser';
import { applyReviewedMigration } from './migration-v4';
import { readFilmJson, resolveVideoV4 } from '@editor-platform/video-core';
import { expect, it } from 'vitest';
import {
  time,
  videoCommandV3,
  type AnimationClipV3,
  type VideoContentV3,
} from '@editor-platform/video-core';
import {
  evaluateAnimation2,
  prepareAnimation2,
  createAnimation2,
  createAnimationLayer2,
  createPreparedAnimationEmbed2,
} from '@editor-platform/animation-core/v2';
import { prepareAnimationTimelineV3 } from './timeline-v3';
function fixture(version = 'v1', x = 0): VideoContentV3 {
  const animation = createAnimation2();
  animation.compositions[0].layers = [createAnimationLayer2('rect', 'box', 960000)];
  animation.compositions[0].layers[0].transform.x = x;
  const prepared = prepareAnimation2(animation);
  const embed = createPreparedAnimationEmbed2(
    {
      artifactId: 'animation',
      versionId: version,
      contentHash: prepared.contentHash,
      compositionId: 'root',
    },
    prepared,
    'Pinned',
  );
  return {
    schema: 'video-core-prototype-v3',
    sources: [],
    sequence: {
      id: 'sequence',
      duration: time(6),
      frameRate: time(25),
      tracks: [{ id: 'visual', kind: 'visual', enabled: true, locked: false }],
      clips: [
        {
          id: 'animation-clip',
          kind: 'animation',
          trackId: 'visual',
          start: time(1),
          duration: time(2),
          sourceIn: time(0),
          sourceOut: time(4),
          rate: time(2),
          embed,
        },
      ],
    },
  };
}

it('samples native poses at placement/rate coordinates with half-open boundaries', () => {
  const value = fixture(),
    clip = value.sequence.clips[0] as AnimationClipV3;
  const timeline = prepareAnimationTimelineV3(value);
  expect(timeline.sample(time(0))).toEqual([]);
  expect(timeline.sample(time(3))).toEqual([]);
  expect(timeline.sample(time(2))[0].scene).toEqual(
    evaluateAnimation2(prepareAnimation2(clip.embed.snapshot), 'root', 480000),
  );
  expect(timeline.sample(time(1))[0].source.versionId).toBe('v1');
  value.sequence.clips.length = 0;
  expect(timeline.sample(time(2))).toHaveLength(1);
});
it('split preserves native pose and disabled tracks produce no scene', () => {
  const value = fixture();
  const edited = videoCommandV3({
    type: 'split',
    clipId: 'animation-clip',
    at: time(2),
    rightIds: { 'animation-clip': 'right' },
  }).apply(value);
  const pose = prepareAnimationTimelineV3(edited).sample(time(5, 2));
  expect(pose[0].clipId).toBe('right');
  expect(pose[0].scene).toEqual(prepareAnimationTimelineV3(value).sample(time(5, 2))[0].scene);
  edited.sequence.tracks[0].enabled = false;
  expect(prepareAnimationTimelineV3(edited).sample(time(5, 2))).toEqual([]);
});
it('refuses fractional native ticks instead of approximating preview/export', () => {
  expect(() => prepareAnimationTimelineV3(fixture()).sample(time(8, 7))).toThrow('fractional tick');
});

it('retains authorized versions only during explicit migration and compares rendered pixels', async () => {
  const original = fixture('v1', 200);
  const clip = original.sequence.clips[0] as AnimationClipV3;
  const controller = new AbortController();
  let released = 0,
    allowed = true;
  const port = {
    async list() {
      return [];
    },
    async retain() {
      return {
        snapshot: clip.embed.snapshot,
        assertAuthorized() {
          if (!allowed) throw Error('revoked');
        },
        release() {
          released++;
        },
      };
    },
  };
  const signal = controller.signal;
  const editable = () => signal.throwIfAborted();
  await expect(
    applyReviewedMigration(original, port, signal, editable, (command) => {
      allowed = false;
      command.apply(original);
    }),
  ).rejects.toThrow('revoked');
  expect(released).toBe(1);
  allowed = true;
  const pairs: string[][] = [];
  await applyReviewedMigration(original, port, signal, editable, (command) => {
    const migrated = command.apply(original);
    const resolve = () => {
      if (released !== 1) throw Error('expired');
      return clip.embed;
    };
    const result = readFilmJson(JSON.stringify(migrated), resolve);
    if (!result.ok || result.content.schema !== 'video-core-prototype-v4')
      throw Error('Missing pin');
    const timelines = [original, resolveVideoV4(result.content, resolve)].map(
      prepareAnimationTimelineV3,
    );
    for (const frame of [25, 50, 74])
      pairs.push(timelines.map((t) => animationSceneSvg2(t.sample(time(frame, 25))[0].scene)));
  });
  expect(released).toBe(2);
  const browser = await launchTestChromium();
  try {
    const page = await browser.newPage();
    const checks = await page.evaluate(async (frames) => {
      async function pixels(svg: string) {
        const img = new Image();
        img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
        await img.decode();
        const canvas = document.createElement('canvas');
        canvas.width = 320;
        canvas.height = 180;
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(img, 0, 0, 320, 180);
        return ctx.getImageData(0, 0, 320, 180).data;
      }
      return Promise.all(
        frames.map(async ([a, b]) => {
          const before = await pixels(a),
            after = await pixels(b);
          return before.some((x) => x !== 0) && before.every((x, i) => x === after[i]);
        }),
      );
    }, pairs);
    expect(checks).toEqual([true, true, true]);
  } finally {
    await browser.close();
  }
}, 30000);
