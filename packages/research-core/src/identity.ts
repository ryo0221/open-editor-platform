import { canonicalJson } from '@editor-platform/artifact-core';
import { sha256 } from '@noble/hashes/sha256';
import type { Evidence, Interview, QuestionSet, Response, Transcript } from './model';

// Rule K2: observation data (published questionnaires, responses, interviews, transcripts and
// evidence) is identified by its own unchanging values. The hashed bytes are part of schema 1.

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
function base64url(bytes: Uint8Array): string {
  let text = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const left = bytes.length - i;
    const block = (bytes[i]! << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    text += alphabet[block >> 18]! + alphabet[(block >> 12) & 63]!;
    if (left > 1) text += alphabet[(block >> 6) & 63]!;
    if (left > 2) text += alphabet[block & 63]!;
  }
  return text;
}
const digest = (value: unknown) => sha256(new TextEncoder().encode(canonicalJson(value)));

/** SHA-256 of the canonical JSON as unpadded base64url (43 characters). */
export const contentHash = (value: unknown): string => base64url(digest(value));

export type CertifiedKind = 'qs' | 'rs' | 'iv' | 'tr' | 'ev';
const certify = (kind: CertifiedKind, values: object) =>
  `${kind}.${base64url(digest({ kind, ...values }).subarray(0, 16))}`;

type Without<T> = Omit<T, 'id'>;
/** The certified ID of each observation, computed from exactly its identity values. */
export const certifiedId = {
  questionSet: ({
    supersedesId,
    questions,
  }: Pick<QuestionSet, 'supersedesId' | 'questions'>): string =>
    certify('qs', { state: 'published', supersedesId, questions }),
  response: ({ key, participantId, questionSetId, answers }: Without<Response>): string =>
    certify('rs', { key, participantId, questionSetId, answers }),
  interview: ({ key, participantId, questionSetId }: Omit<Interview, 'id' | 'title'>): string =>
    certify('iv', { key, participantId, questionSetId }),
  transcript: ({ interviewId, supersedesId, segments }: Without<Transcript>): string =>
    certify('tr', { interviewId, supersedesId, segments }),
  evidence: ({ source, anchor }: Pick<Evidence, 'source' | 'anchor'>): string =>
    certify('ev', { source, anchor }),
};
/** Only certified IDs contain a dot. */
export const isCertifiedForm = (id: string) => id.includes('.');
/** A new ID for an element that is identified by its ID only. */
export const newId = (): string => crypto.randomUUID();
