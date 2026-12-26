import type {
  DesignGeneration,
  DesignRecord,
  MeasureName,
  RejectedProposal,
  StopReason,
} from './design-record';
import { evaluationsUsed } from './design-record';
import { isUnsupportedJudgementReason } from './status';
import {
  evaluationHistory,
  isDesignGenerationOutOfRange,
  verifiedDesignEvaluation,
  type ResolvedDesignInputs,
} from './design-adoption';

/**
 * Proposals of the next dimensions (execution-design.md §6). A proposer is the Host's and may be
 * an AI: what it returns is data that is not trusted. It is checked here against the record, and
 * only what passes becomes a generation. A proposal can change dimensions inside their ranges
 * and nothing else: not the requirement, the material, the loads, the ranges or a verdict.
 */
/** `signal` aborts when the user stops the loop: a proposer that calls a service passes it on. */
export type DesignProposer = (input: ProposerInput, signal?: AbortSignal) => Promise<unknown>;

const measureNames: MeasureName[] = [
  'mass',
  'max-displacement',
  'max-von-mises',
  'yield-safety-factor',
];
/** What a proposer is told. Values that are not verified are named, never given as numbers. */
export interface ProposerInput {
  objective: DesignRecord['requirement']['objective'];
  constraints: { id: string; metric: MeasureName; bound: 'max' | 'min'; value: number }[];
  variables: { parameterId: string; name: string; unit: 'mm'; min: number; max: number }[];
  generations: {
    id: string;
    parent: string | null;
    values: number[];
    /**
     * `evaluated`: a current, verified evaluation (its values follow). `held`: a reference
     * result that is not recommended. `failed`: no result. `stale`: evaluated under other
     * conditions. `unevaluated`: not run yet. `unverified`: a result that is not a solved,
     * verified run with the volume the Host's kernel measured (a synthetic one, or one read
     * back before the kernel measured again). `out-of-range`: outside today's ranges.
     */
    state:
      | 'evaluated'
      | 'held'
      | 'failed'
      | 'stale'
      | 'unevaluated'
      | 'unverified'
      | 'out-of-range';
    verdict?: 'pass' | 'fail';
    measures?: Record<MeasureName, number>;
    /** The constraints this generation does not meet. */
    unmet?: string[];
    /**
     * Of an `evaluated` generation: what its evaluation says beside the values (#395), such as
     * a stress peak the mesh levels did not refine, or one at a sharp re-entrant edge. The
     * verdict stands under the judgement it was made by; these say how far the stress can be
     * relied on.
     */
    notes?: string[];
    /**
     * Of a `held` generation: why it is held. `convergence` is the relative change of each
     * checked measure between the two finest mesh levels beside the tolerance it must stay
     * within. `reference` holds the finest level's numbers: not verified, never a verdict.
     */
    hold?: {
      reasons: string[];
      convergence: { metric: MeasureName; change: number | null; tolerance: number }[];
      reference: Partial<Record<MeasureName, number>>;
    };
    /** Of a `failed` generation: how its evaluation ended and the reasons the run gave. */
    failure?: { status: string; reasons: string[] };
  }[];
  /** Proposals made so far, accepted or not: where a recorded list is read from. */
  proposalsMade: number;
}

