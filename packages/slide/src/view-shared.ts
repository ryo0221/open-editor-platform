import type { ReferenceResolver } from '@editor-platform/artifact-references';
import type { SlideCitationConnection, SlideCitationDrawing } from './citation-capture';
import type { LiveReferenceConnection } from '@editor-platform/artifact-references/react';
import type { EditorCommand } from '@editor-platform/editor-core';
import type { Slide, SlideContent, SlideObject } from './model';
/** Current Slide editing state and the checked actions shared by the surface panels. */
export interface SlideEditing {
  content: SlideContent;
  slide: Slide | undefined;
  /** Selected object IDs that exist on the current slide. */
  ids: string[];
  readOnly: boolean;
  sharedEditing?: boolean;
  references?: ReferenceResolver;
  /** Saved versions for fixed citations, so every view can draw live figures. */
  liveReferences?: LiveReferenceConnection;
  /** The Host's citation resolver for cross-artifact citations. */
  citations?: SlideCitationConnection;
  /** What each citation object draws now (by object ID), shared by every view of the deck. */
  citationDrawings?: ReadonlyMap<string, SlideCitationDrawing>;
  apply(cmd: EditorCommand<SlideContent>): boolean;
  choose(next: string[], pageId?: string): void;
  setError(message: string): void;
}
/** A drawing with its reference projection, for thumbnails and presentation. */
export const projectedReference = (object: SlideObject, references?: ReferenceResolver) =>
  object.reference && references
    ? { ...object, src: references.get(object.reference).projection?.src }
    : object;
