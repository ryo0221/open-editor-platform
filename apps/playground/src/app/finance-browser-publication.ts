import type { Artifact } from '@editor-platform/artifact-core';
import { CalculationError } from '@editor-platform/calculation-core';
import {
  financePublicationPrefix,
  verifyFinancePublication,
  type FinancePublicationEntry,
} from './finance-publication';

const key = (id: string) => 'ep-finance-publication:v1:' + id;

/** Reference Host receipt ledger. Product Hosts keep receipts and the index transactionally. */
export const browserFinanceLedger = {
  get(id: string): FinancePublicationEntry | undefined {
    try {
      const raw = localStorage.getItem(key(id));
      return raw === null ? undefined : (JSON.parse(raw) as FinancePublicationEntry);
    } catch {
      return undefined;
    }
  },
  set(id: string, entry: FinancePublicationEntry) {
    localStorage.setItem(key(id), JSON.stringify(entry));
  },
};

export const isFinancePublication = (artifactId: string) =>
  artifactId.startsWith(financePublicationPrefix);

/**
 * Admit a fixed reference to published finance Data only for the receipt's exact version, after
 * re-deriving it from the retained Finance version and every adopted process version.
 */
export async function checkFinancePublication(
  read: (artifactId: string) => Artifact<unknown> | undefined,
  snapshot: { artifactId: string; versionId: string; contentHash: string },
) {
  const entry = browserFinanceLedger.get(snapshot.artifactId);
  if (!entry) throw new CalculationError('publication-receipt-missing');
  const { receipt } = await verifyFinancePublication(read, entry, read(snapshot.artifactId));
  if (
    receipt.target.versionId !== snapshot.versionId ||
    receipt.target.contentHash !== snapshot.contentHash
  )
    throw new CalculationError('publication-target-mismatch');
  return receipt;
}