export function proposerInput(record: DesignRecord, resolved: ResolvedDesignInputs): ProposerInput {
  return {
    objective: { ...record.requirement.objective },
    constraints: record.requirement.constraints.map(({ id, metric, bound, value }) => ({
      id,
      metric,
      bound,
      value,
    })),
    variables: record.variables.map(({ parameterId, name, unit, min, max }) => ({
      parameterId,
      name,
      unit,
      min,
      max,
    })),
    generations: record.generations.map((g) => {
      const head = { id: g.id, parent: g.parent, values: [...g.values] };
      if (isDesignGenerationOutOfRange(record, g)) return { ...head, state: 'out-of-range' };
      const { current } = evaluationHistory(record, resolved, g.id);
      if (!current) return { ...head, state: g.evaluations.length ? 'stale' : 'unevaluated' };
      if (current.status === 'held')
        return {
          ...head,
          state: 'held',
          hold: {
            reasons: [...current.reasons],
            convergence: current.convergence.map((c) => ({ ...c })),
            // What was measured on the finest level. The safety factor is a judgement read
            // from it and is never given for a held generation, whatever it is held for.
            reference: Object.fromEntries(
              measureNames.flatMap((m) => {
                const v = current.measures[m].value;
                return v === null || m === 'yield-safety-factor' ? [] : [[m, v]];
              }),
            ),
          },
        };
      const values = measureNames.map((m) => current.measures[m].value);
      if (
        current.status !== 'evaluated' ||
        (current.verdict !== 'pass' && current.verdict !== 'fail') ||
        values.some((v) => v === null)
      )
        return {
          ...head,
          state: 'failed',
          failure: { status: current.status, reasons: [...current.reasons] },
        };
      // Only what the shared judgement takes as verified gives its numbers to a proposer.
      if (!verifiedDesignEvaluation(record, resolved, g.id, current))
        return { ...head, state: 'unverified' };
      return {
        ...head,
        state: 'evaluated',
        verdict: current.verdict,
        measures: Object.fromEntries(measureNames.map((m, i) => [m, values[i]!])) as Record<
          MeasureName,
          number
        >,
        unmet: current.checks.filter((c) => c.verdict === 'fail').map((c) => c.constraintId),
        ...(current.reasons.length ? { notes: [...current.reasons] } : {}),
      };
    }),
    proposalsMade:
      record.generations.filter((g) => g.proposal).length + record.rejectedProposals.length,
  };
}

export type ProposalRejection =
  | 'malformed'
  | 'forbidden-key'
  | 'no-parent'
  | 'unknown-variable'
  | 'out-of-range'
  | 'duplicate';
export interface ValidProposal {
  parent: string;
  /** In the order of the record's variables (mm). */
  values: number[];
  /** The proposer's reason for each changed dimension, by parameter. */
  reasons: Record<string, string>;
  unmet: string[];
  rationale: string;
  predicted: Partial<Record<MeasureName, number>>;
}
export type ProposalCheck =
  | { ok: true; proposal: ValidProposal }
  | { ok: false; parent: string | null; reasons: ProposalRejection[] };

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
/** Dimensions closer than this (mm) are the same design. */
export const sameDesignTolerance = 1e-6;
const textLimit = 2000;

