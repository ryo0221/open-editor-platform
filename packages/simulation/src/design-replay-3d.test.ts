import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { designRecordFixtures, historyPath } from '@editor-platform/simulation-core';
import { missingSentence } from './design-compare-3d';
import { DesignReplay3D } from './design-replay-3d';
import type { GenerationViewSource } from './design-view';

// Nothing answers in a static render: what is checked is what each frame says of its generation
// before any material has come, and that the frames are the branch's generations and no more.
const source: GenerationViewSource = {
  shape: () => new Promise(() => {}),
  fields: () => new Promise(() => {}),
};
function frame(index: number) {
  const { record, resolved } = designRecordFixtures();
  const path = historyPath(record, 'G2');
  const html = renderToStaticMarkup(
    createElement(DesignReplay3D, {
      record,
      resolved,
      recordId: 'record',
      recordVersion: 'v1',
      source,
      path,
      index,
      missingText: missingSentence,
    }),
  );
  return { html, path };
}

describe('one branch replayed in one 3D view (#375)', () => {
  it('shows the recorded generation of the frame with its verdict and measures', () => {
    const first = frame(0);
    expect(first.path.map((g) => g.id)).toEqual(['G0', 'G1', 'G2']);
    expect(first.html).toContain('data-index="0"');
    expect(first.html).toContain('data-frames="3"');
    expect(first.html).toContain('data-generation="G0"');
    expect(first.html).toContain('コマ 1/3');
    expect(first.html).toContain('data-verdict="fail"');
    const last = frame(2);
    expect(last.html).toContain('data-generation="G2"');
    expect(last.html).toContain('コマ 3/3');
    expect(last.html).toContain('data-verdict="pass"');
    // The three measures of the frame, each with the record's value beside the shown text.
    for (const metric of ['mass', 'max-displacement', 'yield-safety-factor'])
      expect(last.html).toMatch(new RegExp(`data-measure="${metric}" data-value="[0-9.e-]+"`));
    expect(last.html).toContain('形状を読み込み中…（0/3）');
    expect(last.html).toContain('世代の間の形や値は作っていません');
  });

  it('holds the frame inside the branch when the index is outside it', () => {
    expect(frame(9).html).toContain('data-generation="G2"');
    expect(frame(-1).html).toContain('data-generation="G0"');
  });
});
