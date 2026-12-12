import { contentHash, newId } from '@editor-platform/artifact-core';
import {
  prepareOperations,
  recheckPrepared,
  structuralDiff,
  type OperationRequest,
  type PrepareKind,
  type PreparedRecord,
} from '@editor-platform/artifact-kinds/operations';
import { designCreativeProposalDiff } from '@editor-platform/design/creative-proposal-diff';
import { isDesign } from '@editor-platform/design/model';
import type {
  ExternalOperationRequest,
  ProposalDiffAdapter,
  ProposedCommands,
} from '@editor-platform/editor-core';
import { createGraphNode, isGraphDocument } from '@editor-platform/structured-graph/model';
import { graphProfileFor } from './graph-templates';
import { kindRegistry, type Content } from '../model';

/**
 * The External proposal demo for kinds that declare operations (docs/agent-operations-design.md
 * O2): the Host makes a fixed operation request, `prepareOperations` runs the package code once
 * and checks it, and the review, the record and the adoption all use that one checked result.
 * A kind with its own review domain keeps it; any other kind is reviewed with the shared
 * structural diff (no per-Editor diff code).
 */
export const PLAYGROUND_PLATFORM = 'oep-playground@0';

export function operationDiff(content: Content): ProposalDiffAdapter<Content> | undefined {
  if (isDesign(content)) return designCreativeProposalDiff as ProposalDiffAdapter<Content>;
  if (isGraphDocument(content)) return structuralDiff<Content>();
  return undefined;
}

const intents = (id: string, list: unknown[]): OperationRequest => ({
  id,
  version: '1.0.0',
  input: { intents: JSON.stringify(list) },
});
const freeId = (taken: (id: string) => boolean, prefix: string) => {
  let n = 1;
  while (taken(`${prefix}-${n}`)) n++;
  return `${prefix}-${n}`;
};

/** The fixed request this Host sends for the selected (or first) item, as an outside tool would. */
function demoRequest(content: Content, ids: readonly string[]) {
  if (isDesign(content)) {
    const target = content.elements.find((e) => ids.includes(e.id)) ?? content.elements[0];
    if (!target) throw new Error('Add a Design element first');
    return {
      summary: `Move ${target.name} 40 px right and rename it.`,
      operations: [
        intents('design.intents', [
          { type: 'transform', ids: [target.id], delta: { dx: 40, dy: 0, dw: 0, dh: 0 } },
          { type: 'update', id: target.id, patch: { name: `${target.name} (agent)` } },
        ]),
      ],
    };
  }
  if (isGraphDocument(content)) {
    const profile = graphProfileFor(content);
    const near = content.nodes.find((n) => ids.includes(n.id)) ?? content.nodes[0];
    if (!profile || !near) throw new Error('Add a graph node first');
    const id = freeId((x) => content.nodes.some((n) => n.id === x), 'agent-node');
    const at = content.presentation.nodes[near.id] ?? { x: 0, y: 0 };
    return {
      summary: `Add ${id} next to ${near.id}.`,
      operations: [
        intents('graph.intents', [
          {
            type: 'add-node',
            node: createGraphNode(profile, near.type, id),
            position: { ...at, x: at.x + 200 },
          },
        ]),
      ],
    };
  }
  return undefined;
}

export const operationDemoSupported = (content: Content | undefined) =>
  !!content && !!operationDiff(content);

/** Prepare the demo request; refusals come back as errors with the contract's message. */
export async function prepareDemoProposal(
  kindName: string,
  content: Content,
  request: ExternalOperationRequest,
): Promise<{ value: ProposedCommands<Content>; prepared: PreparedRecord } | undefined> {
  const demo = demoRequest(content, request.selection?.addresses.map((a) => a.elementId) ?? []);
  const diff = operationDiff(content);
  if (!demo || !diff) return undefined;
  const kind = kindRegistry.get(kindName) as unknown as PrepareKind<Content> | undefined;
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
    diff,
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
 * it is now (same source, kind contract and platform, same result), with the same diff adapter
 * it was prepared with. Returns the result adoption must give.
 */
export async function recheckDemoProposal(
  kindName: string,
  record: PreparedRecord,
  current: { content: Content; artifactId: string; versionId?: string },
): Promise<Content> {
  const kind = kindRegistry.get(kindName) as unknown as PrepareKind<Content> | undefined;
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
    operationDiff(current.content),
  );
  if (!checked.ok)
    throw new Error(`The proposal no longer holds (${checked.reason}): ${checked.message}`);
  return checked.result;
}
