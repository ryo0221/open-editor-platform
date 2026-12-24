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
import {
  editBatchRequest,
  prepareOperations,
  recheckPrepared,
  reviewDiffOf,
  type PrepareKind,
  type PrepareResult,
} from '@editor-platform/artifact-kinds/operations';
import { EditorInputs, EditorSession, type EditorCommand } from '@editor-platform/editor-core';
import { ResearchSurface } from '@editor-platform/research';
import { researchKind } from '@editor-platform/research/kind';
import { sampleResearch } from '@editor-platform/research/sample';
import {
  prepareResearchEdit,
  researchInvalidReason,
  staleEdit,
  type ResearchContent,
  type ResearchEdit,
} from '@editor-platform/research-core';
import './style.css';

// A Host of its own: it uses only the public packages, and keeps the study in this browser.
const storageKey = 'open-editor-platform.research.embed.v1';
const kind = researchKind as unknown as PrepareKind<ResearchContent>;
const platform = 'research-embed@1';
type Study = Artifact<ResearchContent>;
type Ready = Extract<PrepareResult<ResearchContent>, { status: 'ready' }>;

const message = (reason: unknown) => {
  const text = reason instanceof Error ? reason.message : String(reason);
  return text === staleEdit ? '内容が変わりました。もう一度操作してください' : text;
};

/** Read a native file or stored study, checking the draft and every kept version. */
async function readStudy(text: string): Promise<Study> {
  const artifact = deserializeArtifact(text);
  if (artifact.kind !== 'research') throw new Error('リサーチのファイルではありません');
  for (const content of [artifact.draft.content, ...artifact.versions.map((v) => v.content)]) {
    const reason = researchInvalidReason(content);
    if (reason) throw new Error(reason);
  }
  for (const version of artifact.versions)
    if ((await contentHash(version.content)) !== version.contentHash)
      throw new Error('保存した版の内容が一致しません');
  return artifact as Study;
}
const newStudy = () =>
  createArtifact('research', '申請業務の使いやすさ調査', sampleResearch()) as Study;

