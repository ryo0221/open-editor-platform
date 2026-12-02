import { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  commitVersion,
  createArtifact,
  deserializeArtifact,
  serializeArtifact,
  updateDraft,
  type Artifact,
} from '@editor-platform/artifact-core';
import { EditorInputs, EditorSession } from '@editor-platform/editor-core';
import {
  assertKpiHistory,
  prepareKpiEdit,
  type KpiContent,
  type KpiEdit,
} from '@editor-platform/kpi-tree-core';
import { KpiTreeSurface } from '@editor-platform/kpi-tree';
import { createKpiSample, sampleTrialMetricId } from '@editor-platform/kpi-tree/sample';
import './style.css';

const storageKey = 'open-editor-platform.kpi-tree.sample.v1';

function openSample(): { artifact: Artifact<KpiContent>; notice: string } {
  try {
    const saved = localStorage.getItem(storageKey);
    if (saved) {
      const artifact = deserializeArtifact(saved);
      if (artifact.kind !== 'kpi-tree') throw new Error('KPIツリーの版を開けません。');
      assertKpiHistory(artifact.draft.content, artifact.versions);
      return { artifact: artifact as Artifact<KpiContent>, notice: '保存した版を開きました。' };
    }
  } catch {
    return {
      artifact: createArtifact('kpi-tree', '青葉オフィスサービスの事業計画', createKpiSample()),
      notice: '保存した版を開けなかったため、同梱サンプルを表示しています。',
    };
  }
  return {
    artifact: createArtifact('kpi-tree', '青葉オフィスサービスの事業計画', createKpiSample()),
    notice: '',
  };
}

function SampleHost() {
  const [initial] = useState(openSample);
  const artifact = useRef(initial.artifact);
  const [session] = useState(() => new EditorSession(artifact.current.draft.content));
  const [inputs] = useState(() => new EditorInputs());
  const [content, setContent] = useState(session.content);
  const [notice, setNotice] = useState(initial.notice);
  const [error, setError] = useState('');
  const [readOnly, setReadOnly] = useState(false);
  const [saving, setSaving] = useState(false);
  const pending = useRef(false);

  function act(operation: () => void) {
    try {
      operation();
      setError('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    }
  }

  function prepareEdit(edits: KpiEdit[]) {
    if (readOnly || pending.current) throw new Error('現在は編集できません。');
    const command = prepareKpiEdit(session.content, edits, artifact.current.versions);
    return () => {
      if (readOnly || pending.current) return false;
      setContent(session.execute(command));
      setNotice('');
      return true;
    };
  }

  function history(direction: 'undo' | 'redo') {
    if (readOnly || pending.current) return;
    act(() => {
      inputs.flush();
      setContent(
        session[direction]((candidate) => assertKpiHistory(candidate, artifact.current.versions)),
      );
      setNotice('');
    });
  }

  async function save() {
    if (readOnly || pending.current) return;
    try {
      inputs.flush({ keepEditor: true });
      assertKpiHistory(session.content, artifact.current.versions);
      pending.current = true;
      setSaving(true);
      const saved = await commitVersion(updateDraft(artifact.current, session.content), null, null);
      localStorage.setItem(storageKey, serializeArtifact(saved));
      artifact.current = saved;
      setNotice(`第${saved.versions.length}版をこのブラウザに保存しました。`);
      setError('');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  return (
    <main
      className="preview-shell"
      onKeyDown={(event) => {
        if (
          !(event.metaKey || event.ctrlKey) ||
          event.key.toLowerCase() !== 'z' ||
          (event.target instanceof HTMLElement &&
            event.target.closest('input,textarea,[contenteditable]'))
        )
          return;
        event.preventDefault();
        history(event.shiftKey ? 'redo' : 'undo');
      }}
    >
      <header className="preview-host">
        <div>
          <strong>{artifact.current.name}</strong>
          <small>同梱サンプル</small>
        </div>
        <div className="preview-actions">
          <button
            type="button"
            disabled={!session.canUndo || readOnly || saving}
            onClick={() => history('undo')}
          >
            元に戻す
          </button>
          <button
            type="button"
            disabled={!session.canRedo || readOnly || saving}
            onClick={() => history('redo')}
          >
            やり直す
          </button>
          <button
            type="button"
            disabled={saving}
            aria-pressed={readOnly}
            onClick={() =>
              act(() => {
                inputs.flush();
                setReadOnly(!readOnly);
              })
            }
          >
            閲覧専用
          </button>
          <button
            type="button"
            className="preview-save"
            disabled={readOnly || saving}
            onClick={() => void save()}
          >
            版を保存
          </button>
        </div>
      </header>
      {error && (
        <p role="alert" className="preview-error">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="preview-notice">
          {notice}
        </p>
      )}
      <KpiTreeSurface
        content={content}
        inputs={inputs}
        prepareEdit={prepareEdit}
        readOnly={readOnly || saving}
        trialMetricId={sampleTrialMetricId}
      />
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<SampleHost />);
