import {
  EditorExportGuardContext,
  EditorInputsContext,
  EditorHistoryContext,
  isTextInput,
} from '@editor-platform/editor-ui';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { useState, useEffect } from 'react';
import { EditorSession, EditorInputs } from '@editor-platform/editor-core';
import { canonicalJson, contentHash } from '@editor-platform/artifact-core';
import { serialize } from '../../owner-operations.mjs';
import './host.css';

// The editing origin provides no export service, fixed fonts or raster
// permissions. Stop native capture before any renderer, fetch or download.
const exportNotice = 'この画面ではファイルに書き出せません。版の保存はできます。';
function refuseExport() {
  throw Error(exportNotice);
}
export function bind(Surface) {
  return function mount(container, { kind, content, onChange, save, onError }) {
    const session = new EditorSession(content);
    const inputs = new EditorInputs();
    let update,
      locked = false,
      composing = false,
      failed = false;
    const root = createRoot(container, {
      onUncaughtError() {
        failed = true;
        onError();
      },
    });
    const draft = {
      historyAllowed: () => true,
      get content() {
        return session.content;
      },
      get revision() {
        return session.revision;
      },
      execute(command) {
        if (locked || failed) throw Error('保存の完了をお待ちください。');
        const next = session.execute(command);
        onChange();
        update(next);
        return next;
      },
    };
    const props = {
      draft,
      inputs,
      readOnly: false,
      locale: 'ja',
      annotations: [],
      save,
      registerInput: (boundary) => inputs.register(boundary),
      execute(command) {
        try {
          draft.execute(command);
          return true;
        } catch {
          return false;
        }
      },
      history(direction) {
        if (!locked && !failed && !composing && draft.historyAllowed()) {
          inputs.flush();
          const undo = direction === 'undo';
          if (!(undo ? session.canUndo : session.canRedo)) return;
          const next = undo ? session.undo() : session.redo();
          update(next);
          onChange(canonicalJson(content) !== canonicalJson(next));
        }
      },
    };
    const history = { undo: () => props.history('undo'), redo: () => props.history('redo') };
    const narrow = globalThis.matchMedia('(max-width: 800px)');
    function Editor() {
      const [panels, setPanels] = useState(() => ({
        left: !narrow.matches,
        right: !narrow.matches,
        tab: 'properties',
        rightWidth: 300,
        focus: false,
      }));
      useEffect(() => {
        const fit = () => {
          if (narrow.matches) setPanels((current) => ({ ...current, left: false, right: false }));
        };
        narrow.addEventListener('change', fit);
        return () => narrow.removeEventListener('change', fit);
      }, []);
      const [value, set] = useState(session.content);
      update = set;
      const [selectedId, setSelection] = useState();
      const [notice, warn] = useState('');
      function step(direction) {
        try {
          warn('');
          history[direction]();
        } catch {
          warn('編集中の入力を確定してからやり直してください。');
        }
      }
      return (
        <EditorHistoryContext.Provider value={history}>
          <div className="draft-history">
            <button type="button" disabled={!session.canUndo} onClick={() => step('undo')}>
              下書きを元に戻す
            </button>
            <button type="button" disabled={!session.canRedo} onClick={() => step('redo')}>
              下書きをやり直す
            </button>
            <span role="status">{notice}</span>
            <small>{exportNotice}</small>
          </div>
          <div
            className="owner-surface"
            onKeyDown={(event) => {
              // At window the event target would be the shadow host, hiding
              // the input from selection-delete and history shortcuts.
              if (isTextInput(event.target)) event.stopPropagation();
            }}
            onCompositionStart={() => {
              composing = true;
            }}
            onCompositionEnd={() => {
              composing = false;
            }}
            onInput={() => onChange(true)}
          >
            <EditorExportGuardContext.Provider value={refuseExport}>
              <EditorInputsContext.Provider value={inputs}>
                <Surface
                  {...props}
                  layout={{ panels, onPanelsChange: setPanels }}
                  content={value}
                  select={(value) => setSelection(Array.isArray(value) ? value[0] : value)}
                  selectedId={selectedId}
                />
              </EditorInputsContext.Provider>
            </EditorExportGuardContext.Provider>
          </div>
        </EditorHistoryContext.Provider>
      );
    }
    flushSync(() => root.render(<Editor />));
    return {
      async prepare() {
        if (failed || composing || locked) throw Error('入力を確定してから保存してください。');
        inputs.flush();
        const next = session.content;
        const operations = serialize(kind, content, next);
        if (!operations.length) throw Error('保存する変更はありません。');
        locked = true;
        return { operations, resultHash: await contentHash(next) };
      },
      unlock() {
        locked = false;
      },
      unmount() {
        root.unmount();
      },
    };
  };
}
