import { contentHash, newId } from '@editor-platform/artifact-core';
import {
  prepareOperations,
  recheckPrepared,
  reviewDiffOf,
  type KindConformance,
  type PrepareKind,
  type PreparedRecord,
} from '@editor-platform/artifact-kinds/operations';
import type {
  ExternalOperationRequest,
  ProposalDiffAdapter,
  ProposedCommands,
} from '@editor-platform/editor-core';
import { kindRegistry, type Content } from '../model';

/**
 * The External proposal demo for kinds that declare operations (docs/agent-operations-design.md
 * O2–O3). Nothing here is per kind: the request is the kind's own example, `prepareOperations`
 * runs the package code once and checks it, the review uses the kind's review diff (its domain
 * diff, else the shared structural diff), and adoption rechecks the record and matches the result.
 */
export const PLAYGROUND_PLATFORM = 'oep-playground@0';

const kindOf = (name: string) =>
  kindRegistry.get(name) as unknown as PrepareKind<Content> | undefined;

/** Whether the kind declares operations with an example the demo can send. */
export const operationDemoSupported = (kindName: string | undefined) =>
  !!kindName && !!kindOf(kindName)?.operations?.conformance?.example;

/** The diff the Playground reviews a declared-operation proposal with. */
export function operationDiff(kindName: string): ProposalDiffAdapter<Content> | undefined {
  const kind = kindOf(kindName);
  return kind?.operations ? reviewDiffOf(kind) : undefined;
}

/** Prepare the kind's example request; refusals come back as errors with the contract's message. */
export async function prepareDemoProposal(
  kindName: string,
  content: Content,
  request: ExternalOperationRequest,
): Promise<{ value: ProposedCommands<Content>; prepared: PreparedRecord } | undefined> {
  const kind = kindOf(kindName);
  const conformance = kind?.operations?.conformance as KindConformance<Content> | undefined;
  const demo = conformance?.example?.(
    content,
    request.selection?.addresses.map((a) => a.elementId) ?? [],
    request.selection?.addresses ?? [],
  );
  if (!kind || !demo) return undefined;
  const id = newId('proposal');
  const result = await prepareOperations(
    kind,
    {
      content,
      base: {
        artifactId: request.artifact.artifactId,
        versionId: request.artifact.versionId,
        contentHash: await contentHash(content),
      },
    },
    { id, summary: demo.summary, operations: demo.operations, platform: PLAYGROUND_PLATFORM },
    reviewDiffOf(kind),
  );
  if (result.status === 'refused') throw new Error(`Refused (${result.reason}): ${result.message}`);
  return {
    prepared: result.record,
    value: {
      id,
      summary: demo.summary,
      source: 'Playground operation request',
      baseLocalRevision: request.liveRevision,
      reads: { target: request.artifact, references: [] },
      commands: [result.command],
    },
  };
}

/**
 * Right before adoption (agent-operations-design §2.5): the record still holds for the draft as
 * it is now (same source, kind contract and platform, same result), with the same review diff it
 * was prepared with. Returns the result adoption must give.
 */
export async function recheckDemoProposal(
  kindName: string,
  record: PreparedRecord,
  current: { content: Content; artifactId: string; versionId?: string },
): Promise<Content> {
  const kind = kindOf(kindName);
  const checked = await recheckPrepared(
    kind,
    record,
    {
      content: current.content,
      base: {
        artifactId: current.artifactId,
        versionId: current.versionId,
        contentHash: await contentHash(current.content),
      },
    },
    PLAYGROUND_PLATFORM,
    kind ? reviewDiffOf(kind) : undefined,
  );
  if (!checked.ok)
    throw new Error(`The proposal no longer holds (${checked.reason}): ${checked.message}`);
  return checked.result;
}
