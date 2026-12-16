import { pageOperations, pageOperation } from './page-operations';
import { defineKind } from '@editor-platform/artifact-kinds';
import type { KindOperations } from '@editor-platform/artifact-kinds/operations';
import { designCreativeProposalDiff, parseCreativeDesignAddress } from './creative-proposal-diff';
import {
  createDesign,
  designIntentCommand,
  insertElement,
  isDesignWithPaths,
  parseDesignIntents,
  type DesignContent,
} from './model';

/**
 * `design.intents` (docs/agent-operations-design.md K3, O2): the existing Design intent batch as
 * one declared operation. The batch is JSON text (the declaration schema has one type per field).
 * Inserted elements and created components must name their IDs, so preparing the same request
 * again (recheck before adoption) gives the same result.
 */
const DESIGN_INTENTS = 'design.intents';
const intentsRequest = (list: unknown[]) => ({
  id: DESIGN_INTENTS,
  version: '1.0.0',
  input: { intents: JSON.stringify(list) },
});
function intentsOf(input: unknown): unknown {
  return JSON.parse((input as { intents: string }).intents) as unknown;
}
function unnamed(value: unknown): string | undefined {
  const list = Array.isArray(value) ? value : [];
  for (const [i, raw] of list.entries()) {
    const intent = raw as { type?: unknown; options?: { id?: unknown }; componentId?: unknown };
    if ((intent.type === 'insert' || intent.type === 'insert-instance') && !intent.options?.id)
      return `intent ${i} (${String(intent.type)}) needs options.id`;
    if (intent.type === 'create-component' && !intent.componentId)
      return `intent ${i} (create-component) needs componentId`;
  }
  return undefined;
}
export const designOperations: KindOperations<DesignContent> = {
  declarations: [
    {
      id: DESIGN_INTENTS,
      version: '1.0.0',
      title: 'Apply Design intents',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['intents'],
        properties: { intents: { type: 'string', maxLength: 16000 } },
      },
    },
    ...pageOperations,
  ],
  adapter: {
    checkInput: (id, input) => {
      if (id !== DESIGN_INTENTS) return [];
      let value: unknown;
      try {
        value = intentsOf(input);
      } catch {
        return ['intents is not JSON text'];
      }
      const missing = unnamed(value);
      if (missing) return [missing];
      try {
        parseDesignIntents(value);
      } catch (e) {
        return [(e as Error)?.message ?? String(e)];
      }
      return [];
    },
    command: (id, input) =>
      id === DESIGN_INTENTS ? designIntentCommand(intentsOf(input)) : pageOperation(id, input),
  },
  review: designCreativeProposalDiff,
  conformance: {
    content: () => insertElement('rectangle', { id: 'box' }).apply(createDesign()),
    operations: [
      intentsRequest([
        { type: 'insert', elementType: 'text', options: { id: 'title' } },
        { type: 'update', id: 'box', patch: { name: 'Box' } },
      ]),
      {
        id: 'design.page-add',
        version: '1.0.0',
        input: { id: 'p', x: 500, y: 0, width: 400, height: 600 },
      },
      {
        id: 'design.panel-add',
        version: '1.0.0',
        input: { id: 'panel', pageId: 'p', x: 520, y: 20, width: 360, height: 180 },
      },
      {
        id: 'design.dialogue-add',
        version: '1.0.0',
        input: {
          id: 'line',
          parentId: 'panel',
          x: 530,
          y: 30,
          width: 120,
          height: 50,
          text: '台詞',
        },
      },
      { id: 'design.dialogue-set', version: '1.0.0', input: { id: 'line', text: 'こんにちは' } },
    ],
    outside: { exempt: 'Design offers no content.patch; changes use native Design operations' },
    // Move the selected (or first) element 40 px right and rename it.
    example: (content, selected) => {
      const target = content.elements.find((e) => selected.includes(e.id)) ?? content.elements[0];
      if (!target) return undefined;
      return {
        summary: `Move ${target.name} 40 px right and rename it.`,
        operations: [
          intentsRequest([
            { type: 'transform', ids: [target.id], delta: { dx: 40, dy: 0, dw: 0, dh: 0 } },
            { type: 'update', id: target.id, patch: { name: `${target.name} (agent)` } },
          ]),
        ],
      };
    },
  },
};

/** The display unit of one Design review change: by the address its key names (see the review diff). */
function designUnitOf(elementId: string): string | undefined {
  try {
    const address = parseCreativeDesignAddress(elementId);
    if (address.instanceId) return 'override';
    return address.componentId ? 'component-layer' : 'layer';
  } catch {
    return undefined;
  }
}

/** The Design kind (docs/kind-registry-design.md). */
export const designKind = defineKind<DesignContent>({
  kind: 'design',
  display: {
    family: 'design',
    iconName: 'design',
    // The review diff reports a layer added or removed only as a raw path (shown as other changes).
    units: [
      { id: 'layer', label: { ja: 'レイヤー', en: 'layer' } },
      { id: 'component-layer', label: { ja: 'コンポーネントのレイヤー', en: 'component layer' } },
      { id: 'override', label: { ja: 'インスタンスの上書き', en: 'instance override' } },
    ],
    unitOf: (change) => designUnitOf(change.elementId),
  },
  area: 'office',
  label: 'Design',
  icon: '▱',
  description: 'Compose frames and components',
  creatable: true,
  create: (count) => ({ name: `Design ${count}`, content: createDesign() }),
  validate: isDesignWithPaths,
  operations: designOperations,
});
