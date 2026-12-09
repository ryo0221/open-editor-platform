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
