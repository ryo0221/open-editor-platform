/**
 * Default gates are read only in this Editor. This reads each gate's name and the time it runs
 * (OWD `gate.when`: `work` = during the work round only, `integration` = on the version about to
 * be integrated only, `both` or omitted = both), so the Editor can show it in words. An unknown
 * value is shown as it is; the Host's OWD check reports it.
 */
import { type OwdDefinition } from './types';

export type GateTiming = 'work' | 'integration' | 'both' | 'unknown';
export interface GateSummary {
  /** `''` for the definition's own gates, or the placement ID */
  placement: string;
  name: string;
  timing: GateTiming;
  /** the written value when `timing` is `unknown` */
  raw?: string;
}

export const GATE_TIMING_LABEL: Record<GateTiming, string> = {
  work: '作業中だけ',
  integration: '取り込み時だけ',
  both: '作業中と取り込み時',
  unknown: '不明な値',
};

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function timingOf(when: unknown): Pick<GateSummary, 'timing' | 'raw'> {
  if (when === undefined || when === 'both') return { timing: 'both' };
  if (when === 'work' || when === 'integration') return { timing: when };
  return { timing: 'unknown', raw: JSON.stringify(when) };
}

/** The definition's gates, then each placement's gates, in written order. */
export function gateSummaries(definition: OwdDefinition): GateSummary[] {
  const of = (placement: string, gates: unknown): GateSummary[] =>
    (Array.isArray(gates) ? gates : []).filter(isRecord).map((g) => ({
      placement,
      name: typeof g.name === 'string' ? g.name : '',
      ...timingOf(g.when),
    }));
  const placements: unknown[] = Array.isArray(definition.placements) ? definition.placements : [];
  return [
    ...of('', definition.gates),
    ...placements
      .filter(isRecord)
      .flatMap((p) => of(typeof p.id === 'string' ? p.id : '', p.gates)),
  ];
}

/**
 * Ways a gate change can check less than before. A Host shows them as warnings next to the change
 * so a person sees a weakened check before adopting it:
 * - `removed`: the gate no longer runs.
 * - `phases-narrowed`: it runs in fewer phases (or no longer in every phase).
 * - `timing-narrowed`: it runs at fewer times (`both` → `work` or `integration`), or at another time.
 * - `command-changed`: its command changed (whether it checks less can only be read by a person).
 * - `fields-removed`: a field it had (e.g. a comparison declaration) is gone.
 * - `limit-raised`: it may run longer before it is stopped.
 */
export type GateLoosening =
  | 'removed'
  | 'phases-narrowed'
  | 'timing-narrowed'
  | 'command-changed'
  | 'fields-removed'
  | 'limit-raised';
/** Phases a gate runs in: the written list, or `'all'` when it names none. */
export type GatePhases = string[] | 'all';
export interface GateChange {
  /** `''` for the definition's own gates, or the placement ID */
  placement: string;
  /** the gate's name after the change (before it, for a removal) */
  name: string;
  change: 'added' | 'removed' | 'changed';
  /** the whole gate record before and after (absent for an added / removed gate) */
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
  /** the command in full, before and after */
  runBefore?: string;
  runAfter?: string;
  /** phases the change affects: where it ran before and where it runs after */
  phasesBefore?: GatePhases;
  phasesAfter?: GatePhases;
  /**
   * A placement without its own `gates` runs the definition's gates; one with its own list runs only
   * that list. `inheritedBefore` / `inheritedAfter` mark a side where the placement ran the
   * definition's gate (so adding a placement's first gate shows the definition's gates it displaces).
   */
  inheritedBefore?: true;
  inheritedAfter?: true;
  loosened: GateLoosening[];
}

type GateRecord = { placement: string; gate: Record<string, unknown>; inherited?: true };
/** The gates each place runs: the definition's own, and per placement its own list or else the definition's. */
const gateRecords = (definition: OwdDefinition) => {
  const out: GateRecord[] = [];
  const of = (placement: string, gates: unknown, inherited?: true) => {
    for (const g of Array.isArray(gates) ? gates : [])
      if (isRecord(g)) out.push({ placement, gate: g, ...(inherited ? { inherited } : {}) });
  };
  of('', definition.gates);
  for (const p of Array.isArray(definition.placements) ? definition.placements : [])
    if (isRecord(p) && typeof p.id === 'string' && p.id)
      if (Array.isArray(p.gates)) of(p.id, p.gates);
      else of(p.id, definition.gates, true);
  return out;
};
/** Whether the placement runs the definition's gates (has no list of its own, even an empty one). */
const inheritsOn = (definition: OwdDefinition, placement: string) =>
  !(Array.isArray(definition.placements) ? definition.placements : []).some(
    (p) => isRecord(p) && p.id === placement && Array.isArray(p.gates),
  );
