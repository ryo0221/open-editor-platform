import { canonicalJson } from '@editor-platform/artifact-core';
import type { SimulationMaterial } from '@editor-platform/simulation-core';
import { finiteAnswer, stepStageSettings, stepSeriesGrid, type StepAnswer } from './step-series';
import {
  changedParts,
  solverVersions,
  stepSeriesStoreOptions,
  type StageContext,
  type Kept,
} from './step-series-store';
import { resultStore } from './result-archive';
import type { stepTransfer } from './step-transfer';

type Plan = ReturnType<typeof stepTransfer>;
type Request = ReturnType<typeof stepStageSettings> &
  Pick<ReturnType<Plan['stage']>, 'actions' | 'hash' | 'placement'> & {
    material: Pick<SimulationMaterial, 'youngsModulus' | 'poissonsRatio' | 'density' | 'model'>;
  };

/** Only solved fields survive. Re-run geometry policy before every lookup and
 * always judge again from current strengths, rules and guarantee conditions. */
export async function pairStage(
  plan: Plan,
  side: 'before' | 'after',
  index: number,
  material: Request['material'],
  environment: unknown,
  solve: (request: Request, signal: AbortSignal) => Promise<StepAnswer>,
  signal: AbortSignal,
  store = resultStore(stepSeriesStoreOptions),
) {
  signal.throwIfAborted();
  if (
    !Number.isInteger(index) ||
    !stepSeriesGrid[index] ||
    material.model !== 'linear-elastic-isotropic'
  )
    throw Error('unsupported STEP stage');
  const { cad, solver, programs } = solverVersions(environment, 'pair');
  const stage = plan.stage(side);
  const { hash, actions, placement } = stage;
  const mesh = stepStageSettings(index);
  const context: StageContext = {
    shape: canonicalJson({ inputs: plan.review.evidence.inputs, side }),
    conditions: canonicalJson({ actions, placement }),
    solver: canonicalJson({ cad, solver, programs }),
    mesh: canonicalJson(mesh),
    material: canonicalJson(material),
  };
  const key = 'pair-' + hash.slice(7) + '/' + side + '/' + index;
  function checked(value: StepAnswer) {
    if (
      !finiteAnswer(value, plan.cases) ||
      value.solver !== solver.ngsolve ||
      value.mesher !== solver.gmsh ||
      value.displacementOrder !== mesh.displacementOrder
    )
      throw Error('STEP stage provenance mismatch');
    const rows = stage.check(value, mesh.tolerance);
    return { answer: value, rows, context };
  }
  let previous: Kept<StepAnswer> | undefined;
  try {
    previous = (await store.read(key)) as Kept<StepAnswer> | undefined;
    if (previous?.version === 1 && !changedParts(previous.context, context, false).length) {
      const result = checked(previous.value);
      signal.throwIfAborted();
      return { ...result, reused: true, saveError: undefined };
    }
  } catch {
    // A damaged stage is a cache miss. Never fall back to an older verdict.
  }
  signal.throwIfAborted();
  const answer = await solve({ ...mesh, material, hash, actions, placement }, signal);
  signal.throwIfAborted();
  const result = checked(answer);
  let saveError: string | undefined;
  try {
    await store.put(key, { version: 1, context, value: answer } satisfies Kept<StepAnswer>, {
      cancelled: () => signal.aborted,
    });
  } catch (error) {
    saveError = error instanceof Error ? error.message : String(error);
  }
  signal.throwIfAborted();
  return { ...result, reused: false, saveError };
}
