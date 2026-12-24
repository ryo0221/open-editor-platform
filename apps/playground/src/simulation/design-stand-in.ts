import { useEffect, useMemo, useRef, useState } from 'react';
import {
  designEvaluation,
  designInputHash,
  evaluationHistory,
  recordRejection,
  type DesignEvaluation,
  type DesignRecord,
  type ResolvedDesignInputs,
} from '@editor-platform/simulation-core';
import type { DesignDecisionPorts } from '@editor-platform/simulation/design-compare';

/** How long the stand-in takes to answer. Long enough to cancel by hand. */
export const standInMs = 1500;

/**
 * The record with one more evaluation row of a generation, as the design run appends one: a new
 * id at the end, nothing before it touched. `finished` copies the values the generation already
 * has under a new id, marked synthetic; otherwise the row is an attempt that did not end.
 */
export function standInEvaluation(
  record: DesignRecord,
  resolved: ResolvedDesignInputs,
  generationId: string,
  outcome: 'finished' | 'cancelled',
  at: string,
): DesignRecord {
  const next = structuredClone(record);
  const g = next.generations.find((x) => x.id === generationId);
  if (!g) return record;
  const row = {
    id: `E-${g.id}-${g.evaluations.length + 1}`,
    requestId: `stand-in-${g.evaluations.length + 1}`,
    at,
  };
  const { current } = evaluationHistory(record, resolved, generationId);
  const made: DesignEvaluation =
    outcome === 'finished' && current
      ? { ...structuredClone(current), ...row, provenance: 'synthetic' }
      : designEvaluation(next, g, {
          ...row,
          provenance: 'synthetic',
          inputHash: designInputHash(next, resolved.base, generationId) ?? '',
          status: outcome === 'finished' ? 'host-failed' : 'cancelled',
          reasons: ['stand-in'],
        });
  if (made.run) delete made.run;
  g.evaluations.push(made);
  return next;
}

/**
 * The decisions of the hand-made example, until the design run (#306) answers them: a
 * re-evaluation is answered by the stand-in after a moment and can be cancelled, a rejection is
 * kept in this view only, and nothing is adopted (the example has no solved evaluation). The
 * record lives in memory: nothing is saved and no CAD is touched.
 */
export function useStandInDecisions(
  initial: DesignRecord,
  resolved: ResolvedDesignInputs,
): { record: DesignRecord; ports: DesignDecisionPorts } {
  const [record, setRecord] = useState(initial);
  const [running, setRunning] = useState<string>();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const ports = useMemo<DesignDecisionPorts>(
    () => ({
      cad: resolved.base.cad,
      standIn: true,
      running: running ? { generationId: running, note: '合成の代用' } : undefined,
      reevaluate(generationId) {
        setRunning(generationId);
        timer.current = setTimeout(() => {
          setRecord((r) =>
            standInEvaluation(r, resolved, generationId, 'finished', new Date().toISOString()),
          );
          setRunning(undefined);
        }, standInMs);
      },
      cancel() {
        if (!running) return;
        clearTimeout(timer.current);
        setRecord((r) =>
          standInEvaluation(r, resolved, running, 'cancelled', new Date().toISOString()),
        );
        setRunning(undefined);
      },
      async reject(opened) {
        try {
          setRecord((r) =>
            recordRejection(r, { ...opened, actor: null, at: new Date().toISOString() }),
          );
          return { ok: true };
        } catch {
          return { ok: false, reason: 'not-saved' };
        }
      },
    }),
    [resolved, running],
  );
  return { record, ports };
}
