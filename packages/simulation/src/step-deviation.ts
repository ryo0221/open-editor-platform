import {
  displayRatio,
  outwardSpan,
  type StepDirection,
  type StepDeviation,
} from '@editor-platform/simulation-core';

/** C uses proof coordinates, never the nearest display node. */
export function deviationOverlay(r: StepDeviation, direction: StepDirection) {
  const v = r[direction];
  if (!v) return;
  return {
    source: v.source,
    hash: r.inputs[v.source],
    status: r.status,
    reason: r.reason,
    witness: v.lowerWitness.pointExactMm.map(displayRatio),
    face: v.lowerWitness.face,
    unresolved: v.unresolved.map((c) => ({
      face: c.face,
      box: c.boxExactMm.map(outwardSpan),
    })),
    matches: r.regions!.matches,
  };
}

/** D can consume geometric evidence only for these two revisions. No stress,
 * load transfer, or factor-of-safety verdict follows from a geometry pass. */
export function reanalysisDeviation(r: StepDeviation, referenceHash: string, changedHash: string) {
  if (referenceHash !== r.inputs.before || changedHash !== r.inputs.after)
    throw Error('STEP revision mismatch');
  return {
    status: r.status,
    reason: r.reason,
    regions: r.regions,
    sectionBound: r.sectionBound,
    trimCover: r.trimCover,
    forward: r.forward,
    reverse: r.reverse,
  };
}