/** Checks a proposer's output against the record. Nothing in it is taken on trust (§6.1). */
export function validateProposal(
  record: DesignRecord,
  resolved: ResolvedDesignInputs,
  raw: unknown,
): ProposalCheck {
  const reasons = new Set<ProposalRejection>();
  const no = (parent: string | null = null): ProposalCheck => ({
    ok: false,
    parent,
    reasons: [...reasons],
  });
  if (!isRecord(raw)) return (reasons.add('malformed'), no());
  // Only these five: a key that would rewrite the requirement, a strength, a load, a range or a
  // verdict has no place to go.
  const allowed = ['parent', 'changes', 'unmet', 'rationale', 'predicted'];
  if (Object.keys(raw).some((k) => !allowed.includes(k))) reasons.add('forbidden-key');
  const parentId = typeof raw.parent === 'string' ? raw.parent : null;
  if (raw.parent !== undefined && parentId === null) reasons.add('malformed');
  const parent = record.generations.find((g) => g.id === parentId);
  const current =
    parent && !isDesignGenerationOutOfRange(record, parent)
      ? evaluationHistory(record, resolved, parent.id).current
      : undefined;
  if (!parent || !current) reasons.add('no-parent');

  const values = parent ? [...parent.values] : [];
  // The CAD's own IDs: `toString` and `__proto__` are some, which a plain object holds already or
  // does not keep (#408).
  const why = new Map<string, string>();
  if (!Array.isArray(raw.changes) || !raw.changes.length) reasons.add('malformed');
  else
    for (const change of raw.changes as unknown[]) {
      if (!isRecord(change)) {
        reasons.add('malformed');
        continue;
      }
      if (Object.keys(change).some((k) => !['parameterId', 'to', 'reason'].includes(k)))
        reasons.add('forbidden-key');
      const index = record.variables.findIndex((v) => v.parameterId === change.parameterId);
      if (typeof change.parameterId !== 'string') reasons.add('malformed');
      else if (index < 0) reasons.add('unknown-variable');
      if (change.reason !== undefined && typeof change.reason !== 'string')
        reasons.add('malformed');
      if (!finite(change.to)) {
        // A string, NaN or an infinity is no dimension.
        reasons.add(typeof change.to === 'number' ? 'out-of-range' : 'malformed');
        continue;
      }
      if (index < 0) continue;
      const variable = record.variables[index]!;
      if (change.to < variable.min || change.to > variable.max) reasons.add('out-of-range');
      if (why.has(variable.parameterId)) reasons.add('malformed');
      values[index] = change.to;
      why.set(
        variable.parameterId,
        typeof change.reason === 'string' ? change.reason.slice(0, textLimit) : '',
      );
    }

  const unmet: string[] = [];
  if (raw.unmet !== undefined) {
    if (!Array.isArray(raw.unmet) || raw.unmet.some((id) => typeof id !== 'string'))
      reasons.add('malformed');
    else unmet.push(...(raw.unmet as string[]));
  }
  // The unmet constraints are the parent's own, as measured: a proposer cannot declare one.
  const failing = current?.checks.filter((c) => c.verdict === 'fail').map((c) => c.constraintId);
  if (
    failing &&
    (new Set(unmet).size !== unmet.length || unmet.some((id) => !failing.includes(id)))
  )
    reasons.add('malformed');
  if (raw.rationale !== undefined && typeof raw.rationale !== 'string') reasons.add('malformed');
  const predicted: Partial<Record<MeasureName, number>> = {};
  if (raw.predicted !== undefined) {
    if (!isRecord(raw.predicted)) reasons.add('malformed');
    else
      for (const [key, value] of Object.entries(raw.predicted)) {
        if (!measureNames.includes(key as MeasureName)) reasons.add('forbidden-key');
        else if (!finite(value)) reasons.add('malformed');
        else predicted[key as MeasureName] = value;
      }
  }
  // The same dimensions as a generation there is (the parent included) are no new design.
  if (
    parent &&
    !reasons.size &&
    record.generations.some((g) =>
      g.values.every((v, i) => Math.abs(v - values[i]!) <= sameDesignTolerance),
    )
  )
    reasons.add('duplicate');
  if (reasons.size || !parent) return no(parent?.id ?? null);
  return {
    ok: true,
    proposal: {
      parent: parent.id,
      values,
      reasons: Object.fromEntries(why),
      unmet,
      rationale: typeof raw.rationale === 'string' ? raw.rationale.slice(0, textLimit) : '',
      predicted,
    },
  };
}

/** What a checked proposal adds as a generation: the Host inspects its shape and adds it. */
export function proposedGeneration(
  proposal: ValidProposal,
  proposer: { origin: 'ai-proposal' | 'rule-proposal'; name: string },
): Pick<DesignGeneration, 'parent' | 'origin' | 'values'> & {
  proposal: NonNullable<DesignGeneration['proposal']>;
  reasons: Record<string, string>;
} {
  return {
    parent: proposal.parent,
    origin: proposer.origin,
    values: [...proposal.values],
    reasons: { ...proposal.reasons },
    proposal: {
      unmet: [...proposal.unmet],
      rationale: proposal.rationale,
      // A prediction: what was measured is in the generation's evaluations only.
      predicted: { ...proposal.predicted },
      proposer: proposer.name,
    },
  };
}

