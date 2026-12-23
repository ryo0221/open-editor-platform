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
}
export const proposals = new Map<string, StudyProposal>();
export function reviewOperation(p: StudyProposal, doc: CadDocument) {
  if (cadContentHash(doc) !== p.baseHash) throw Error('CADの下書きが基準版から変更されています。');
  const op = structuredClone(p.operation);
  if (cadContentHash(applyCadOperation(doc, op)) !== p.resultHash)
    throw Error('候補を再現できません。');
  return op;
}
