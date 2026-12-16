import { analysisOperations } from './kind-operations';
import { defineKind } from '@editor-platform/artifact-kinds';
import { createAnalysis, isAnalysis, type AnalysisDocument } from '@editor-platform/analysis-core';

/** The 計算・分析ノート kind (docs/kind-registry-design.md). */
export const analysisKind = defineKind<AnalysisDocument>({
  kind: 'analysis',
  display: {
    family: 'data',
    iconName: 'analysis',
    units: [
      { id: 'step', label: { ja: '手順', en: 'step' }, at: '/steps' },
      { id: 'input', label: { ja: '入力', en: 'input' }, at: '/inputs' },
      { id: 'parameter', label: { ja: 'パラメータ', en: 'parameter' }, at: '/parameters' },
      { id: 'scenario', label: { ja: 'シナリオ', en: 'scenario' }, at: '/scenarios' },
      {
        id: 'output',
        label: { ja: '出力', en: 'output' },
        at: '/outputs',
        // Its fields name steps and columns; people choose how it is presented.
        sampleChange: (output) => {
          const o = output as { presentation: string };
          return { ...o, presentation: o.presentation === 'table' ? 'chart' : 'table' };
        },
      },
      { id: 'block', label: { ja: 'ブロック', en: 'block' }, at: '/blocks' },
      { id: 'run', label: { ja: '実行結果', en: 'run' }, at: '/runs' },
    ],
  },
  area: 'office',
  label: '計算・分析ノート',
  icon: '∑',
  description: '保存Dataの計算・条件別比較',
  creatable: true,
  create: (count) => ({ name: `計算・分析ノート ${count}`, content: createAnalysis() }),
  validate: isAnalysis,
  operations: analysisOperations,
});
