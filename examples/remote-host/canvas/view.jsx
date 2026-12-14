import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { surfaces } from './registry.jsx';
import './view.css';

// Each snapshot is mounted from scratch. No selection or private drafts cross versions.
export function mount(
  container,
  { kind, content, preview, display, reviewLabel, pending },
  onFailure,
) {
  const entry = surfaces.get(kind);
  const comparing = preview !== undefined;
  if (!entry?.definition.validate(content) || (comparing && !entry.definition.validate(preview)))
    throw Error('この版は表示できません。');
  const { View } = entry;
  let failed = false;
  const root = createRoot(container, {
    onUncaughtError() {
      failed = true;
      onFailure();
    },
  });
  function pane(side, label, value, other) {
    return (
      <section className={'oep-pane ' + side}>
        <h2>{label}</h2>
        <div className="oep-page">
          <View content={value} other={other} />
        </div>
      </section>
    );
  }
  flushSync(() =>
    root.render(
      <>
        {display && (
          <div className="oep-states">
            <strong>{display.label}</strong>
            {reviewLabel && <strong>{reviewLabel}</strong>}
            {display.pending.count > 0 && (
              <span>
                承認待ち {display.pending.count} 件{' '}
                {display.pending.latest ? (
                  <>
                    最新の提案は {display.pending.latest.proposedBy} から・期限{' '}
                    {new Date(display.pending.latest.expires).toLocaleString('ja-JP')}
                  </>
                ) : (
                  '本人の確認画面で確認してください。'
                )}
              </span>
            )}
          </div>
        )}
        <div className="oep-preview" data-kind={kind}>
          {pane('source', comparing ? '変更前' : '保存版', content, preview)}
          {comparing &&
            pane('proposal', pending ? '承認されるとこうなります' : '変更案', preview, content)}
        </div>
      </>,
    ),
  );
  if (failed) throw Error('表示できません。');
  return () => root.unmount();
}

export const editorPath = (kind) => surfaces.get(kind)?.editor;
