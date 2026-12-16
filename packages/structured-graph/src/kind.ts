import { defineKind } from '@editor-platform/artifact-kinds';
import type { KindOperations } from '@editor-platform/artifact-kinds/operations';
import { createGraphNode, graphCommand, parseGraphIntents } from './commands';
import {
  assertGraph,
  upgradeGraphDocument,
  type GraphDocument,
  type GraphProfile,
} from './headless';

/**
 * The Graph vocabulary belongs to the Host (its Profiles and templates), so the Host passes them:
 * `create` makes a template's graph and `profileFor` finds the Profile a stored graph names.
 */
export interface StructuredGraphKindHost {
  create(template?: string): GraphDocument;
  profileFor(graph: GraphDocument): GraphProfile | undefined;
  /**
   * The template whose graph has Sections, when the default one has none: the display unit check
   * (docs/deliverable-display-design.md) counts Sections on it.
   */
  sectionTemplate?: string;
}

/**
 * `graph.intents` (docs/agent-operations-design.md K3, O2): the existing Graph intent batch as one
 * declared operation, checked against the Profile the stored graph names. The batch is JSON text
 * (the declaration schema has one type per field). Graph intents always name their IDs, so
 * preparing the same request again gives the same result. No domain diff exists for graphs; the
 * shared structural diff shows the change (§2.4).
 */
const GRAPH_INTENTS = 'graph.intents';
function intentsOf(input: unknown): unknown {
  return JSON.parse((input as { intents: string }).intents) as unknown;
}
const intentsRequest = (list: unknown[]) => ({
  id: GRAPH_INTENTS,
  version: '1.0.0',
  input: { intents: JSON.stringify(list) },
});
export const structuredGraphOperations = (
  host: StructuredGraphKindHost,
): KindOperations<GraphDocument> => {
  const profileOf = (content: GraphDocument) => {
    const profile = host.profileFor(content);
    if (!profile) throw new Error('The graph names no Profile this Host knows');
    return profile;
  };
  return {
    declarations: [
      {
        id: GRAPH_INTENTS,
        version: '1.0.0',
        title: 'Apply Graph intents',
        inputSchema: {
          type: 'object',
          additionalProperties: false,
          required: ['intents'],
          properties: { intents: { type: 'string', maxLength: 20000 } },
        },
      },
    ],
    adapter: {
      checkInput: (_id, input, content) => {
        let value: unknown;
        try {
          value = intentsOf(input);
        } catch {
          return ['intents is not JSON text'];
        }
        try {
          profileOf(content);
          parseGraphIntents(value);
        } catch (e) {
          return [(e as Error)?.message ?? String(e)];
        }
        return [];
      },
      command: (_id, input, content) => graphCommand(profileOf(content), intentsOf(input)),
    },
    // No domain diff: Hosts review with the shared structural diff (reviewDiffOf).
    conformance: {
      content: () => host.create(),
      ...(host.sectionTemplate !== undefined
        ? { unitContent: () => host.create(host.sectionTemplate) }
        : {}),
      operationsFor: (content) => example(content, [])?.operations ?? [],
      outside: {
        exempt: 'Structured Graph offers no content.patch; every change goes through Graph intents',
      },
      example,
    },
  };
  /** Add a node of the selected (or first) node's type 200 px to its right, with a free ID. */
  function example(content: GraphDocument, selected: readonly string[]) {
    const profile = host.profileFor(content);
    const near = content.nodes.find((n) => selected.includes(n.id)) ?? content.nodes[0];
    const type = near?.type ?? Object.keys(profile?.nodes ?? {})[0];
    if (!profile || !type) return undefined;
    let n = 1;
    while (content.nodes.some((x) => x.id === `agent-node-${n}`)) n++;
    const id = `agent-node-${n}`;
    const at = (near && content.presentation.nodes[near.id]) ?? { x: 0, y: 0 };
    return {
      summary: near ? `Add ${id} next to ${near.id}.` : `Add ${id}.`,
      operations: [
        intentsRequest([
          {
            type: 'add-node',
            node: createGraphNode(profile, type, id),
            position: { ...at, x: at.x + 200 },
          },
        ]),
      ],
    };
  }
};

/** The Structured Graph kind (docs/kind-registry-design.md). Options: `{ template }`. */
export const structuredGraphKind = (host: StructuredGraphKindHost) =>
  defineKind<GraphDocument>({
    kind: 'structured-graph',
    area: 'office',
    label: 'Structured Graph',
    icon: '⌘',
    description: 'Edit typed nodes, relations and attributes',
    display: {
      family: 'diagram',
      units: [
        { id: 'node', label: { ja: 'ノード', en: 'node' }, at: '/nodes' },
        { id: 'edge', label: { ja: '線', en: 'edge' }, at: '/edges' },
        {
          id: 'section',
          label: { ja: '区画', en: 'section' },
          at: '/sections',
          // A new Section has its frame beside it (its layout, counted with it).
          sampleMember: (section, id, content) => {
            const g = content as GraphDocument;
            const frames = g.presentation?.sections as Record<string, unknown> | undefined;
            const last = frames && Object.values(frames).at(-1);
            if (frames && last) frames[id] = structuredClone(last);
            return section;
          },
        },
        // The layout of a node or a section belongs to that node or section.
        {
          id: 'node-layout',
          label: { ja: 'ノードの配置', en: 'node layout' },
          at: '/presentation/nodes',
          sameMembersAs: 'node',
        },
        {
          id: 'section-layout',
          label: { ja: '区画の配置', en: 'section layout' },
          at: '/presentation/sections',
          sameMembersAs: 'section',
        },
      ],
    },
    creatable: true,
    create: (count, options) => ({
      name: `Structured Graph ${count}`,
      content: host.create((options as { template?: string } | undefined)?.template),
    }),
    validate(content): content is GraphDocument {
      try {
        // A stored draft or version of an older schema is valid if it reads as the current one.
        const graph = upgradeGraphDocument(content);
        if (!graph) return false;
        const profile = host.profileFor(graph);
        if (!profile) return false;
        assertGraph(graph, profile);
        return true;
      } catch {
        return false;
      }
    },
    operations: structuredGraphOperations(host),
    hostInputs: [
      {
        name: 'host',
        type: 'StructuredGraphKindHost',
        required: true,
        description:
          "The Host's graph templates (`create`) and Profile resolver (`profileFor`): which stored graphs are valid and how operations are checked",
        affects: ['create', 'validate', 'operations', 'samples'],
      },
    ],
  });
