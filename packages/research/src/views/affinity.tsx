import { findingFromTheme, newId, referencesTo } from '@editor-platform/research-core';
import type {
  Finding,
  Placement,
  ResearchContent,
  ResearchEdit,
  Theme,
} from '@editor-platform/research-core';
import { useState } from 'react';
import type { DragEvent, ReactNode } from 'react';
import { useResearch } from '../context';
import {
  Checks,
  Choice,
  EditButton,
  MoveButtons,
  Reason,
  Tag,
  TextField,
  moved,
  useEdit,
} from '../fields';
import { basisParts, counterText, findingStates, recheckText, stances } from '../labels';
import { EvidenceCard, EvidencePicker, useTrace } from '../trace';

const dragType = 'application/x-research-evidence';
/** What a dragged card is: a placement, or evidence that has none yet. */
interface Dragged {
  evidenceId: string;
  placementId?: string;
}
/** One edit that moves a card. The placement keeps its ID; an empty theme takes it out. */
function moveCard(content: ResearchContent, card: Dragged, themeId: string): ResearchEdit[] {
  const placement = content.placements.find((p) => p.id === card.placementId);
  if (!themeId)
    return placement ? [{ type: 'remove', collection: 'placements', id: placement.id }] : [];
  return [
    {
      type: 'put',
      collection: 'placements',
      item: placement
        ? { ...placement, themeId }
        : { id: newId(), evidenceId: card.evidenceId, themeId, stance: 'supports' },
    },
  ];
}

export function AffinityView() {
  const { content, isSelected, select } = useResearch();
  const { findings } = useTrace();
  const placed = new Set(content.placements.map((p) => p.evidenceId));
  const loose = content.evidence.filter((e) => !placed.has(e.id));
  return (
    <>
      <div className="research-board" role="group" aria-label="テーマ">
        {content.themes.map((theme, i) => (
          <ThemeColumn key={theme.id} theme={theme} index={i} />
        ))}
        <section className="research-theme is-new" aria-label="テーマを追加">
          <TextField
            label="テーマを追加"
            adds
            value=""
            placeholder="テーマの名前を入力してEnter"
            edits={(label) => [
              {
                type: 'put',
                collection: 'themes',
                item: { id: newId(), label, questionLineageIds: [] },
              },
            ]}
          />
        </section>
      </div>
      <DropArea themeId="" className="research-panel" label="未分類">
        <h3>
          未分類 <small>{loose.length}件</small>
        </h3>
        <div className="research-cards">
          {loose.map((e) => (
            <Card key={e.id} evidenceId={e.id} />
          ))}
        </div>
        {!loose.length && <p className="research-note">未分類の根拠はありません</p>}
      </DropArea>
      <section className="research-panel" aria-label="発見の一覧">
        <header className="research-row">
          <h3>
            発見 <small>{content.findings.length}件</small>
          </h3>
        </header>
        <ul className="research-list is-plain">
          {content.findings.map((f) => {
            const status = findings.status(f);
            return (
              <li key={f.id}>
                <button
                  type="button"
                  className="research-item"
                  aria-current={isSelected({ kind: 'findings', id: f.id }) || undefined}
                  onClick={() => select({ kind: 'findings', id: f.id })}
                >
                  <span>
                    <strong>{f.statement || '（文が未入力）'}</strong>
                    <small>
                      支持 {status.supportCount}件・{counterText(status)}
                      {f.qualification && `・限定条件: ${f.qualification}`}
                    </small>
                    {recheckText(status) && <small>{recheckText(status)}</small>}
                  </span>
                  <Tag tone={status.state}>{findingStates[status.state]}</Tag>
                </button>
              </li>
            );
          })}
        </ul>
        {!content.findings.length && (
          <p className="research-note">テーマの「発見を作る」から始めます</p>
        )}
      </section>
    </>
  );
}