function download(fileName: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/octet-stream' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Host({ initial, problem }: { initial: Study; problem: string }) {
  const artifact = useRef(initial);
  const [session, setSession] = useState(() => new EditorSession(initial.draft.content));
  const [inputs, setInputs] = useState(() => new EditorInputs());
  const [content, setContent] = useState(initial.draft.content);
  const [error, setError] = useState(problem);
  const [notice, setNotice] = useState('');
  const [saved, setSaved] = useState(true);
  const [readOnly, setReadOnly] = useState(false);
  const [failing, setFailing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [proposal, setProposal] = useState<Ready>();
  const locked = readOnly || saving;

  function show(next: ResearchContent) {
    setContent(next);
    setSaved(false);
    setNotice('');
    setError('');
  }
  function attempt(work: () => void): boolean {
    try {
      work();
      return true;
    } catch (reason) {
      setError(message(reason));
      return false;
    }
  }
  const execute = (command: EditorCommand<ResearchContent>) =>
    !locked && attempt(() => show(session.execute(command)));
  function prepareEdit(edits: ResearchEdit[]) {
    if (locked) return { reason: '今は編集できません' };
    const { dataset } = document.documentElement;
    dataset.prepares = String(Number(dataset.prepares ?? 0) + 1);
    try {
      return prepareResearchEdit(session.content, edits);
    } catch (reason) {
      return { reason: message(reason) };
    }
  }
  function history(direction: 'undo' | 'redo') {
    if (locked) return;
    attempt(() => {
      inputs.flush();
      show(session[direction]());
    });
  }
  /** Show another study or version in a new session. */
  function open(next: Study, text: string) {
    if (!attempt(() => inputs.flush())) return;
    artifact.current = next;
    setSession(new EditorSession(next.draft.content));
    setInputs(new EditorInputs());
    show(next.draft.content);
    setProposal(undefined);
    setNotice(text);
  }
  async function save() {
    if (locked) return;
    if (!attempt(() => inputs.flush({ keepEditor: true }))) return;
    const draft = session.content;
    setSaving(true);
    try {
      const next = await commitVersion(updateDraft(artifact.current, draft), null, null);
      if (failing) throw new Error('保存に失敗しました（模擬）。編集は残っています。');
      localStorage.setItem(storageKey, serializeArtifact(next));
      artifact.current = next;
      setSaved(true);
      setError('');
      setNotice(`第${next.versions.length}版を保存しました`);
    } catch (reason) {
      setNotice('');
      setError(message(reason));
    } finally {
      setSaving(false);
    }
  }
  const base = async (value: ResearchContent) => ({
    artifactId: artifact.current.id,
    contentHash: await contentHash(value),
  });
  async function propose(text: string) {
    try {
      const current = session.content;
      const result = await prepareOperations(
        kind,
        { content: current, base: await base(current) },
        {
          id: 'proposal',
          summary: '外部からの提案',
          operations: [editBatchRequest('research.edits', JSON.parse(text) as unknown[])],
          platform,
        },
        reviewDiffOf(kind),
      );
      if (result.status === 'refused') throw new Error(result.message);
      setProposal(result);
      setError('');
    } catch (reason) {
      setError(message(reason));
    }
  }
  async function adopt(ready: Ready) {
    if (locked) return;
    const current = session.content;
    const checked = await recheckPrepared(
      kind,
      ready.record,
      { content: current, base: await base(current) },
      platform,
      reviewDiffOf(kind),
    );
    if (!checked.ok)
      return setError(
        checked.reason === 'stale-source'
          ? '提案の後に内容が変わりました。提案を作り直してください'
          : checked.message,
      );
    // The proposal may take away the field that holds unfinished text.
    if (attempt(() => inputs.assertNoPendingInput()) && execute(ready.command)) {
      setProposal(undefined);
      setNotice('提案を適用しました');
    }
  }

  return (
    <main
      className="host"
      onKeyDown={(event) => {
        if (
          !(event.metaKey || event.ctrlKey) ||
          event.key.toLowerCase() !== 'z' ||
          (event.target as HTMLElement).closest('input,textarea')
        )
          return;
        event.preventDefault();
        history(event.shiftKey ? 'redo' : 'undo');
      }}
    >
      <header className="host-bar">
        <strong>{artifact.current.name}</strong>
        <span role="status">{notice || (saved ? '保存済み' : '未保存の変更があります')}</span>
        <button type="button" disabled={!session.canUndo || locked} onClick={() => history('undo')}>
          元に戻す
        </button>
        <button type="button" disabled={!session.canRedo || locked} onClick={() => history('redo')}>
          やり直す
        </button>
        <button type="button" disabled={locked} onClick={() => void save()}>
          版を保存
        </button>
        <details>
          <summary>その他</summary>
          <div className="host-menu">
            <label>
              <input
                type="checkbox"
                checked={readOnly}
                onChange={() => {
                  if (attempt(() => inputs.flush())) setReadOnly(!readOnly);
                }}
              />
              閲覧専用
            </label>
            <label>
              <input type="checkbox" checked={failing} onChange={() => setFailing(!failing)} />
              保存の失敗を模擬
            </label>
            <button
              type="button"
              onClick={() =>
                download(
                  'research.json',
                  serializeArtifact(updateDraft(artifact.current, session.content)),
                )
              }
            >
              JSONを書き出す
            </button>
            <label>
              JSONを開く
              <input
                type="file"
                accept=".json"
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = '';
                  void file
                    ?.text()
                    .then(readStudy)
                    .then((next) => open(next, 'ファイルを開きました'))
                    .catch((reason) => setError(message(reason)));
                }}
              />
            </label>
            {artifact.current.versions.map((version, i) => (
              <button
                key={version.versionId}
                type="button"
                disabled={locked}
                onClick={() =>
                  open(
                    updateDraft(artifact.current, structuredClone(version.content)),
                    `第${i + 1}版の内容に戻しました`,
                  )
                }
              >
                第{i + 1}版に戻す
              </button>
            ))}
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void propose(String(new FormData(event.currentTarget).get('edits')));
              }}
            >
              <label>
                提案（research.edits のJSON）
                <textarea name="edits" rows={3} />
              </label>
              <button type="submit" disabled={locked}>
                提案を確認
              </button>
            </form>
          </div>
        </details>
      </header>
      {error && (
        <p role="alert" className="host-error">
          {error}
        </p>
      )}
      {proposal && (
        <section className="host-proposal" aria-label="提案の確認">
          <strong>提案の差分</strong>
          <ul>
            {proposal.review.review.status === 'ready' &&
              proposal.review.review.changes.map((change, i) => (
                <li key={i}>
                  {change.elementLabel} / {change.property}: {text(change.before)} →{' '}
                  {text(change.after)}
                </li>
              ))}
          </ul>
          <button type="button" disabled={locked} onClick={() => void adopt(proposal)}>
            提案を適用
          </button>
          <button type="button" onClick={() => setProposal(undefined)}>
            提案を却下
          </button>
        </section>
      )}
      <div className="host-editor">
        <ResearchSurface
          content={content}
          inputs={inputs}
          readOnly={locked}
          prepareEdit={prepareEdit}
          execute={execute}
          onDownload={download}
          onSelection={(addresses) => {
            document.documentElement.dataset.selection = JSON.stringify(addresses);
          }}
        />
      </div>
    </main>
  );
}
const text = (value: unknown) =>
  value === undefined ? '（なし）' : typeof value === 'string' ? value : JSON.stringify(value);

const root = createRoot(document.getElementById('root')!);
const stored = localStorage.getItem(storageKey);
void (stored === null ? Promise.resolve(newStudy()) : readStudy(stored)).then(
  (initial) => root.render(<Host initial={initial} problem="" />),
  (reason) => root.render(<Host initial={newStudy()} problem={message(reason)} />),
);
