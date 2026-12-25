import {
  applyCadOperation,
  cadContentHash,
  type CadOperation,
  type CadDocument,
} from '@editor-platform/cad-core';

// In-memory handoff only. No operation is read from imported Study JSON.
type Recheck = import('@editor-platform/simulation-core').SimulationDocument;
export const rechecks = new Map<string, Recheck>();
export interface StudyProposal {
  recheck?: Recheck;
  cadId: string;
  versionId: string;
  baseHash: string;
  resultHash: string;
  analysisId: string;
  analysisVersion: string;
  analysisHash: string;
  label: string;
  operation: CadOperation;
  /**
   * An adoption from a design record (#309): the record's own look right before apply, on the
   * draft as it is then (words when it refuses), and what to note once it was applied.
   */
  design?: { check(draft: CadDocument): string | undefined; applied(): void };
}
type StepProposal = Omit<StudyProposal, 'resultHash' | 'operation' | 'recheck' | 'design'> & {
  step: Uint8Array;
};
export const proposals = new Map<string, StudyProposal | StepProposal>();
export function reviewOperation(p: StudyProposal, doc: CadDocument) {
  if (cadContentHash(doc) !== p.baseHash) throw Error('CADの下書きが基準版から変更されています。');
  const op = structuredClone(p.operation);
  if (cadContentHash(applyCadOperation(doc, op)) !== p.resultHash)
    throw Error('候補を再現できません。');
  return op;
}

import { validateSimulation } from '@editor-platform/simulation-core';
const storageKey = (id: string, hash: string) =>
  'cad-recheck-v1/' + encodeURIComponent(id) + '/' + hash;
// Only validated data is restored. Proposals and executable operations stay in memory.
export function rememberRecheck(doc: Recheck) {
  const { artifactId, contentHash } = doc.source;
  rechecks.set(contentHash, doc);
  try {
    localStorage.setItem(storageKey(artifactId, contentHash), JSON.stringify(doc));
    return true;
  } catch {
    return false;
  }
}
export function savedRecheck(id: string, hash: string) {
  const live = rechecks.get(hash);
  if (live?.source.artifactId === id && live.source.contentHash === hash) return live;
  try {
    const raw = localStorage.getItem(storageKey(id, hash));
    if (!raw) return;
    const doc = JSON.parse(raw) as Recheck;
    if (
      doc.source.artifactId === id &&
      doc.source.contentHash === hash &&
      !doc.runs &&
      !validateSimulation(doc).length
    )
      return doc;
  } catch {
    return;
  }
}
