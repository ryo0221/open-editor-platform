/**
 * Slide as a citation destination (docs/cross-artifact-citation-design.md 6.2・6.6, stage O2d).
 *
 * A citation is a whole object owned by it: an image object for a `display` citation
 * (`oep/image-png@1`, placement `object`) or a text object for a `value` citation
 * (`oep/quantity@1`, placement `inline`). Its stable address is `{ slideId, objectId }`; moving or
 * resizing the object on its page keeps the address, moving it to another page changes it (and so
 * needs a new handle). Native content keeps only `{ schemaVersion: 1, citationId, handle }` on the
 * object; the deck is schema 4 once it holds one.
 *
 * Copying an object or a page that holds a citation is refused by the model; `duplicate` here is
 * the only way to copy one, with a new citation ID and handle issued by the Host.
 */
import { clone, newId } from '@editor-platform/artifact-core';
import {
  IMAGE_PNG_REPRESENTATION,
  QUANTITY_REPRESENTATION,
} from '@editor-platform/artifact-references/citations';
import { immutableCommand } from '@editor-platform/editor-core';
import type {
  AcceptedCitationDeclaration,
  CitationDestinationAdapter,
  CitationOperation,
  CitationPlace,
  CitationRef,
  HeldCitation,
} from '@editor-platform/extension-contract';
import { validateSlideEdit, type Slide, type SlideContent, type SlideObject } from './model';

export const SLIDE_CITATION_ADDRESS = Object.freeze({ kind: 'oep.slide.object', version: 1 });
/** What Slide declares under `citations@0-draft` `accepts`. */
export const slideCitationAccepts: readonly AcceptedCitationDeclaration[] = Object.freeze([
  Object.freeze({
    usage: 'display',
    representation: IMAGE_PNG_REPRESENTATION,
    destination: Object.freeze({ address: SLIDE_CITATION_ADDRESS, placement: 'object' }),
  }),
  Object.freeze({
    usage: 'value',
    representation: QUANTITY_REPRESENTATION,
    destination: Object.freeze({ address: SLIDE_CITATION_ADDRESS, placement: 'inline' }),
  }),
]);
export const slideCitationOperations: readonly CitationOperation[] = Object.freeze([
  'insert',
  'update',
  'move',
  'remove',
  'duplicate',
]);

export interface SlideCitationAddress {
  slideId: string;
  objectId: string;
}
/** The place of a new citation object on a page. */
export const slideCitationPlace = (
  slideId: string,
  objectId: string,
  placement: 'object' | 'inline',
): CitationPlace =>
  Object.freeze({
    address: Object.freeze({
      ...SLIDE_CITATION_ADDRESS,
      value: Object.freeze({ slideId, objectId }),
    }),
    placement,
  });

const typeFor = (placement: string) =>
  placement === 'object' ? 'image' : placement === 'inline' ? 'text' : undefined;
const placementFor = (o: SlideObject) => (o.type === 'image' ? 'object' : 'inline');
function addressOf(place: CitationPlace): SlideCitationAddress | undefined {
  const a = place.address;
  if (a.kind !== SLIDE_CITATION_ADDRESS.kind || a.version !== SLIDE_CITATION_ADDRESS.version)
    return undefined;
  const v = a.value as Record<string, unknown> | null;
  if (
    !v ||
    typeof v !== 'object' ||
    Object.keys(v).length !== 2 ||
    typeof v.slideId !== 'string' ||
    typeof v.objectId !== 'string' ||
    !v.slideId ||
    !v.objectId
  )
    return undefined;
  return { slideId: v.slideId, objectId: v.objectId };
}
function located(content: SlideContent, citationId: string) {
  for (const slide of content.slides)
    for (const object of slide.objects)
      if (object.citation?.citationId === citationId) return { slide, object };
  throw new Error('Unknown citation');
}
const takenIds = (content: SlideContent) =>
  new Set(
    content.slides.flatMap((s) => [
      s.id,
      ...s.objects.map((o) => o.id),
      ...(s.steps ?? []).flatMap((step) => [step.id, ...step.effects.map((e) => e.id)]),
    ]),
  );
/** Steps and holds name objects by ID: a citation object that is a motion target cannot leave its page. */
const isMotionTarget = (slide: Slide, objectId: string) =>
  (slide.steps ?? []).some((step) => step.effects.some((e) => e.targetId === objectId));

function newObject(
  content: SlideContent,
  address: SlideCitationAddress,
  type: 'image' | 'text',
  ref: CitationRef,
  like?: SlideObject,
): SlideObject {
  const width =
    type === 'image' ? Math.min(480, content.width / 2) : Math.min(320, content.width / 3);
  const height =
    type === 'image' ? Math.min(270, content.height / 2) : Math.min(64, content.height / 6);
  const base: SlideObject = like
    ? { ...clone(like), groupId: undefined }
    : {
        id: address.objectId,
        type,
        bounds: {
          x: Math.round((content.width - width) / 2),
          y: Math.round((content.height - height) / 2),
          width,
          height,
        },
        text: '',
        fill: type === 'text' ? '#253044' : '#ffffff',
        ...(type === 'image' ? { imageFit: 'fit' as const } : {}),
      };
  return {
    ...base,
    id: address.objectId,
    type,
    citation: { schemaVersion: 1, citationId: ref.citationId, handle: ref.handle },
  };
}
const withSchema4 = (content: SlideContent, slides: Slide[]): SlideContent =>
  validateSlideEdit({ ...content, schemaVersion: 4, slides });

