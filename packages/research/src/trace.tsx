import { evidenceReader, findingReader, findingStates } from '@editor-platform/research-core';
import type { Evidence, ResearchContent, Stance } from '@editor-platform/research-core';
import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { useResearch } from './context';
import type { Edits } from './context';
import { EditButton, Tag } from './fields';
import { counterText, stances, timeText } from './labels';

/** The tracing functions of the shown content, built once per content for a whole view. */
export function useTrace() {
  const { content } = useResearch();
  return useMemo(
    () => ({ evidence: evidenceReader(content), findings: findingReader(content) }),
    [content],
  );
}
export const personName = (content: ResearchContent, id: string) =>
  content.participants.find((p) => p.id === id)?.pseudonym || id;

/** One quoted observation with where it came from. The quote opens its source. */
export function EvidenceCard({
  id,
  stance,
  note,
  children,
}: {
  id: string;
  stance?: Stance;
  /** A remark of the view, such as evidence from outside a persona's segment. */
  note?: string;
  children?: ReactNode;
}) {
  const { content, open, isSelected, select } = useResearch();
  const resolved = useTrace().evidence(id);
  if (!resolved) return <p className="research-note">根拠 {id} は見つかりません</p>;
  const { evidence, participantId, superseded } = resolved;
  const codes = content.codes.filter((c) => evidence.codeIds.includes(c.id));
  return (
    <article
      className={`research-card${stance ? ` is-${stance}` : ''}`}
      aria-current={isSelected({ kind: 'evidence', id }) || undefined}
    >
      <button
        type="button"
        className="research-quote"
        onClick={() => select({ kind: 'evidence', id })}
      >
        <small>
          {personName(content, participantId)}
          {resolved.kind === 'answer' ? '・自由記述' : ''}
        </small>
        <q>{evidence.source.quote}</q>
      </button>
      <span className="research-tags">
        {stance && <Tag tone={stance}>{stances[stance]}</Tag>}
        {superseded && <Tag tone="warn">旧版</Tag>}
        {note && <Tag tone="warn">{note}</Tag>}
        {codes.map((c) => (
          <Tag key={c.id}>{c.label}</Tag>
        ))}
      </span>
      {children}
      <button type="button" className="research-link" onClick={() => open(sourceOf(evidence))}>
        原文を開く
      </button>
    </article>
  );
}
export const sourceOf = ({ source }: Evidence) =>
  source.kind === 'segment'
    ? ({ kind: 'segment', id: source.segmentId, parentId: source.transcriptId } as const)
    : ({ kind: 'answer', id: source.questionId, parentId: source.responseId } as const);

/** Action → finding → evidence → source, the same in every view. */
export function FindingTrace({ id }: { id: string }) {
  const { content, open } = useResearch();
  const { findings } = useTrace();
  const finding = content.findings.find((f) => f.id === id);
  if (!finding) return <p className="research-note">発見 {id} は見つかりません</p>;
  const status = findings.status(finding);
  return (
    <section
      className="research-trace"
      aria-label={`発見 ${finding.statement || '（文が未入力）'}`}
    >
      <button
        type="button"
        className="research-link"
        onClick={() => open({ kind: 'findings', id })}
      >
        {finding.statement || '（文が未入力）'}
      </button>
      <span className="research-tags">
        <Tag tone={status.state}>{findingStates[status.state]}</Tag>
        <Tag>{`支持 ${status.supportCount}件`}</Tag>
        <Tag>{counterText(status)}</Tag>
      </span>
      {finding.qualification && <p className="research-note">限定条件: {finding.qualification}</p>}
      {finding.supportIds.map((e) => (
        <EvidenceCard key={e} id={e} stance="supports" />
      ))}
      {finding.counterIds.map((e) => (
        <EvidenceCard key={e} id={e} stance="counters" />
      ))}
    </section>
  );
}

/** The source of evidence in words, for the details panel. */
export function SourceText({ id }: { id: string }) {
  const { content } = useResearch();
  const resolved = useTrace().evidence(id);
  if (!resolved) return null;
  return (
    <dl className="research-facts">
      <dt>参加者</dt>
      <dd>{personName(content, resolved.participantId)}</dd>
      <dt>出典</dt>
      <dd>
        {resolved.kind === 'segment'
          ? `${resolved.interview.title || 'インタビュー'} ${timeText(resolved.segment.startMs)}${resolved.superseded ? '（旧版の記録）' : ''}`
          : `${resolved.questionSet.label}「${resolved.question.text}」への回答`}
      </dd>
    </dl>
  );
}

const shownResults = 20;
/** Attach evidence to a finding, a journey entry or a claim: chosen cards, then a search. */
export function EvidencePicker({
  label,
  value,
  edits,
  unavailable = [],
  noteOf,
  stance,
}: {
  label: string;
  value: readonly string[];
  edits(ids: string[]): Edits;
  /** Evidence that is already used on the other side. */
  unavailable?: readonly string[];
  noteOf?(evidenceId: string): string | undefined;
  stance?: Stance;
}) {
  const { content, readOnly } = useResearch();
  const trace = useTrace();
  const [query, setQuery] = useState('');
  const text = (e: Evidence) =>
    `${personName(content, trace.evidence(e.id)?.participantId ?? '')}「${e.source.quote}」`;
  const free = content.evidence.filter((e) => !value.includes(e.id) && !unavailable.includes(e.id));
  const found = query.trim() ? free.filter((e) => text(e).includes(query.trim())) : free;
  return (
    <section className="research-picker" aria-label={label}>
      <h4>
        {label} <small>{value.length}件</small>
      </h4>
      {value.map((id) => (
        <EvidenceCard key={id} id={id} stance={stance} note={noteOf?.(id)}>
          <EditButton edits={edits(value.filter((v) => v !== id))}>外す</EditButton>
        </EvidenceCard>
      ))}
      {!readOnly && (
        <details>
          <summary>根拠を選んで追加</summary>
          <input
            type="search"
            aria-label={`${label}に追加する根拠を探す`}
            placeholder="引用文・参加者で探す"
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
          <ul className="research-list">
            {found.slice(0, shownResults).map((e) => (
              <li key={e.id}>
                <span>{text(e)}</span>
                <EditButton
                  aria-label={`${text(e)}を${label}に追加`}
                  edits={edits([...value, e.id])}
                >
                  追加
                </EditButton>
              </li>
            ))}
          </ul>
          {!found.length && <p className="research-note">追加できる根拠はありません</p>}
          {found.length > shownResults && (
            <p className="research-note">
              ほか{found.length - shownResults}件。言葉を入れて絞り込んでください
            </p>
          )}
        </details>
      )}
    </section>
  );
}
