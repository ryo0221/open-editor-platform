import type {
  KindOperations,
  OperationRequest,
  OperationSchema,
} from '@editor-platform/artifact-kinds/operations';
import { command, withCommandReads, type EditorCommand } from '@editor-platform/editor-core';
import {
  deleteObjects,
  insertObject,
  makeSlide,
  patchObjects,
  transformObjects,
  updateSlide,
  validateSlideEdit,
  type SlideContent,
} from './model';

/**
 * Slide Deck operations (docs/agent-operations-design.md K3, O3b): the deck's own commands for
 * pages and objects, with the lock and hide rules the editor applies. New pages and objects name
 * their IDs (deterministic recheck). No Slide domain diff exists yet, so Hosts review with the
 * shared structural diff. Everything else is the shared contract.
 */
const str = (maxLength: number) => ({ type: 'string' as const, maxLength });
const ID = str(128);
const num = { type: 'number' as const, minimum: -100_000, maximum: 100_000 };
const size = { type: 'number' as const, minimum: 1, maximum: 100_000 };
const declare = (
  id: string,
  title: string,
  properties: Record<string, OperationSchema>,
  required = Object.keys(properties),
) => ({
  id,
  version: '1.0.0',
  title,
  inputSchema: {
    type: 'object' as const,
    additionalProperties: false as const,
    required,
    properties,
  },
});
type Input = {
  id?: string;
  slide?: string;
  object?: string;
  title?: string;
  type?: 'text' | 'shape';
  text?: string;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  dx?: number;
  dy?: number;
};
const reading = (cmd: EditorCommand<SlideContent>, ids: string[]) =>
  withCommandReads(cmd, { content: ids });
const taken = (d: SlideContent, id: string) =>
  d.slides.some((s) => s.id === id || s.objects.some((o) => o.id === id));
const pageOf = (d: SlideContent, id: string) => {
  const page = d.slides.find((s) => s.id === id);
  if (!page) throw new Error(`no slide ${id}`);
  return page;
};
/** The deck's own lock/hide rule (as patchObjects applies it) before a move. */
const editable = (slide: string, ids: string[], cmd: EditorCommand<SlideContent>) => ({
  ...cmd,
  apply: (d: SlideContent) => {
    patchObjects(slide, ids, {}).apply(d);
    return cmd.apply(d);
  },
});

function slideCommand(operation: string, v: Input): EditorCommand<SlideContent> {
  switch (operation) {
    case 'slide.add':
      return command('slide.insert', 'Add slide', (d: SlideContent) => {
        if (taken(d, v.id!)) throw new Error(`${v.id} exists`);
        const page = makeSlide(d.slides.length, (prefix) =>
          prefix === 'slide' ? v.id! : `${v.id}-title`,
        );
        if (taken(d, `${v.id}-title`)) throw new Error(`${v.id}-title exists`);
        return validateSlideEdit({
          ...d,
          slides: [...d.slides, { ...page, title: v.title!, objects: [] }],
        });
      });
    case 'slide.set-title':
      return reading(
        {
          ...updateSlide(v.slide!, { title: v.title! }),
          apply: (d: SlideContent) => {
            pageOf(d, v.slide!);
            return updateSlide(v.slide!, { title: v.title! }).apply(d);
          },
        },
        [v.slide!],
      );
    case 'object.add': {
      const add = insertObject(v.slide!, v.type!, {
        id: v.id!,
        text: v.text!,
        bounds: { x: v.x!, y: v.y!, width: v.width!, height: v.height! },
      });
      return reading(
        {
          ...add,
          apply: (d: SlideContent) => {
            pageOf(d, v.slide!);
            if (taken(d, v.id!)) throw new Error(`${v.id} exists`);
            return validateSlideEdit(add.apply(d));
          },
        },
        [v.slide!],
      );
    }
    case 'object.set-text':
      return reading(patchObjects(v.slide!, [v.object!], { text: v.text! }), [v.object!]);
    case 'object.move':
      return reading(
        editable(
          v.slide!,
          [v.object!],
          transformObjects(v.slide!, [v.object!], { dx: v.dx!, dy: v.dy!, dw: 0, dh: 0 }),
        ),
        [v.object!],
      );
    case 'object.delete':
      return reading(deleteObjects(v.slide!, [v.object!]), [v.object!]);
    default:
      throw new Error(`unknown operation ${operation}`);
  }
}

export const slideOperations: KindOperations<SlideContent> = {
  declarations: [
    declare('slide.add', 'Add an empty slide at the end', { id: ID, title: str(500) }),
    declare('slide.set-title', 'Rename a slide', { slide: ID, title: str(500) }),
    declare('object.add', 'Add a text box or shape to a slide', {
      slide: ID,
      id: ID,
      type: { ...str(8), enum: ['text', 'shape'] },
      text: str(20_000),
      x: num,
      y: num,
      width: size,
      height: size,
    }),
    declare('object.set-text', 'Set the text of an object', {
      slide: ID,
      object: ID,
      text: str(20_000),
    }),
    declare('object.move', 'Move an object (slide px)', {
      slide: ID,
      object: ID,
      dx: num,
      dy: num,
    }),
    declare('object.delete', 'Delete an object', { slide: ID, object: ID }),
  ],
  adapter: {
    checkInput: (operation, input, content) => {
      const v = input as Input;
      if ((operation === 'slide.add' || operation === 'object.add') && taken(content, v.id!))
        return [`${v.id} exists`];
      if (operation === 'object.move' && !v.dx && !v.dy) return ['nothing to move'];
      return [];
    },
    command: (operation, input) => {
      const v = input as Input;
      const made = slideCommand(operation, v);
      // Objects must be on the named slide; the deck's commands would otherwise do nothing.
      if (!v.object) return made;
      return {
        ...made,
        apply: (d: SlideContent) => {
          if (!pageOf(d, v.slide!).objects.some((o) => o.id === v.object))
            throw new Error(`no object ${v.object} on ${v.slide}`);
          return made.apply(d);
        },
      };
    },
  },
  conformance: {
    content: () => ({
      schemaVersion: 2,
      width: 960,
      height: 540,
      slides: [
        {
          id: 's1',
          title: 'Intro',
          background: '#ffffff',
          objects: [
            {
              id: 'headline',
              type: 'text',
              bounds: { x: 65, y: 65, width: 760, height: 90 },
              text: 'Plan',
              fill: '#304a39',
            },
          ],
        },
      ],
    }),
    operations: [
      op('slide.add', { id: 's2', title: 'Next' }),
      op('object.add', {
        slide: 's2',
        id: 'note',
        type: 'text',
        text: 'Next step',
        x: 80,
        y: 180,
        width: 500,
        height: 80,
      }),
      op('object.move', { slide: 's1', object: 'headline', dx: 40, dy: 0 }),
    ],
    outside: {
      exempt: 'Slide Deck offers no content.patch; every change goes through its operations',
    },
    example: (d, selected) => {
      const page =
        d.slides.find((s) => s.objects.some((o) => selected.includes(o.id))) ?? d.slides[0];
      const object = page?.objects.find((o) => selected.includes(o.id)) ?? page?.objects[0];
      if (!page || !object) return undefined;
      return {
        summary: 'Move the selected object 40 px right.',
        operations: [op('object.move', { slide: page.id, object: object.id, dx: 40, dy: 0 })],
      };
    },
  },
};
function op(id: string, input: Input): OperationRequest {
  return { id, version: '1.0.0', input };
}