/** The record with a refused proposal kept: its reasons, never its text. */
export function recordRejectedProposal(
  record: DesignRecord,
  rejection: Pick<RejectedProposal, 'at' | 'parent' | 'proposer' | 'reasons'>,
): DesignRecord {
  const result = structuredClone(record);
  result.rejectedProposals.push({
    at: rejection.at,
    after: record.generations.at(-1)?.id ?? null,
    // Only a generation the record has is named.
    parent: record.generations.some((g) => g.id === rejection.parent) ? rejection.parent : null,
    proposer: rejection.proposer,
    reasons: [...rejection.reasons],
  });
  return result;
}
/** The refused proposals since the last generation: the same after a reload. */
export const rejectedProposalStreak = (record: DesignRecord) => {
  const last = record.generations.at(-1)?.id ?? null;
  return record.rejectedProposals.filter((p) => p.after === last).length;
};

export const designStopLimits = {
  rejected: 3,
  flatGenerations: 2,
  massGain: 0.005,
  /** Generations in a row whose result could not be verified (held, or no result). */
  unverifiedGenerations: 3,
} as const;

/** How far a generation is from the requirement: 0 when it passes, more when further. */
function standing(
  record: DesignRecord,
  resolved: ResolvedDesignInputs,
  g: DesignGeneration,
): { violation: number; mass: number } | undefined {
  if (isDesignGenerationOutOfRange(record, g)) return undefined;
  const { current } = evaluationHistory(record, resolved, g.id);
  if (!current || current.status !== 'evaluated') return undefined;
  if (current.verdict !== 'pass' && current.verdict !== 'fail') return undefined;
  // What is not verified neither improves nor steers (the same rule as the proposer's input).
  if (!verifiedDesignEvaluation(record, resolved, g.id, current)) return undefined;
  const mass = current.measures.mass.value;
  if (mass === null) return undefined;
  const violation = current.checks.reduce(
    (sum, c) =>
      c.verdict === 'fail' && c.measured !== null
        ? sum + Math.abs(c.measured - c.limit) / Math.abs(c.limit)
        : sum,
    0,
  );
  return { violation, mass };
}

/**
 * Why the design loop stops now, from the record alone (§6.3); `undefined` while it may go on.
 * `cancelled` and `proposer-unavailable` are the Host's to say.
 */
export function designStopReason(
  record: DesignRecord,
  resolved: ResolvedDesignInputs,
): Exclude<StopReason, 'cancelled' | 'proposer-unavailable'> | undefined {
  const { limits } = record.requirement;
  // #447: a hold for the analysis method comes back for every dimension: no further proposal.
  if (
    record.generations.some((g) => {
      const last = g.evaluations.at(-1);
      return last?.status === 'held' && last.reasons.some(isUnsupportedJudgementReason);
    })
  )
    return 'analysis-unsupported';
  if (record.generations.length >= limits.generations) return 'generation-limit';
  if (evaluationsUsed(record) >= limits.evaluations) return 'evaluation-limit';
  if (rejectedProposalStreak(record) >= designStopLimits.rejected) return 'duplicate';
  // A generation improves when it comes closer to the requirement while nothing passes yet,
  // and, once something passes, when it passes and is lighter by more than the gain.
  // A generation with no verified result (held: its mesh levels disagree; or not solved at all)
  // says nothing about its dimensions: it is not a verified step without improvement. Such
  // generations are counted apart, so that a run of them ends the loop under its own name.
  let best: { violation: number; mass: number } | undefined;
  let flat = 0;
  let unverified = 0;
  let seen = false;
  for (const g of record.generations) {
    // History outside today's ranges is not part of this search: it neither helps nor counts.
    if (isDesignGenerationOutOfRange(record, g)) continue;
    const now = standing(record, resolved, g);
    if (!now) {
      unverified++;
      continue;
    }
    unverified = 0;
    const better =
      !best ||
      (best.violation > 0
        ? now.violation < best.violation
        : now.violation === 0 && now.mass <= best.mass * (1 - designStopLimits.massGain));
    if (better) best = now;
    // The first verified generation has nothing to improve on.
    flat = better || !seen ? 0 : flat + 1;
    seen = true;
  }
  if (flat >= designStopLimits.flatGenerations) return 'no-improvement';
  return unverified >= designStopLimits.unverifiedGenerations ? 'not-verified' : undefined;
}
/** The record with why its loop stopped. */
export function stopDesignRun(record: DesignRecord, reason: StopReason, at: string): DesignRecord {
  return { ...structuredClone(record), stop: { reason, at } };
}

