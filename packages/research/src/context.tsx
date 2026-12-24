import { createContext, useContext } from 'react';
import type { EditorInputs } from '@editor-platform/editor-core';
import type {
  PreparedResearchEdit,
  ResearchAddress,
  ResearchContent,
  ResearchEdit,
  ResearchTarget,
} from '@editor-platform/research-core';

export type ResearchView =
  | 'questionnaire'
  | 'interview'
  | 'affinity'
  | 'matrix'
  | 'dashboard'
  | 'journey'
  | 'persona'
  | 'priority';
/** An empty reason means that the Host refused and shows its own message. */
export type Outcome = { ok: true } | { ok: false; reason: string };
export type Edits = ResearchEdit[] | ((content: ResearchContent) => ResearchEdit[]);
export type Prepared = PreparedResearchEdit | { reason: string };

/** What each view is showing. It lives in the Surface, never in the content. */
export interface ShownItems {
  questionSet?: string;
  interview?: string;
  transcript?: string;
  journey?: string;
  persona?: string;
}
export interface ResearchContext {
  content: ResearchContent;
  readOnly: boolean;
  inputs: EditorInputs;
  /** Prepare without running, for a preview. */
  prepare(edits: Edits): Prepared;
  /** Run a prepared edit unchanged, then follow the elements whose IDs it replaced. */
  commit(prepared: PreparedResearchEdit): Outcome;
  run(edits: Edits): Outcome;
  selected: ResearchAddress | undefined;
  isSelected(target: ResearchTarget): boolean;
  select(target: ResearchTarget | undefined): void;
  shown: ShownItems;
  show(items: ShownItems): void;
  /** Open the view where the target can be read, and select it there. */
  open(target: ResearchTarget): void;
  download?(fileName: string, text: string): void;
}
export const SurfaceContext = createContext<ResearchContext | null>(null);
export function useResearch(): ResearchContext {
  const value = useContext(SurfaceContext);
  if (!value) throw new Error('Research views need a ResearchSurface');
  return value;
}