function DropArea({
  themeId,
  label,
  className,
  children,
}: {
  themeId: string;
  label: string;
  className: string;
  children: ReactNode;
}) {
  const { readOnly } = useResearch();
  const { reason, apply } = useEdit();
  const [over, setOver] = useState(false);
  const accepts = (event: DragEvent) => !readOnly && event.dataTransfer.types.includes(dragType);
  return (
    <section
      aria-label={label}
      className={`${className}${over ? ' is-over' : ''}`}
      onDragOver={(event) => {
        if (!accepts(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        setOver(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(event) => {
        setOver(false);
        if (!accepts(event)) return;
        event.preventDefault();
        const card = JSON.parse(event.dataTransfer.getData(dragType)) as Dragged & {
          themeId?: string;
        };
        if ((card.themeId ?? '') === themeId) return;
        apply((c) => moveCard(c, card, themeId));
      }}
    >
      {children}
      <Reason>{reason}</Reason>
    </section>
  );
}

function ThemeColumn({ theme, index }: { theme: Theme; index: number }) {
  const { content, select, isSelected, readOnly } = useResearch();
  const { reason, apply } = useEdit();
  const placements = content.placements.filter((p) => p.themeId === theme.id);
  return (
    <DropArea themeId={theme.id} className="research-theme" label={`テーマ ${theme.label}`}>
      <header>
        <button
          type="button"
          className="research-title"
          aria-current={isSelected({ kind: 'themes', id: theme.id }) || undefined}
          onClick={() => select({ kind: 'themes', id: theme.id })}
        >
          {theme.label || '（名前なし）'}
        </button>
        <Tag>{`${placements.length}件`}</Tag>
        <MoveButtons
          name={`テーマ ${theme.label}`}
          index={index}
          count={content.themes.length}
          sideways
          edits={(to) => [
            {
              type: 'order',
              collection: 'themes',
              ids: moved(
                content.themes.map((t) => t.id),
                index,
                to,
              ),
            },
          ]}
        />
      </header>
      {placements.map((p) => (
        <Card key={p.id} evidenceId={p.evidenceId} placement={p} />
      ))}
      {!placements.length && <p className="research-note">ここに根拠カードを移します</p>}
      <span className="research-inline">
        <button
          type="button"
          disabled={readOnly}
          onClick={() => {
            const item = findingFromTheme(content, theme.id);
            apply([{ type: 'put', collection: 'findings', item }], () =>
              select({ kind: 'findings', id: item.id }),
            );
          }}
        >
          発見を作る
        </button>
        <Reason>{reason}</Reason>
      </span>
    </DropArea>
  );
}

function Card({ evidenceId, placement }: { evidenceId: string; placement?: Placement }) {
  const { content, readOnly } = useResearch();
  const themes = content.themes.map((t) => [t.id, t.label || '（名前なし）'] as const);
  const used = new Set(
    content.placements.filter((p) => p.evidenceId === evidenceId).map((p) => p.themeId),
  );
  const others = themes.filter(([id]) => !used.has(id));
  return (
    <div
      className="research-draggable"
      draggable={!readOnly}
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData(
          dragType,
          JSON.stringify({ evidenceId, placementId: placement?.id, themeId: placement?.themeId }),
        );
      }}
    >
      <EvidenceCard id={evidenceId} stance={placement?.stance}>
        <Choice
          label="移動先"
          value={placement?.themeId ?? ''}
          options={[['', '未分類'], ...themes]}
          edits={(themeId) => (c) =>
            moveCard(c, { evidenceId, placementId: placement?.id }, themeId)
          }
        />
        {placement && (
          <details>
            <summary>立場・別のテーマ</summary>
            <Choice
              label="立場"
              value={placement.stance}
              options={Object.entries(stances)}
              edits={(stance) => [
                {
                  type: 'put',
                  collection: 'placements',
                  item: { ...placement, stance: stance as Placement['stance'] },
                },
              ]}
            />
            {others.length > 0 && (
              <Choice
                label="別のテーマにも追加"
                value=""
                options={[['', '選ぶ'], ...others]}
                edits={(themeId) => (c) =>
                  moveCard(c, { evidenceId }, themeId).map((edit) =>
                    edit.type === 'put' && edit.collection === 'placements'
                      ? { ...edit, item: { ...edit.item, stance: placement.stance } }
                      : edit,
                  )
                }
              />
            )}
          </details>
        )}
      </EvidenceCard>
    </div>
  );
}

/** Every question lineage with its latest wording. */
export function lineageOptions(content: ResearchContent): [string, string][] {
  const names = new Map<string, string>();
  for (const set of content.questionSets)
    for (const q of set.questions) names.set(q.lineageId, q.text || '（文が未入力）');
  return [...names];
}

export function ThemeDetails({ id }: { id: string }) {
  const { content, select } = useResearch();
  const theme = content.themes.find((t) => t.id === id);
  if (!theme) return null;
  const others = content.themes.filter((t) => t.id !== id);
  return (
    <>
      <TextField
        label="テーマの名前"
        value={theme.label}
        edits={(label) => [{ type: 'put', collection: 'themes', item: { ...theme, label } }]}
      />
      <Checks
        label="関係する質問（マトリクスの「言及なし」「未質問」の判定に使う）"
        options={lineageOptions(content)}
        value={theme.questionLineageIds}
        empty="質問はまだありません"
        edits={(questionLineageIds) => [
          { type: 'put', collection: 'themes', item: { ...theme, questionLineageIds } },
        ]}
      />
      {others.length > 0 && <MergeTheme theme={theme} others={others} />}
      <EditButton
        edits={[{ type: 'remove', collection: 'themes', id }]}
        onDone={() => select(undefined)}
      >
        テーマを削除（配置も削除）
      </EditButton>
      <p className="research-note">
        このテーマを使う発見:{' '}
        {referencesTo(content, 'themes', id).filter((r) => r.collection === 'findings').length}件
      </p>
    </>
  );
}
function MergeTheme({ theme, others }: { theme: Theme; others: readonly Theme[] }) {
  const { select, readOnly } = useResearch();
  const [chosen, setChosen] = useState('');
  const into = others.find((t) => t.id === chosen) ?? others[0]!;
  return (
    <fieldset className="research-options" disabled={readOnly}>
      <legend>テーマの統合</legend>
      <label className="research-field">
        <span>統合先</span>
        <select value={into.id} onChange={(event) => setChosen(event.currentTarget.value)}>
          {others.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label}
            </option>
          ))}
        </select>
      </label>
      <EditButton
        edits={[{ type: 'mergeThemes', from: theme.id, into: into.id }]}
        onDone={() => select({ kind: 'themes', id: into.id })}
      >
        「{into.label}」に統合
      </EditButton>
    </fieldset>
  );
}