type Evaluated = ProposerInput['generations'][number] & {
  measures: Record<MeasureName, number>;
};
/**
 * The proposer that uses no AI (§6.2): the same record gives the same proposal. Its first step
 * moves every dimension by a share of its range; later steps follow the change the last two
 * evaluated generations measured, towards the limit of the constraint that matters most. A
 * step that would repeat a generation already in the record is shortened.
 */
export function ruleDesignProposer(): DesignProposer {
  return async (input) => {
    const evaluated = input.generations.filter(
      (g): g is Evaluated => g.state === 'evaluated' && !!g.measures,
    );
    if (!evaluated.length) return unverifiedStep(input);
    const passing = evaluated.filter((g) => g.verdict === 'pass');
    const gap = (g: Evaluated) =>
      input.constraints.reduce((sum, c) => {
        const m = g.measures[c.metric];
        const short = c.bound === 'max' ? m - c.value : c.value - m;
        return short > 0 ? sum + short / Math.abs(c.value) : sum;
      }, 0);
    // The parent: the lightest that passes; while nothing passes, the nearest to passing.
    const parent = passing.length
      ? passing.reduce((a, b) => (b.measures.mass < a.measures.mass ? b : a))
      : evaluated.reduce((a, b) => (gap(b) < gap(a) ? b : a));
    const pass = parent.verdict === 'pass';
    // The constraint to steer by: the worst one unmet, or the nearest to its limit once passing.
    const margin = (c: ProposerInput['constraints'][number]) => {
      const m = parent.measures[c.metric];
      return (c.bound === 'max' ? c.value - m : m - c.value) / Math.abs(c.value);
    };
    const steer = [...input.constraints].sort((a, b) => margin(a) - margin(b))[0];
    const plain = (i: number) => {
      const v = input.variables[i]!;
      const width = v.max - v.min;
      return pass ? -0.125 * width : 0.25 * width;
    };
    const [a, b] = evaluated.slice(-2);
    const slope =
      evaluated.length > 1 && steer && a && b
        ? b.measures[steer.metric] - a.measures[steer.metric]
        : 0;
    // Aim a little inside the limit, so the next generation passes with a margin.
    const target = steer
      ? steer.value * (steer.bound === 'max' ? (pass ? 0.95 : 0.9) : pass ? 1.05 : 1.1)
      : 0;
    const scale = slope ? (target - parent.measures[steer!.metric]) / slope : 0;
    const round = (x: number) => Number(x.toFixed(3));
    const stepOf = (i: number) => {
      const step =
        slope && a && b && b.values[i] !== a.values[i] ? scale * (b.values[i]! - a.values[i]!) : 0;
      // No measured change to follow for this dimension, or one that points the wrong way.
      return step !== 0 && Math.sign(step) === Math.sign(plain(i)) ? step : plain(i);
    };
    const valuesAt = (share: number) =>
      input.variables.map((v, i) =>
        // Rounded, then held inside the range again: rounding may step over an end of it.
        Math.min(v.max, Math.max(v.min, round(parent.values[i]! + share * stepOf(i)))),
      );
    const tried = (values: number[]) =>
      input.generations.some((g) =>
        g.values.every((x, i) => Math.abs(x - values[i]!) <= sameDesignTolerance),
      );
    // A step that lands on a generation already there (one that failed to solve, say) is not
    // proposed again: a shorter step from the same parent is tried instead.
    // Steps from this parent that could not be verified (held, or no result). When there are
    // two or more, going on the same way has not helped: one dimension alone is moved instead,
    // the one those steps moved least first, so that another part of the range is looked at.
    const blocked = input.generations.filter(
      (g) => g.parent === parent.id && (g.state === 'held' || g.state === 'failed'),
    );
    const moved = (i: number) => {
      const v = input.variables[i]!;
      const width = v.max - v.min || 1;
      return (
        blocked.reduce((sum, g) => sum + Math.abs(g.values[i]! - parent.values[i]!), 0) / width
      );
    };
    const alone = (i: number, share: number) =>
      input.variables.map((v, j) =>
        j === i
          ? Math.min(v.max, Math.max(v.min, round(parent.values[j]! + share * plain(j))))
          : parent.values[j]!,
      );
    const order = input.variables.map((_, i) => i).sort((a, b) => moved(a) - moved(b) || a - b);
    const aside =
      blocked.length >= 2
        ? [1, 0.5]
            .flatMap((share) => order.map((i) => alone(i, share)))
            .find((values) => !tried(values))
        : undefined;
    const to = aside ?? [1, 0.5, 0.25, 0.125].map(valuesAt).find((values) => !tried(values));
    if (!to) return null;
    const changes = input.variables.flatMap((v, i) =>
      Math.abs(to[i]! - parent.values[i]!) <= sameDesignTolerance
        ? []
        : [
            {
              parameterId: v.parameterId,
              to: to[i]!,
              reason: aside
                ? 'この親からの案が続けて確かめられなかったので、この寸法だけを変える'
                : pass
                  ? '適合しているので、軽くする向きに寸法を減らす'
                  : '未達の制約を満たす向きに寸法を増やす',
            },
          ],
    );
    if (!changes.length) return null;
    return {
      parent: parent.id,
      changes,
      unmet: parent.unmet ?? [],
      rationale: aside
        ? '規則: 同じ親からの案が2つ以上、保留または解析失敗になったので、動かしていない寸法を1つだけ変えて別の場所を調べる。'
        : pass
          ? '規則: 適合した最軽量の世代から、制約の余裕が残る範囲で寸法を減らす。'
          : '規則: 最も適合に近い世代から、未達の制約に効く向きへ寸法を増やす。',
      predicted: {},
    };
  };
}

