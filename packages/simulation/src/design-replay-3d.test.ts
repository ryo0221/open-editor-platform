import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { designRecordFixtures, historyPath } from '@editor-platform/simulation-core';
import { missingSentence } from './design-compare-3d';
import {
  DesignReplay3D,
  replayBlock,
  sharedOfSummaries,
  type FrameSummary,
} from './design-replay-3d';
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
    // Where the values come from is said in the frame, as it is beside the two panes.
    expect(last.html).toContain('data-provenance="synthetic"');
    expect(last.html).toContain('合成');
    expect(last.html).toContain('世代の間の形や値は作っていません');
  });

  it('holds the frame inside the branch when the index is outside it', () => {
    expect(frame(9).html).toContain('data-generation="G2"');
    expect(frame(-1).html).toContain('data-generation="G0"');
  });

  it('holds a fixed block of a long branch, which does not move with every step', () => {
    expect(replayBlock(3, 2)).toEqual({ from: 0, count: 3, limited: false });
    expect(replayBlock(64, 63)).toEqual({ from: 0, count: 64, limited: false });
    // 66 generations: the first 64 frames share one block, the last two the block ending at the
    // leaf. Inside a block no step changes what the colours are measured over.
    for (const at of [0, 1, 62, 63])
      expect(replayBlock(66, at)).toEqual({ from: 0, count: 64, limited: true });
    for (const at of [64, 65])
      expect(replayBlock(66, at)).toEqual({ from: 2, count: 64, limited: true });
    expect(replayBlock(200, 130)).toEqual({ from: 128, count: 64, limited: true });
    expect(replayBlock(200, 199)).toEqual({ from: 136, count: 64, limited: true });
  });

  it('shares one range, legend and scale over the summaries of the frames', () => {
    type Field = NonNullable<FrameSummary['field']>;
    const scalar = (id: string, canDeform = false) => ({ id, label: id, unit: 'MPa', canDeform });
    const a: Field = {
      scalars: [scalar('von-mises'), scalar('max-principal')],
      ranges: { 'von-mises': [1, 200], 'max-principal': [-5, 90] },
      scale: 40,
    };
    const b: Field = {
      scalars: [scalar('von-mises')],
      ranges: { 'von-mises': [0.5, 120] },
      scale: 25,
    };
    const one = sharedOfSummaries([a, b]);
    // Only what every solved frame has is in the legend; the range spans all of them; the scale
    // is that of the frame that moves most.
    expect(one.scalars.map((s) => s.id)).toEqual(['von-mises']);
    expect(one.range('von-mises')).toEqual([0.5, 200]);
    expect(one.range('max-principal')).toEqual([-5, 90]);
    expect(one.scale).toBe(25);
    const none = sharedOfSummaries([]);
    expect(none.scalars).toEqual([]);
    expect(none.range('von-mises')).toBeUndefined();
    expect(none.scale).toBe(0);
  });
});