export function createSlideCitationDestination(): CitationDestinationAdapter<SlideContent> {
  const adapter: CitationDestinationAdapter<SlideContent> = {
    list(content): readonly HeldCitation[] {
      return content.slides.flatMap((slide) =>
        slide.objects.flatMap((o) =>
          o.citation
            ? [
                {
                  schemaVersion: 1 as const,
                  citationId: o.citation.citationId,
                  handle: o.citation.handle,
                  place: slideCitationPlace(slide.id, o.id, placementFor(o)),
                },
              ]
            : [],
        ),
      );
    },
    withoutCitations(content) {
      // Citation objects belong to their citations; the schema version follows them.
      const { schemaVersion: _version, ...rest } = content;
      return {
        ...rest,
        slides: content.slides.map((s) => ({
          ...s,
          objects: s.objects.filter((o) => !o.citation),
        })),
      };
    },
    checkPlace(content, place) {
      const address = addressOf(place);
      if (!address) return ['the address is not a Slide object address'];
      if (!typeFor(place.placement)) return ['Slide holds citations as objects or inline text'];
      if (!content.slides.some((s) => s.id === address.slideId)) return ['no such slide'];
      // A citation object's own ID stays available to it (a move that keeps its object ID, on
      // this page or another); inserting there still fails, because the ID would be used twice.
      const own = content.slides.flatMap((s) => s.objects).find((o) => o.id === address.objectId);
      if (own?.citation && own.type === typeFor(place.placement)) return [];
      if (takenIds(content).has(address.objectId)) return ['the object ID is already used'];
      return [];
    },
    insert(content, place, ref) {
      const address = addressOf(place)!;
      const type = typeFor(place.placement)!;
      return immutableCommand('slide.citation.insert', 'Insert citation', (d: SlideContent) =>
        withSchema4(
          d,
          d.slides.map((s) =>
            s.id === address.slideId
              ? { ...s, objects: [...s.objects, newObject(d, address, type, ref)] }
              : s,
          ),
        ),
      );
    },
    update(_content, citationId, handle) {
      return immutableCommand('slide.citation.update', 'Update citation', (d: SlideContent) => {
        located(d, citationId);
        return withSchema4(
          d,
          d.slides.map((s) => ({
            ...s,
            objects: s.objects.map((o) =>
              o.citation?.citationId === citationId
                ? { ...o, citation: { ...o.citation, handle } }
                : o,
            ),
          })),
        );
      });
    },
    move(_content, citationId, place, handle) {
      const to = addressOf(place);
      if (!to) throw new Error('Invalid Slide address');
      return immutableCommand('slide.citation.move', 'Move citation', (d: SlideContent) => {
        const { slide, object } = located(d, citationId);
        if (typeFor(place.placement) !== object.type)
          throw new Error('A citation keeps its kind of object when it moves');
        const same = slide.id === to.slideId && object.id === to.objectId;
        if (!same && isMotionTarget(slide, object.id))
          throw new Error('Remove the animation effects of this object before moving it');
        const moved: SlideObject = {
          ...object,
          id: to.objectId,
          groupId: same ? object.groupId : undefined,
          citation: { ...object.citation!, handle: handle ?? object.citation!.handle },
        };
        return withSchema4(
          d,
          d.slides.map((s) => {
            const objects = s.objects.filter((o) => o !== object);
            if (s.id === to.slideId)
              return {
                ...s,
                objects: same
                  ? s.objects.map((o) => (o === object ? moved : o))
                  : [...objects, moved],
              };
            return s.id === slide.id ? { ...s, objects } : s;
          }),
        );
      });
    },
    remove(_content, citationId) {
      return immutableCommand('slide.citation.remove', 'Remove citation', (d: SlideContent) => {
        const { slide, object } = located(d, citationId);
        if (isMotionTarget(slide, object.id))
          throw new Error('Remove the animation effects of this object before removing it');
        return withSchema4(
          d,
          d.slides.map((s) =>
            s.id === slide.id
              ? {
                  ...s,
                  objects: s.objects.filter((o) => o !== object),
                }
              : s,
          ),
        );
      });
    },
    duplicate(_content, citationId, place, ref) {
      const to = addressOf(place);
      if (!to) throw new Error('Invalid Slide address');
      return immutableCommand(
        'slide.citation.duplicate',
        'Duplicate citation',
        (d: SlideContent) => {
          const { object } = located(d, citationId);
          if (typeFor(place.placement) !== object.type)
            throw new Error('A copy keeps the kind of object of its citation');
          const copy = newObject(d, to, object.type as 'image' | 'text', ref, {
            ...object,
            bounds: { ...object.bounds, x: object.bounds.x + 20, y: object.bounds.y + 20 },
          });
          return withSchema4(
            d,
            d.slides.map((s) =>
              s.id === to.slideId ? { ...s, objects: [...s.objects, copy] } : s,
            ),
          );
        },
      );
    },
  };
  return Object.freeze(adapter);
}

/** A fresh object ID for a new citation object. */
export const newSlideCitationObjectId = () => newId('object');