/**
 * #395: nothing is verified yet (the initial design is held, say). Whether a held design is safe
 * is not known, so no verdict is assumed and no number of it is steered by: from the latest held
 * generation one dimension alone is moved towards the stiffer end of its range, a half range
 * first and then a quarter, to look for a shape whose result can be verified. The loop's own
 * limit on unverified generations in a row still stops it.
 */
function unverifiedStep(input: ProposerInput) {
  const parent = input.generations.filter((g) => g.state === 'held').at(-1);
  if (!parent) return null;
  const tried = (values: number[]) =>
    input.generations.some((g) =>
      g.values.every((x, i) => Math.abs(x - values[i]!) <= sameDesignTolerance),
    );
  const alone = (i: number, share: number) =>
    input.variables.map((v, j) =>
      j === i
        ? Math.min(v.max, Number((parent.values[j]! + share * (v.max - v.min)).toFixed(3)))
        : parent.values[j]!,
    );
  const to = [0.5, 0.25]
    .flatMap((share) => input.variables.map((_, i) => alone(i, share)))
    .find((values) => !tried(values));
  if (!to) return null;
  const changes = input.variables.flatMap((v, i) =>
    Math.abs(to[i]! - parent.values[i]!) <= sameDesignTolerance
      ? []
      : [
          {
            parameterId: v.parameterId,
            to: to[i]!,
            reason:
              '結果を確かめられなかったので、安全かどうかは判断せず、この寸法だけを変えて確かめられる形を探す',
          },
        ],
  );
  if (!changes.length) return null;
  return {
    parent: parent.id,
    changes,
    unmet: [],
    rationale:
      '規則: 検証できた世代がまだ無い。保留の結果からは適合も未達も決めず、寸法を1つだけ変えて、結果を確かめられる形を探す。',
    predicted: {},
  };
}

/** A saved list of proposals, returned in order (tests and replays use it; no model is called). */
export function recordedDesignProposer(proposals: readonly unknown[]): DesignProposer {
  return async (input) => {
    const next = proposals[input.proposalsMade];
    return next === undefined ? null : structuredClone(next);
  };
}
