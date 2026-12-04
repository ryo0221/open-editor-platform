import { describe, expect, it } from 'vitest';
import { containsCrossCitation } from '@editor-platform/artifact-references/citations';
import { sharedSlideCitationReason, unsupportedSlideContent } from './canvas';

const deck = (citation?: object) => ({
  schemaVersion: 4,
  width: 960,
  height: 540,
  slides: [
    {
      id: 's1',
      title: 'One',
      background: '#fff',
      objects: [
        {
          id: 'o1',
          type: 'text',
          bounds: { x: 0, y: 0, width: 10, height: 10 },
          text: '',
          fill: '#000',
          ...(citation ? { citation } : {}),
        },
      ],
    },
  ],
});

describe('cross-artifact citations at the shared-editing boundary (O2d-3)', () => {
  it('refuses a deck that holds a citation, and lets others through', () => {
    const ref = { schemaVersion: 1, citationId: 'c1', handle: 'h1' };
    expect(unsupportedSlideContent(deck(ref))).toBe(sharedSlideCitationReason);
    expect(unsupportedSlideContent(deck())).toBeUndefined();
    expect(containsCrossCitation({ blocks: [{ rich: [{ citedValue: { citation: ref } }] }] })).toBe(
      true,
    );
    expect(containsCrossCitation({ citation: { schemaVersion: 2 } })).toBe(false);
  });
});
