// The boundary contains data. Authorization, persistence and execution stay in the Host.
import type { OperationDeclaration } from '@editor-platform/extension-contract';
import type {
  OperationRequest,
  PreparedRecord,
  PrepareRefusal,
} from '@editor-platform/artifact-kinds/operations';
import type { DomainDiff } from '@editor-platform/editor-core';
export interface HostInputs {
  kernel?: { id: string; buildHash: string };
  timeZone?: string;
  /** Native React UI starter. No component implementations. */
  starter?: unknown;
  /** One native Graph template and its pinned profile. */
  graph?: { template: unknown; profile: unknown };
}
export interface Source {
  content: unknown;
  base: { artifactId: string; versionId: string; contentHash: string };
}
export interface Proposal {
  id: string;
  summary: string;
  operations: readonly OperationRequest[];
}
export type Prepared =
  | {
      status: 'ready';
      record: PreparedRecord;
      result: unknown;
      diff: DomainDiff & { domain: string; elementIds: string[] };
    }
  | { status: 'refused'; reason: PrepareRefusal; message: string; index?: number };
export interface Headless {
  readonly unavailable: readonly { readonly kind: string; readonly reason: string }[];
  kinds(): readonly string[];
  operationsOf(kind: string): readonly OperationDeclaration[];
  writableOf(kind: string): readonly string[];
  /** Creates native content using this Host's default template. The Host must save it. */
  create(kind: string, count: number): { name: string; content: unknown; extras?: unknown };
  validate(kind: string, content: unknown): boolean;
  prepare(kind: string, current: Source, proposal: Proposal): Promise<Prepared>;
  recheck(
    kind: string,
    record: PreparedRecord,
    current: Source,
  ): Promise<
    | { ok: true; result: unknown }
    | {
        ok: false;
        reason: 'tampered' | 'stale-source' | 'contract-changed' | 'result-changed';
        message: string;
      }
  >;
}
export interface HeadlessModule {
  createHeadless(inputs?: HostInputs): Promise<Headless>;
  contentHash(content: unknown): Promise<string>;
  matchesPrepared(record: PreparedRecord, content: unknown): Promise<boolean>;
}
