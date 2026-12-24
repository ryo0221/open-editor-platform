import { addressOf } from '@editor-platform/research-core';
import { createContext, useContext, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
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

/**
 * What each view is showing. It lives in the Surface, never in the content. An item that is gone
 * gives way to the first one, without being reset.
 */
export interface ShownItems {
  questionSet?: string;
  interview?: string;
  transcript?: string;
  journey?: string;
  persona?: string;
}
/** Where to go next. `select: undefined` clears the selection; without the key it stays. */
export interface Destination {
  show?: ShownItems;
  select?: ResearchTarget | undefined;
}
/** What a field belongs to. The field goes when its owner goes or makes room for another item. */
export interface InputOwner {
  exists(content: ResearchContent): boolean;
  /** The item of the view that the owner is, when the view shows one of several. */
  shows?: ShownItems;
  /** The details of the selected element. */
  details?: boolean;
}
export interface PendingInput {
  readonly label: string;
  /** From the outermost to the innermost. */
  readonly owners: readonly InputOwner[];
  /** Fields with the same key are confirmed together, such as the two ends of a range. */
  readonly together?: string;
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
  /**
   * Run a prepared edit unchanged, then follow the elements whose IDs it replaced. It refuses an
   * edit that takes away a field with unfinished text, except for the inputs it confirms.
   */
  commit(prepared: PreparedResearchEdit, confirmed?: readonly PendingInput[]): Outcome;
  run(edits: Edits): Outcome;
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
  /**
   * Show other items, select another element, or both at once. False, with nothing changed, when
   * something that would be replaced still holds unfinished text.
   */
  go(to: Destination): boolean;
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

const Owners = createContext<readonly InputOwner[]>([]);
/** The fields inside belong to an element, or to a part of one that exists on a condition. */
export function Owned({
  by,
  shows,
  details,
  children,
}: {
  by: ResearchTarget | InputOwner['exists'];
  shows?: ShownItems;
  details?: boolean;
  children: ReactNode;
}) {
  const outer = useContext(Owners);
  const exists =
    typeof by === 'function' ? by : (content: ResearchContent) => !!addressOf(content, by);
  return <Owners value={[...outer, { exists, shows, details }]}>{children}</Owners>;
}

/** Tell the Surface about text that waits to be confirmed, for as long as its field is shown. */
export function usePendingInput(input: Omit<PendingInput, 'owners'>): PendingInput {
  const { register, changed } = useResearch();
  const owners = useRef<readonly InputOwner[]>([]);
  owners.current = useContext(Owners);
  const latest = useRef(input);
  latest.current = input;
  const [own] = useState<PendingInput>(() => ({
    get label() {
      return latest.current.label;
    },
    get owners() {
      return owners.current;
    },
    get together() {
      return latest.current.together;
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
