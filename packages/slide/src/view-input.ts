import { useRef, type HTMLAttributes } from 'react';
import type { EditorInputs } from '@editor-platform/editor-core';

/** What the Slide shows when it refuses a click or shortcut during IME composition. */
export const slideComposingMessage = '入力変換を確定してから操作してください。';

/**
 * Holds clicks and keys outside text fields while an IME composition is open, so a toolbar,
 * navigator or shortcut cannot act on half-entered text. A refused click or shortcut calls
 * `onBlocked` so the Surface can say why nothing happened.
 */
export function useSlideInputGuard(
  inputs: EditorInputs | undefined,
  onBlocked?: (message: string) => void,
) {
  const composing = useRef(false);
  const composingAtPress = useRef(false);
  const isComposing = () => composing.current || !!inputs?.getSnapshot().composing;
  const events: HTMLAttributes<HTMLDivElement> = {
    onCompositionStartCapture: () => {
      composing.current = true;
    },
    onCompositionEndCapture: () => {
      composing.current = false;
    },
    onPointerDownCapture: () => {
      composingAtPress.current = isComposing();
    },
    onPointerCancelCapture: () => {
      composingAtPress.current = false;
    },
    onClickCapture: (event) => {
      const blocked = isComposing() || (event.detail !== 0 && composingAtPress.current);
      composingAtPress.current = false;
      if (
        blocked &&
        event.target instanceof Element &&
        !event.target.closest('input, textarea, select, [contenteditable="true"]')
      ) {
        event.preventDefault();
        event.stopPropagation();
        onBlocked?.(slideComposingMessage);
      }
    },
    onKeyDownCapture: (event) => {
      if (isComposing() || event.nativeEvent.isComposing || event.keyCode === 229) {
        if (
          event.key === 'Escape' &&
          event.target instanceof Element &&
          event.target.closest('dialog')
        ) {
          event.preventDefault();
        }
        event.stopPropagation();
        // A shortcut (Ctrl/⌘ + key such as Save) is refused with the reason; plain keys belong
        // to the composition itself.
        if ((event.ctrlKey || event.metaKey) && !['Control', 'Meta'].includes(event.key)) {
          event.preventDefault();
          onBlocked?.(slideComposingMessage);
        }
      }
    },
    onSubmitCapture: (event) => {
      if (isComposing()) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
  };
  return { events, isComposing };
}
