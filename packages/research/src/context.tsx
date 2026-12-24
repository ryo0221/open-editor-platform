import { createContext, useContext, useLayoutEffect, useRef, useState } from 'react';
import type {
  evidenceReader,
  findingReader,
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
export interface PendingInput {
  readonly label: string;
  element(): HTMLElement | null;
  read(): { waiting: boolean; composing: boolean };
  /** Its edits on this content, or why it cannot be confirmed as it is. */
  edits(content: ResearchContent): ResearchEdit[] | { reason: string };
  confirmed(): void;
  refuse(reason: string): void;
}
export interface ResearchContext {
  content: ResearchContent;
  readOnly: boolean;
  /** From evidence and findings to their sources, on `content`. */
  trace: {
    evidence: ReturnType<typeof evidenceReader>;
    findings: ReturnType<typeof findingReader>;
  };
  /** Prepare without running, for a preview. */
  prepare(edits: Edits): Prepared;
  /** Run a prepared edit unchanged, then follow the elements whose IDs it replaced. */
  commit(prepared: PreparedResearchEdit): Outcome;
  /** `replaces` is a part of the screen that the edit takes away: text waiting there refuses it. */
  run(edits: Edits, replaces?: Element | null): Outcome;
  /** Text that is on the screen but not in the content yet. The Surface settles it in one place. */
  register(input: PendingInput): () => void;
  changed(): void;
  settle(input: PendingInput): void;
  /** The user left the field, as opposed to a refusal that moved the focus. */
  leave(input: PendingInput): void;
  selected: ResearchAddress | undefined;
  isSelected(target: ResearchTarget): boolean;
  /** False when the element shown in the details still holds unfinished text. */
  select(target: ResearchTarget | undefined): boolean;
  shown: ShownItems;
  /** False when an item that would be replaced still holds unfinished text. */
  show(items: ShownItems): boolean;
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

/** Tell the Surface about text that waits to be confirmed, for as long as its field is shown. */
export function usePendingInput(input: PendingInput): PendingInput {
  const { register, changed } = useResearch();
  const latest = useRef(input);
  latest.current = input;
  const [own] = useState<PendingInput>(() => ({
    get label() {
      return latest.current.label;
    },
    element: () => latest.current.element(),
    read: () => latest.current.read(),
    edits: (content) => latest.current.edits(content),
    confirmed: () => latest.current.confirmed(),
    refuse: (reason) => latest.current.refuse(reason),
  }));
  useLayoutEffect(() => register(own), [own]);
  const { waiting, composing } = input.read();
  useLayoutEffect(changed, [waiting, composing]);
  return own;
}
