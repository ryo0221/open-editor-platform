/**
 * Data-only checks of the citation add-ons (docs/cross-artifact-citation-design.md 6.1・6.2):
 * `references@0-draft` (version only), `references@1-draft` (`provides` tuples) and
 * `citations@0-draft` (`accepts` tuples and the destination operations). Nothing here runs
 * package code. Whether a representation is known is decided by the Host's registry when it
 * matches tuples, not here.
 */
import {
  acceptedCitationsProblems,
  providedCitationsProblems,
} from '@editor-platform/artifact-references/citations';
import {
  CITATIONS_ADDON,
  CITATION_OPERATIONS,
  REFERENCES_ADDON,
  REFERENCES_ADDON_V1,
} from '@editor-platform/extension-contract';

const plain = (v: unknown): v is Record<string, unknown> =>
  !!v &&
  typeof v === 'object' &&
  !Array.isArray(v) &&
  Object.getPrototypeOf(v) === Object.prototype;

export function referencesDeclarationProblems(input: unknown): string[] {
  if (!plain(input)) return ['expected an object'];
  if (input.version === REFERENCES_ADDON)
    return Object.keys(input).length === 1 ? [] : ['references@0-draft carries only its version'];
  if (input.version !== REFERENCES_ADDON_V1) return ['unsupported version'];
  const unknown = Object.keys(input).find((k) => k !== 'version' && k !== 'provides');
  if (unknown) return [`unknown property ${unknown}`];
  return providedCitationsProblems(input.provides);
}
export function citationsDeclarationProblems(input: unknown): string[] {
  if (!plain(input)) return ['expected an object'];
  if (input.version !== CITATIONS_ADDON) return ['unsupported version'];
  const unknown = Object.keys(input).find(
    (k) => k !== 'version' && k !== 'accepts' && k !== 'operations',
  );
  if (unknown) return [`unknown property ${unknown}`];
  const problems = acceptedCitationsProblems(input.accepts);
  const ops = input.operations;
  if (
    !Array.isArray(ops) ||
    !ops.includes('insert') ||
    new Set(ops).size !== ops.length ||
    !ops.every((op) => (CITATION_OPERATIONS as readonly unknown[]).includes(op))
  )
    problems.push('operations: known operations without duplicates, including insert');
  return problems;
}
