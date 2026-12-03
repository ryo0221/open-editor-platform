import { createContext, useContext, useLayoutEffect, useRef } from 'react';
import {
  EditorInputError,
  type EditorInputBoundary,
  type EditorInputs,
} from '@editor-platform/editor-core';
export const EditorInputsContext = createContext<EditorInputs | undefined>(undefined);
/** The Host declares each export it can capture, independently of encoder availability. */
export const EditorOfficeCapabilitiesContext = createContext<{
  pptx: boolean;
  docx: boolean;
  reason?: string;
}>({ pptx: false, docx: false, reason: 'HostはOffice出力を提供していません。' });
export const EditorHistoryContext = createContext<{ undo(): void; redo(): void } | undefined>(
  undefined,
);
/** Keep validation/commit callbacks current while retaining one stable boundary token. */
export function useEditorInput(
  boundary: EditorInputBoundary,
  inputs?: EditorInputs,
): EditorInputs | undefined {
  const context = useContext(EditorInputsContext);
  const registry = inputs ?? context;
  const current = useRef(boundary);
  current.current = boundary;
  const { dirty, composing, canUndo, canRedo } = boundary.read();
  useLayoutEffect(
    () =>
      registry?.register({
        get label() {
          return current.current.label;
        },
        read: () => current.current.read(),
        prepare: () => current.current.prepare(),
        focus: () => current.current.focus(),
        history: (direction) => current.current.history?.(direction) ?? false,
      }),
    [registry],
  );
  useLayoutEffect(() => {
    registry?.changed();
  }, [registry, dirty, composing, canUndo, canRedo]);
  return registry;
}

/** A form with an explicit submit can block Host transitions while its draft is unfinished. */
export function useExplicitEditorInput(
  inputs: EditorInputs,
  {
    label,
    dirty,
    composing,
    focus,
  }: { label: string; dirty: boolean; composing: boolean; focus(): void },
) {
  const applying = useRef(false);
  useEditorInput(
    {
      label,
      read: () => ({ dirty: dirty && !applying.current, composing }),
      prepare: () => {
        throw new EditorInputError('変更を確定するか、Escで取り消してください。');
      },
      focus,
    },
    inputs,
  );
  return (apply: () => boolean) => {
    if (composing) return false;
    applying.current = true;
    try {
      return apply();
    } finally {
      applying.current = false;
    }
  };
}
