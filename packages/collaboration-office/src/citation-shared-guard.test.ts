import { describe, expect, it } from 'vitest';
import { assertNoSharedReference, containsSharedReference } from './reference-guard';
import { documentCodec } from './document';

describe('cross-artifact citations at the shared authority boundary (O2e-1)', () => {
  it('refuses a citation in shared content or in an operation payload', () => {
    const citation = { schemaVersion: 1, citationId: 'c1', handle: 'h1' };
    const cited = {
      schemaVersion: 3,
      blocks: [
        {
          id: 'p',
          type: 'paragraph',
          text: '',
          rich: [{ text: '', citedValue: { id: 'v1', citation } }],
        },
      ],
    };
    expect(containsSharedReference(cited)).toBe(true);
    expect(documentCodec.validate(cited)).toBe(false);
    // A step that would insert a cited value is refused before it is decoded.
    const step = {
      stepType: 'replace',
      slice: { content: [{ type: 'cited_value', attrs: { id: 'v1', citation } }] },
    };
    expect(() => assertNoSharedReference([step])).toThrow();
  });
});
