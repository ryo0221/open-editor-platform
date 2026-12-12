import { defineKind } from '@editor-platform/artifact-kinds';
import type { KindOperations } from '@editor-platform/artifact-kinds/operations';
import { graphCommand, parseGraphIntents } from './commands';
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
export const structuredGraphOperations = (
  host: Pick<StructuredGraphKindHost, 'profileFor'>,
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
  };
};

/** The Structured Graph kind (docs/kind-registry-design.md). Options: `{ template }`. */
export const structuredGraphKind = (host: StructuredGraphKindHost) =>
  defineKind<GraphDocument>({
    kind: 'structured-graph',
    area: 'office',
    label: 'Structured Graph',
    icon: '⌘',
    description: 'Edit typed nodes, relations and attributes',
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
  });
