import { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  commitVersion,
  contentHash,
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
import { browserKpiStorage } from '../../../apps/playground/src/app/kpi-browser-storage';
import './style.css';

const storageKey = 'open-editor-platform.kpi-tree.sample.v1';

const sampleName = '青葉オフィスサービスの事業計画';

async function openSample(): Promise<{
  artifact: Artifact<KpiContent>;
  notice: string;
  source?: { saved: string | null };
  original?: string;
}> {
  let raw: string | null = null;
  try {
    const saved = await browserKpiStorage.getItem(storageKey);
    raw = saved ?? localStorage.getItem(storageKey);
    if (raw !== null) {
      const artifact = deserializeArtifact(raw);
      if (artifact.kind !== 'kpi-tree') throw new Error('KPIツリーの版を開けません。');
      assertKpiHistory(artifact.draft.content, artifact.versions);
      for (const version of artifact.versions)
        if ((await contentHash(version.content)) !== version.contentHash)
          throw new Error('KPIツリーの版の内容が一致しません。');
      return {
        artifact: artifact as Artifact<KpiContent>,
        notice: '保存した版を開きました。',
        source: { saved },
      };
    }
    return {
      artifact: createArtifact('kpi-tree', sampleName, createKpiSample()),
      notice: '',
      source: { saved },
    };
  } catch {
    return {
      artifact: createArtifact('kpi-tree', sampleName, createKpiSample()),
      notice: '',
      ...(raw === null ? {} : { original: raw }),
    };
  }
}

class SaveConflict extends Error {}

function downloadFile(text: string, filename: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/octet-stream' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function SampleHost({ initial }: { initial: Awaited<ReturnType<typeof openSample>> }) {
  const artifact = useRef(initial.artifact);
  const source = useRef(initial.source);
  const [session] = useState(() => new EditorSession(artifact.current.draft.content));
  const [inputs] = useState(() => new EditorInputs());
  const [content, setContent] = useState(session.content);
  const [notice, setNotice] = useState(initial.notice);
  const [error, setError] = useState('');
  const [readOnly, setReadOnly] = useState(false);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const pending = useRef(false);
  const lockAvailable = typeof navigator.locks?.request === 'function';
  const block = !initial.source
    ? '保存済みの版を開けなかったため、ブラウザへの版保存を停止しています。同梱サンプルは別ファイルに保存できます。'
    : !lockAvailable
      ? 'このブラウザでは排他保存を利用できません。編集内容は別ファイルに保存できます。'
      : conflict
        ? '別のタブなどで保存済みの版が更新されました。このタブの編集は別ファイルに保存できます。最新版を開くにはページを再読み込みしてください。'
        : '';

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
    const loaded = source.current;
    if (readOnly || pending.current || !loaded || !lockAvailable || conflict) return;
    try {
      inputs.flush({ keepEditor: true });
      assertKpiHistory(session.content, artifact.current.versions);
      pending.current = true;
      setSaving(true);
      const saved = await commitVersion(updateDraft(artifact.current, session.content), null, null);
      const next = serializeArtifact(saved);
      await navigator.locks.request(storageKey, async () => {
        if (!(await browserKpiStorage.compareAndSet(storageKey, loaded.saved, next)))
          throw new SaveConflict();
        source.current = { saved: next };
        artifact.current = saved;
      });
      setNotice(`第${saved.versions.length}版をこのブラウザに保存しました。`);
      setError('');
      setSaveFailed(false);
    } catch (reason) {
      setNotice('');
      if (reason instanceof SaveConflict) {
        setConflict(true);
        setError('');
      } else {
        setSaveFailed(true);
        setError(reason instanceof Error ? reason.message : String(reason));
      }
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }

  function saveCopy() {
    act(() => {
      inputs.flush({ keepEditor: true });
      const copy = createArtifact('kpi-tree', artifact.current.name, session.content);
      downloadFile(serializeArtifact(copy), 'kpi-tree-copy.json');
      setNotice('現在の編集内容を別ファイルに保存しました。');
    });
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
            disabled={readOnly || saving || !!block}
            onClick={() => void save()}
          >
            版を保存
          </button>
        </div>
      </header>
      {(block || saveFailed) && (
        <section className="preview-recovery" aria-label="保存の復旧">
          {block && (
            <p role="alert" className="preview-error">
              {block}
            </p>
          )}
          <div className="preview-actions">
            {initial.original !== undefined && (
              <button
                type="button"
                onClick={() => downloadFile(initial.original!, 'kpi-tree-original.txt')}
              >
                原本をダウンロード
              </button>
            )}
            <button type="button" disabled={saving} onClick={saveCopy}>
              別ファイルに保存
            </button>
          </div>
        </section>
      )}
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

const root = createRoot(document.getElementById('root')!);
root.render(<p role="status">保存した版を確認しています。</p>);
void openSample().then((initial) => root.render(<SampleHost initial={initial} />));
