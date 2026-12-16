import {
  patchOnlyOperations,
  replaceRequest,
  type KindOperations,
} from '@editor-platform/artifact-kinds/operations';
import {
  assertAnalysis,
  calculateRun,
  createAnalysis,
  projectData,
  type AnalysisDocument,
} from '@editor-platform/analysis-core';
import { pinKey, type SourcePin } from '@editor-platform/calculation-core';

/**
 * 計算・分析ノート operations (docs/agent-operations-design.md K2, O3c): the model replaces the
 * whole note after `assertAnalysis` (`replaceAnalysis`), so an agent writes through the shared
 * `content.patch` into the recipe only: title, notes, parameters, steps, scenarios and outputs.
 * Inputs and retained sources (pinned Data) and runs (immutable results) stay closed.
 */
export const ANALYSIS_WRITABLE = [
  '/title',
  '/blocks/**',
  '/parameters/**',
  '/steps/**',
  '/scenarios/**',
  '/outputs/**',
] as const;

export function analysisChangeProblems(_before: AnalysisDocument, after: AnalysisDocument) {
  try {
    assertAnalysis(after);
    return [];
  } catch (error) {
    return [`analysis: ${error instanceof Error ? error.message : String(error)}`];
  }
}

/** Pinned sample Data (its content hash is the real hash of `native`, checked by a test). */
const native = {
  schemaVersion: 2,
  columns: [
    { id: 'qty', name: '数量', type: 'number' },
    { id: 'price', name: '単価', type: 'number' },
  ],
  rows: [
    { id: 'a', values: { qty: 2, price: 10 } },
    { id: 'b', values: { qty: 3, price: 20 } },
  ],
};
export const ANALYSIS_SAMPLE_PIN: SourcePin = {
  artifactId: 'sample-sales',
  domain: 'data',
  versionId: 'sample-sales-v1',
  contentHash: '08eb1f2291b217e8d9b1c841fbf3e83e7a6b3174402ecd8f7bbf52f96a810695',
};

/** A note over pinned Data: one input, a parameter, a derived column, two scenarios and a note. */
export function analysisSample(): AnalysisDocument {
  const type = { kind: 'decimal', unit: 'dimensionless' } as const;
  const columns = ['qty', 'price'];
  const key = pinKey(ANALYSIS_SAMPLE_PIN);
  return {
    ...createAnalysis('架空の売上メモ'),
    retainedSources: [
      {
        key,
        pin: structuredClone(ANALYSIS_SAMPLE_PIN),
        nativeContent: structuredClone(native),
        dependencies: [],
        table: projectData(native, columns),
      },
    ],
    inputs: [{ id: 'input', name: '売上', snapshotKey: key, selectedColumnIds: columns }],
    blocks: [{ id: 'memo', kind: 'note', text: '係数の前提', targetId: null }],
    parameters: [{ id: 'factor', label: '係数', type, value: '1' }],
    steps: [
      {
        id: 'revenue',
        op: 'derive',
        input: 'input',
        field: { id: 'revenue', label: '売上額', type },
        expression: {
          op: 'multiply',
          left: {
            op: 'multiply',
            left: { op: 'field', id: 'qty' },
            right: { op: 'field', id: 'price' },
          },
          right: { op: 'parameter', id: 'factor' },
        },
      },
    ],
    outputs: [
      { id: 'revenue-output', stepId: 'revenue', columns: ['revenue'], presentation: 'table' },
    ],
    scenarios: [
      { id: 'base', name: '基準', parameterValues: { factor: '1' } },
      { id: 'higher', name: '高め', parameterValues: { factor: '2' } },
    ],
  };
}

/**
 * Add one to the first whole-number parameter value of the selected (or first) scenario, or else
 * of the parameter's default.
 */
function example(content: AnalysisDocument, selected: readonly string[]) {
  const whole = (v: unknown): v is string => typeof v === 'string' && /^\d{1,12}$/.test(v);
  const scenarios = content.scenarios.map((s, i) => ({ s, i }));
  const scenario =
    scenarios.find(({ s }) => selected.includes(s.id)) ??
    scenarios.find(({ s }) => Object.values(s.parameterValues).some(whole));
  if (scenario) {
    const id = Object.keys(scenario.s.parameterValues).find((k) =>
      whole(scenario.s.parameterValues[k]),
    );
    if (id !== undefined) {
      const before = scenario.s.parameterValues[id] as string;
      return {
        summary: `${scenario.s.name}の${id}を 1 増やす`,
        operations: [
          replaceRequest([
            {
              path: `/scenarios/${scenario.i}/parameterValues/${id.replaceAll('~', '~0').replaceAll('/', '~1')}`,
              before,
              after: String(Number(before) + 1),
            },
          ]),
        ],
      };
    }
  }
  const p = content.parameters.findIndex((x) => whole(x.value));
  if (p < 0) return undefined;
  const before = content.parameters[p].value as string;
  return {
    summary: `${content.parameters[p].label}の既定値を 1 増やす`,
    operations: [
      replaceRequest([
        { path: `/parameters/${p}/value`, before, after: String(Number(before) + 1) },
      ]),
    ],
  };
}

/**
 * For the display unit check: the sample without scenarios (a new parameter needs a value in every
 * scenario) and with two runs of it.
 */
export async function analysisUnitSample(): Promise<AnalysisDocument> {
  const d = { ...analysisSample(), scenarios: [] };
  d.runs = [await calculateRun(d, 'first'), await calculateRun(d, 'second')];
  return d;
}

export const analysisOperations: KindOperations<AnalysisDocument> = {
  ...patchOnlyOperations<AnalysisDocument>(ANALYSIS_WRITABLE, analysisChangeProblems),
  conformance: {
    content: analysisSample,
    unitContent: analysisUnitSample,
    operationsFor: (content) => example(content, [])?.operations ?? [],
    outside: [replaceRequest([{ path: '/inputs/0/name', before: '売上', after: '別の売上' }])],
    example,
  },
};
