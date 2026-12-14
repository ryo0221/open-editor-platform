// Native page commands have their own scope. Legacy Design intents keep their
// original schema, and cannot edit paginated documents or path geometry.
import type { OperationSchema } from '@editor-platform/artifact-kinds/operations';
import { command, withCommandReads, type Bounds } from '@editor-platform/editor-core';
import { fitsPageBounds } from './page-fit';
import { designId } from './command-data';
import { appearance, guardDesignCommand, insertElement, type DesignContent } from './model';
import { designPageEditCommand, insertDesignPage, insertDesignPanel } from './pagination';

const id = { type: 'string', minLength: 1, maxLength: 128 } as const;
const text = { type: 'string', maxLength: 4096 } as const;
const position = { type: 'number', minimum: -100000, maximum: 100000 } as const;
const length = { type: 'number', minimum: 1, maximum: 100000 } as const;
const area = { x: position, y: position, width: length, height: length };
function declare(id: string, title: string, properties: Record<string, OperationSchema>) {
  return {
    id,
    version: '1.0.0',
    title,
    inputSchema: {
      type: 'object' as const,
      additionalProperties: false as const,
      required: Object.keys(properties),
      properties,
    },
  };
}
export const pageOperations = [
  declare('design.page-add', 'Append a manga page in canvas coordinates', { id, ...area }),
  declare('design.panel-add', 'Add a panel to an unlinked page in canvas coordinates', {
    id,
    pageId: id,
    ...area,
  }),
  declare('design.dialogue-add', 'Add dialogue to a page or panel in canvas coordinates', {
    id,
    parentId: id,
    ...area,
    text,
  }),
  declare('design.dialogue-set', 'Change plain dialogue on a page', { id, text }),
];

type Input = {
  id: string;
  pageId: string;
  parentId: string;
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
};
function checkPageTarget(d: DesignContent, id: string, insertion?: Bounds) {
  const map = new Map(d.elements.map((e) => [e.id, e]));
  let element = map.get(id);
  if (!element) throw Error('Missing page content');
  const box = insertion ?? element.bounds;
  while (element) {
    const effective = appearance(d, element);
    if (element.locked || element.hidden || effective.locked || effective.hidden)
      throw Error('Hidden or locked page content');
    // The review renders only the page crop. Also honour clipping frames on
    // the way from the dialogue target to the page, in the current batch state.
    if ((!element.parentId || effective.clipContent) && !fitsPageBounds(element.bounds, box))
      throw Error('Proposed content must fit within its page and clipping frames');
    if (!element.parentId) return;
    element = map.get(element.parentId);
  }
  throw Error('Missing page content');
}

export function pageOperation(operation: string, input: unknown) {
  const { id, pageId, parentId, text, x, y, width, height } = input as Input;
  designId(id);
  const bounds = { x, y, width, height };
  return guardDesignCommand(
    withCommandReads(
      command<DesignContent>(operation, 'Edit manga page', (d) => {
        const pages = d.pagination?.pages ?? [];
        if (operation === 'design.dialogue-set') {
          checkPageTarget(d, id);
          return designPageEditCommand([{ type: 'text', id, value: text }]).apply(d);
        }
        if (d.elements.some((e) => e.id === id)) throw Error('Duplicate element');
        if (operation === 'design.page-add') return insertDesignPage(bounds, id).apply(d);
        if (operation === 'design.panel-add') {
          checkPageTarget(d, pageId, bounds);
          const page = pages.find((p) => p.frameId === pageId);
          if (!page || page.division) throw Error('Select an unlinked page');
          return insertDesignPanel(pageId, bounds, id).apply(d);
        }
        if (
          operation !== 'design.dialogue-add' ||
          !pages.some((p) => p.frameId === parentId || p.panelIds.includes(parentId))
        )
          throw Error('Select a page or panel');
        checkPageTarget(d, parentId, bounds);
        const placed = insertElement('text', { id, parentId, bounds }).apply(d);
        return designPageEditCommand([{ type: 'text', id, value: text }]).apply(placed);
      }),
      { content: ['*'] },
    ),
  );
}