export function FindingDetails({ id }: { id: string }) {
  const { content, select } = useResearch();
  const { findings } = useTrace();
  const finding = content.findings.find((f) => f.id === id);
  if (!finding) return null;
  const status = findings.status(finding);
  const put = (next: Partial<Finding>): ResearchEdit[] => [
    { type: 'put', collection: 'findings', item: { ...finding, ...next } },
  ];
  return (
    <>
      <p className="research-tags">
        <Tag tone={status.state}>{findingStates[status.state]}</Tag>
        <Tag>{counterText(status)}</Tag>
      </p>
      {status.changed.length > 0 && (
        <p className="research-warning">
          確認の後に変わった点: {status.changed.map((key) => basisParts[key]).join('、')}
        </p>
      )}
      <TextField
        label="発見の文"
        multiline
        value={finding.statement}
        edits={(statement) => put({ statement })}
      />
      <TextField
        label="限定条件"
        multiline
        value={finding.qualification}
        placeholder="どの範囲で言えるか"
        edits={(qualification) => put({ qualification })}
      />
      <Choice
        label="主張"
        value={finding.claim}
        options={[
          ['hypothesis', '仮説'],
          ['supported', '根拠で支持されている'],
        ]}
        edits={(claim) => put({ claim: claim as Finding['claim'] })}
      />
      <EvidencePicker
        label="支持する根拠"
        stance="supports"
        value={finding.supportIds}
        unavailable={finding.counterIds}
        edits={(supportIds) => put({ supportIds })}
      />
      <EvidencePicker
        label="反証となる根拠"
        stance="counters"
        value={finding.counterIds}
        unavailable={finding.supportIds}
        edits={(counterIds) => put({ counterIds })}
      />
      <Checks
        label="定量の裏付け（名前付き集計）"
        options={content.namedViews.map((v) => [v.id, v.label || '（名前なし）'])}
        value={finding.viewIds}
        empty="集計ダッシュボードで条件に名前を付けると選べます"
        edits={(viewIds) => put({ viewIds })}
      />
      <Checks
        label="テーマ"
        options={content.themes.map((t) => [t.id, t.label])}
        value={finding.themeIds}
        edits={(themeIds) => put({ themeIds })}
      />
      <section className="research-options" aria-label="発見の確認">
        <p className="research-note">
          文・限定条件・支持と反証・集計結果を見て「確認した」を押すと、後で変わったときに知らせます。
          調査の中での確認で、承認の記録ではありません。
        </p>
        <EditButton className="research-primary" edits={[{ type: 'confirm', findingId: id }]}>
          確認した
        </EditButton>
      </section>
      <EditButton
        edits={[{ type: 'remove', collection: 'findings', id }]}
        onDone={() => select(undefined)}
      >
        発見を削除
      </EditButton>
    </>
  );
}