/** The inheritance marks of a change (left out when the placement ran its own gates on that side). */
const inheritedOf = (before?: GateRecord, after?: GateRecord) => ({
  ...(before?.inherited ? { inheritedBefore: true as const } : {}),
  ...(after?.inherited ? { inheritedAfter: true as const } : {}),
});
const phasesOf = (g: Record<string, unknown>): GatePhases =>
  Array.isArray(g.phases) && g.phases.length
    ? g.phases.filter((x): x is string => typeof x === 'string')
    : 'all';
const timingSet = (g: Record<string, unknown>) =>
  g.when === 'work'
    ? ['work']
    : g.when === 'integration'
      ? ['integration']
      : ['work', 'integration'];
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
function loosening(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): GateLoosening[] {
  const out: GateLoosening[] = [];
  const pb = phasesOf(before),
    pa = phasesOf(after);
  if (pa !== 'all' && (pb === 'all' || pb.some((p) => !pa.includes(p))))
    out.push('phases-narrowed');
  const tb = timingSet(before),
    ta = timingSet(after);
  if (tb.some((t) => !ta.includes(t))) out.push('timing-narrowed');
  if (before.run !== after.run) out.push('command-changed');
  // phases, when and limitSeconds have their own rules above and below (leaving them out widens the gate).
  if (
    Object.keys(before).some(
      (k) => !(k in after) && !['phases', 'when', 'limitSeconds'].includes(k),
    )
  )
    out.push('fields-removed');
  const lb = before.limitSeconds,
    la = after.limitSeconds;
  if (typeof lb === 'number' && (la === undefined || (typeof la === 'number' && la > lb)))
    out.push('limit-raised');
  return out;
}
/**
 * The gate changes from `before` to `after`, matched by placement and name. A Host shows each with
 * its full command, the record before and after, the phases it affects and how it checks less, and
 * runs none of them until a person adopts the change.
 */
export function workflowDefinitionGateChanges(
  before: OwdDefinition,
  after: OwdDefinition,
): GateChange[] {
  const a = gateRecords(before),
    b = gateRecords(after);
  const key = (x: { placement: string; gate: Record<string, unknown> }) =>
    `${x.placement}\u0000${String(x.gate.name)}`;
  const was = new Map(a.map((x) => [key(x), x])),
    now = new Map(b.map((x) => [key(x), x]));
  const out: GateChange[] = [];
  // A placement that runs the definition's gates on both sides changes with them: the definition's own entry shows it once
  const both = (x?: GateRecord, y?: GateRecord) => !!x?.inherited && !!y?.inherited;
  for (const x of b) {
    const old = was.get(key(x));
    const name = String(x.gate.name ?? '');
    if (both(old, x) || (!old && x.inherited && inheritsOn(before, x.placement))) continue;
    if (!old)
      out.push({
        placement: x.placement,
        name,
        change: 'added',
        after: x.gate,
        runAfter: String(x.gate.run ?? ''),
        phasesAfter: phasesOf(x.gate),
        ...inheritedOf(undefined, x),
        loosened: [],
      });
    else if (!same(old.gate, x.gate))
      out.push({
        placement: x.placement,
        name,
        change: 'changed',
        before: old.gate,
        after: x.gate,
        runBefore: String(old.gate.run ?? ''),
        runAfter: String(x.gate.run ?? ''),
        phasesBefore: phasesOf(old.gate),
        phasesAfter: phasesOf(x.gate),
        ...inheritedOf(old, x),
        loosened: loosening(old.gate, x.gate),
      });
  }
  for (const x of a)
    if (!now.has(key(x)) && !(x.inherited && inheritsOn(after, x.placement)))
      out.push({
        placement: x.placement,
        name: String(x.gate.name ?? ''),
        change: 'removed',
        before: x.gate,
        runBefore: String(x.gate.run ?? ''),
        phasesBefore: phasesOf(x.gate),
        ...inheritedOf(x),
        loosened: ['removed'],
      });
  return out;
}
