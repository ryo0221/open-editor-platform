import { useEffect, useState } from 'react';
import { canonicalJson } from '@editor-platform/artifact-core';
import {
  displayDocumentCitations,
  documentCitationItems,
  type CitationDrawing,
  type DocumentCitationConnection,
} from './citation-capture';
import type { DocumentContent } from './model';

/**
 * What each held citation draws now. Resolved again when the held citations change (not on every
 * keystroke), when the connection changes, and on every Host change notice (access, retention);
 * held drawings are dropped first, so nothing older is drawn while resolving again.
 */
export function useDocumentCitationDrawings(
  content: DocumentContent,
  citations: DocumentCitationConnection | undefined,
): ReadonlyMap<string, CitationDrawing> {
  const [drawings, setDrawings] = useState<ReadonlyMap<string, CitationDrawing>>(new Map());
  const [revision, setRevision] = useState(0);
  useEffect(() => citations?.resolver.subscribe(() => setRevision((n) => n + 1)), [citations]);
  const items = documentCitationItems(content);
  const key = canonicalJson(items);
  useEffect(() => {
    setDrawings(new Map());
    if (!citations || !items.length) return;
    const controller = new AbortController();
    displayDocumentCitations(content, citations, controller.signal).then(
      (next) => !controller.signal.aborted && setDrawings(next),
      () => undefined,
    );
    return () => controller.abort();
    // The held citations (key) decide; content is read only for them.
  }, [key, citations, revision]);
  return drawings;
}
