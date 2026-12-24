import { observation, researchMatrix } from '@editor-platform/research-core';
import type { AttributeFilter, MatrixCell } from '@editor-platform/research-core';
import { useMemo, useState } from 'react';
import { useResearch } from '../context';
import { FilterEditor, Tag, filterText } from '../fields';
import { observationStates } from '../labels';
import { EvidenceCard, personName } from '../trace';

const shortStates: Partial<Record<MatrixCell['state'], string>> = {
  'not-observed': '未観測',
  'undetermined-choice-only': '判定不能',
  'undetermined-no-question': '判定不能',
};
const pageSize = 200;

export function MatrixView({
  filters,
  onFilters,
  cell,
  onCell,
}: {
  filters: AttributeFilter[];
  onFilters(value: AttributeFilter[]): void;
  cell: { participantId: string; themeId: string } | undefined;
  onCell(value: { participantId: string; themeId: string }): void;
}) {
  const { content, select, isSelected } = useResearch();
  const matrix = useMemo(() => researchMatrix(content, filters), [content, filters]);
  const [pages, setPages] = useState(1);
  const rows = matrix.rows.slice(0, pages * pageSize);
  return (
    <>
      <details className="research-panel">
        <summary>対象: {filterText(filters, content.study.attributes)}</summary>
        <FilterEditor label="参加者の条件" value={filters} onChange={onFilters} />
      </details>
      <section className="research-panel" aria-label="参加者とテーマのマトリクス">
        <h3>
          参加者 × テーマ <small>{matrix.rows.length}名</small>
        </h3>
        {!content.themes.length && (
          <p className="research-note">アフィニティマップでテーマを作ると列ができます</p>
        )}
        <div className="research-scroll" tabIndex={0} role="group" aria-label="マトリクスの表">
          <table className="research-matrix">
            <thead>
              <tr>
                <th scope="col">参加者</th>
                {matrix.columns.map(({ theme, single }) => (
                  <th key={theme.id} scope="col">
                    <button
                      type="button"
                      className="research-link"
                      aria-current={isSelected({ kind: 'themes', id: theme.id }) || undefined}
                      onClick={() => select({ kind: 'themes', id: theme.id })}
                    >
                      {theme.label || '（名前なし）'}
                    </button>
                    {single && <Tag tone="warn">1名のみ</Tag>}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ participant, cells }) => (
                <tr key={participant.id}>
                  <th scope="row">{participant.pseudonym || participant.id}</th>
                  {cells.map((value, i) => {
                    const { theme } = matrix.columns[i]!;
                    const text = observationStates[value.state];
                    return (
                      <td key={theme.id}>
                        <button
                          type="button"
                          className={`research-cell is-${value.state}`}
                          aria-pressed={
                            cell?.participantId === participant.id && cell.themeId === theme.id
                          }
                          aria-label={`${participant.pseudonym || participant.id}・${theme.label}: ${text}${value.evidenceIds.length ? `、根拠${value.evidenceIds.length}件` : ''}${value.minority ? '、少数意見' : ''}`}
                          title={text}
                          onClick={() =>
                            onCell({ participantId: participant.id, themeId: theme.id })
                          }
                        >
                          {shortStates[value.state] ?? text}
                          {value.evidenceIds.length > 0 && ` ${value.evidenceIds.length}`}
                          {value.minority && <small>少数意見</small>}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
            <tfoot>
              {(
                [
                  ['支持した人数', 'supports'],
                  ['反証した人数', 'counters'],
                  ['根拠の件数', 'evidence'],
                  ['言及なしの人数', 'notMentioned'],
                  ['未観測の人数', 'notObserved'],
                  ['未質問の人数', 'notAsked'],
                ] as const
              ).map(([label, key]) => (
                <tr key={key}>
                  <th scope="row">{label}</th>
                  {matrix.columns.map((column) => (
                    <td key={column.theme.id}>{column[key]}</td>
                  ))}
                </tr>
              ))}
            </tfoot>
          </table>
        </div>
        {rows.length < matrix.rows.length && (
          <button type="button" onClick={() => setPages(pages + 1)}>
            続きを表示（{rows.length} / {matrix.rows.length}名）
          </button>
        )}
        <p className="research-note">
          「言及なし」は聞いたうえで根拠がないことです。反証とも、聞いていない「未質問」や回答のない「未観測」とも違います。
        </p>
      </section>
    </>
  );
}

export function CellDetails({
  participantId,
  themeId,
}: {
  participantId: string;
  themeId: string;
}) {
  const { content, open } = useResearch();
  const theme = content.themes.find((t) => t.id === themeId);
  const known = content.participants.some((p) => p.id === participantId);
  const cell = useMemo(
    () => (theme && known ? observation(content, participantId, theme) : undefined),
    [content, theme, known, participantId],
  );
  if (!theme || !cell) return null;
  return (
    <>
      <h3>
        {personName(content, participantId)} × {theme.label}
      </h3>
      <p>
        <Tag tone={cell.state}>{observationStates[cell.state]}</Tag>
      </p>
      {content.placements
        .filter((p) => p.themeId === themeId && cell.evidenceIds.includes(p.evidenceId))
        .map((p) => (
          <EvidenceCard key={p.id} id={p.evidenceId} stance={p.stance} />
        ))}
      <button
        type="button"
        className="research-link"
        onClick={() => open({ kind: 'participants', id: participantId })}
      >
        参加者を開く
      </button>
    </>
  );
}
