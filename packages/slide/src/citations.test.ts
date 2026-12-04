import { describe, expect, it } from 'vitest';
import { checkedCitationDestination } from '@editor-platform/artifact-references/citations';
import {
  createSlideCitationDestination,
  slideCitationAccepts,
  slideCitationOperations,
  slideCitationPlace,
} from './citations';
import { copiedObjects, duplicateSlide, isDeck, type SlideContent } from './model';

const deck = (): SlideContent => ({
  schemaVersion: 2,
  width: 960,
  height: 540,
  slides: [
    {
      id: 's1',
      title: 'One',
      background: '#fff',
      objects: [
        {
          id: 't1',
          type: 'text',
          bounds: { x: 10, y: 10, width: 200, height: 40 },
          text: 'Title',
          fill: '#000',
        },
      ],
    },
    { id: 's2', title: 'Two', background: '#fff', objects: [] },
  ],
});
const destination = () =>
  checkedCitationDestination(createSlideCitationDestination(), {
    accepts: slideCitationAccepts,
    operations: slideCitationOperations,
    validate: isDeck,
  });
const image = (objectId = 'c-img', slideId = 's1') =>
  slideCitationPlace(slideId, objectId, 'object');
const value = (objectId = 'c-val', slideId = 's1') =>
  slideCitationPlace(slideId, objectId, 'inline');

describe('Slide as a citation destination (O2d)', () => {
  it('inserts an image object for a display citation and a text object for a value, holding only the ref', () => {
    const d = destination();
    let content = d.insert(deck(), image(), { citationId: 'c1', handle: 'h1' }).apply(deck());
    content = d.insert(content, value(), { citationId: 'c2', handle: 'h2' }).apply(content);
    expect(content.schemaVersion).toBe(4);
    const objects = content.slides[0].objects;
    expect(objects.map((o) => [o.id, o.type])).toEqual([
      ['t1', 'text'],
      ['c-img', 'image'],
      ['c-val', 'text'],
    ]);
    expect(objects[1].citation).toEqual({ schemaVersion: 1, citationId: 'c1', handle: 'h1' });
    expect(objects[1].src).toBeUndefined();
    expect(d.list(content).map((h) => [h.citationId, h.place.placement])).toEqual([
      ['c1', 'object'],
      ['c2', 'inline'],
    ]);
    // The rest of the deck is untouched.
    expect(objects[0]).toEqual(deck().slides[0].objects[0]);
  });

  it('refuses a place that is taken, on a missing page, or of another address kind', () => {
    const d = destination();
    expect(d.checkPlace(deck(), image('t1'))).toEqual(['the object ID is already used']);
    expect(d.checkPlace(deck(), image('x', 's9'))).toEqual(['no such slide']);
    expect(
      d.checkPlace(deck(), {
        address: { kind: 'oep.document.block', version: 1, value: {} },
        placement: 'object',
      }),
    ).toEqual(['place not accepted by this Editor']);
  });

  it('updates a handle in place, and moves to another page only with a new handle', () => {
    const d = destination();
    let content = d.insert(deck(), image(), { citationId: 'c1', handle: 'h1' }).apply(deck());
    content = d.update(content, 'c1', 'h2').apply(content);
    expect(content.slides[0].objects[1].citation?.handle).toBe('h2');
    expect(() => d.move(content, 'c1', image('c-img', 's2'))).toThrow(/new handle/);
    // Same address, same handle: allowed (only its position on the page could change).
    expect(d.move(content, 'c1', image()).apply(content)).toEqual(content);
    // Inserting at a citation object's place uses its ID twice.
    expect(() =>
      d.insert(content, image(), { citationId: 'c9', handle: 'h9' }).apply(content),
    ).toThrow();
    content = d.move(content, 'c1', image('c-img', 's2'), 'h3').apply(content);
    expect(content.slides[0].objects.map((o) => o.id)).toEqual(['t1']);
    expect(content.slides[1].objects[0]).toMatchObject({ id: 'c-img', citation: { handle: 'h3' } });
    // An image citation never becomes inline text.
    expect(() => d.move(content, 'c1', value('c-img', 's2'), 'h4').apply(content)).toThrow();
  });

  it('removes a citation object, and duplicates one only with a new citation ID and handle', () => {
    const d = destination();
    let content = d.insert(deck(), value(), { citationId: 'c1', handle: 'h1' }).apply(deck());
    content = d
      .duplicate(content, 'c1', value('c-copy'), { citationId: 'c2', handle: 'h2' })
      .apply(content);
    expect(content.slides[0].objects.at(-1)).toMatchObject({
      id: 'c-copy',
      type: 'text',
      citation: { citationId: 'c2', handle: 'h2' },
    });
    expect(() =>
      d.duplicate(content, 'c1', value('c-copy2'), { citationId: 'c3', handle: 'h1' }),
    ).toThrow();
    content = d.remove(content, 'c1').apply(content);
    expect(d.list(content).map((h) => h.citationId)).toEqual(['c2']);
  });

  it('refuses copying objects or pages that hold a citation', () => {
    const d = destination();
    const content = d.insert(deck(), image(), { citationId: 'c1', handle: 'h1' }).apply(deck());
    expect(() => copiedObjects(content.slides[0], ['c-img'])).toThrow(/引用/);
    expect(() => duplicateSlide('s1').apply(content)).toThrow(/引用/);
    // Pages and objects without citations copy as before.
    expect(copiedObjects(content.slides[0], ['t1'])).toHaveLength(1);
  });

  it('accepts citations only in schema 4, once per citation ID and handle, on objects with nothing else drawn', () => {
    const d = destination();
    const content = d.insert(deck(), image(), { citationId: 'c1', handle: 'h1' }).apply(deck());
    expect(isDeck(content)).toBe(true);
    expect(isDeck({ ...content, schemaVersion: 3 })).toBe(false);
    const twice = structuredClone(content);
    twice.slides[1].objects.push({ ...twice.slides[0].objects[1], id: 'other' });
    expect(isDeck(twice)).toBe(false);
    const drawn = structuredClone(content);
    drawn.slides[0].objects[1].src = 'data:image/png;base64,AAAA';
    expect(isDeck(drawn)).toBe(false);
    const shape = structuredClone(content);
    shape.slides[0].objects[1].type = 'shape';
    expect(isDeck(shape)).toBe(false);
    // Older decks read as before.
    expect(isDeck(deck())).toBe(true);
    expect(isDeck({ ...deck(), schemaVersion: 5 })).toBe(false);
  });
});
