import type { ChangePolicy, SimulationDocument } from '@editor-platform/simulation-core';
import { editorTransfer } from './step-transfer';
import { standing, shapeStanding } from './load-case-series';
import { pairStage } from './pair-stage';
import { assessPairRows, comparePairRows, stepSeriesGrid, type StepAnswer } from './step-series';
import type { SimulationRunner } from './run-panel';
import type { Allowables } from './independent';

export async function solvePair(
  doc: SimulationDocument,
  id: string,
  editor: ReturnType<NonNullable<SimulationRunner['stepConditions']>> & { strength: Allowables },
  extra: { id: string; editor: typeof editor }[],
  policy: ChangePolicy,
  data: unknown,
  versions: unknown,
  files: { before: string; after: string },
  post: NonNullable<SimulationRunner['cadControl']>,
  signal: AbortSignal,
  progress: (s: string) => void,
  destination = editor.placement,
) {
  const plan = editorTransfer(
    data,
    policy,
    editor,
    extra.map((e) => e.editor),
    destination,
  );
  const ids = [id, ...extra.map((e) => e.id)];
  const stages = [];
  const reference: ReturnType<typeof assessPairRows>[] = [];
  for (const side of ['before', 'after'] as const) {
    const levels: Awaited<ReturnType<typeof pairStage>>[] = [];
    for (let i = 0; i < stepSeriesGrid.length; i++) {
      signal.throwIfAborted();
      progress(
        (side === 'before' ? '変更前' : '変更後') +
          ' · 独立再メッシュ ' +
          (i + 1) +
          ' / ' +
          stepSeriesGrid.length,
      );
      const level = await pairStage(
        plan,
        side,
        i,
        editor.material,
        versions,
        async (request, abort) =>
          (await post('step', { ...request, bytes: files[side] }, abort)) as StepAnswer,
        signal,
      );
      levels.push(level);
    }
    const cases = plan.cases.map((c, j) => {
      const current = assessPairRows(
        doc,
        ids[j]!,
        policy.inputs[side],
        levels.map((l) => l.rows[j]!),
        editor.strength,
      );
      if (side === 'before') reference.push(current);
      return {
        id: c.id,
        ...current.result,
        ...(side === 'after' && { comparison: comparePairRows(reference[j]!, current) }),
      };
    });
    const ranking = shapeStanding(
      cases.map((c, i) => standing(plan.cases[i]!, c, editor.strength)),
    );
    stages.push({ side, cases, ranking, levels: levels.map(({ rows: _rows, ...rest }) => rest) });
  }
  return { stages, studyId: id, destination, editor, extra, policy, versions };
}
