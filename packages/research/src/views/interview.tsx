import {
  confirmationEffect,
  currentTranscripts,
  newId,
  parseTranscript,
  rebindTargets,
  referencesTo,
} from '@editor-platform/research-core';
import type {
  Evidence,
  PreparedResearchEdit,
  RebindTarget,
  Transcript,
} from '@editor-platform/research-core';
import { useState } from 'react';
import { useResearch } from '../context';
import { Checks, EditButton, Reason, Tag, TextField, useEdit } from '../fields';
import { Form, Preview } from '../form';
import { timeText } from '../labels';
import { MarkedText, RangePicker } from '../range';
import { EvidenceCard, SourceText, personName, useTrace } from '../trace';

/** The versions of one interview's transcript, oldest first. */
function versionsOf(transcripts: readonly Transcript[], interviewId: string): Transcript[] {
  const own = transcripts.filter((t) => t.interviewId === interviewId);
  const chain: Transcript[] = [];
  for (
    let next = own.find((t) => t.supersedesId === undefined);
    next;
    next = own.find((t) => t.supersedesId === chain.at(-1)!.id)
  )
    chain.push(next);
  return chain;
}

export function InterviewView() {
  const { content, shown, show, select, isSelected } = useResearch();
  const trace = useTrace();
  const interview =
    content.interviews.find((i) => i.id === shown.interview) ?? content.interviews[0];
  const versions = interview ? versionsOf(content.transcripts, interview.id) : [];
  const transcript = versions.find((t) => t.id === shown.transcript) ?? versions.at(-1);
  const quoted = content.evidence.filter(
    (e) => e.source.kind === 'segment' && e.source.transcriptId === transcript?.id,
  );
  const recorded = currentTranscripts(content);
  const sets = content.questionSets.filter((s) => s.state === 'published');
  return (
    <>
      <div className="research-columns">
        <section className="research-panel" aria-label="インタビュー一覧">
          <h3>インタビュー</h3>
          <ul className="research-list is-plain">
            {content.interviews.map((i) => (
              <li key={i.id}>
                <button
                  type="button"
                  className="research-item"
                  aria-current={i.id === interview?.id ? 'location' : undefined}
                  onClick={() => {
                    show({ interview: i.id, transcript: undefined });
                    select({ kind: 'interviews', id: i.id });
                  }}
                >
                  <span>
                    <strong>{personName(content, i.participantId)}</strong>
                    <small>
                      {i.title}・{recorded.has(i.id) ? '記録あり' : '記録なし'}
                    </small>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {!content.interviews.length && (
            <p className="research-note">インタビューはまだありません</p>
          )}
          {content.participants.length > 0 ? (
            <details>
              <summary>インタビューを追加</summary>
              <Form
                label="インタビューの追加"
                action="追加"
                fields={[
                  {
                    name: 'participantId',
                    label: '参加者',
                    kind: 'select',
                    options: content.participants.map((p) => [p.id, p.pseudonym || p.id]),
                  },
                  {
                    name: 'questionSetId',
                    label: '使った質問票',
                    kind: 'select',
                    options: [...sets.map((s) => [s.id, s.label] as const), ['', 'なし']],
                  },
                  { name: 'title', label: '題名' },
                ]}
                edits={({ participantId, questionSetId, title }) => [
                  {
                    type: 'put',
                    collection: 'interviews',
                    item: {
                      key: newId(),
                      participantId: participantId!,
                      ...(questionSetId ? { questionSetId } : {}),
                      title: title!,
                    },
                  },
                ]}
                onDone={({ after }) => {
                  const { id } = after.interviews.at(-1)!;
                  show({ interview: id, transcript: undefined });
                  select({ kind: 'interviews', id });
                }}
              />
              <p className="research-note">
                参加者と質問票は後から変えられません。違ったときは削除して作り直します。
              </p>
            </details>
          ) : (
            <p className="research-note">先に参加者を追加してください</p>
          )}
        </section>
        <section className="research-panel" aria-label="インタビュー記録">
          <header className="research-row">
            <h3>{interview ? `${personName(content, interview.participantId)} の記録` : '記録'}</h3>
            {versions.length > 1 && (
              <label className="research-pick">
                <span>記録の版</span>
                <select
                  value={transcript?.id}
                  onChange={(event) => show({ transcript: event.currentTarget.value })}
                >
                  {versions.map((t, i) => (
                    <option key={t.id} value={t.id}>
                      {`第${i + 1}版${i === versions.length - 1 ? '（現在）' : '（旧版）'}`}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </header>
          {transcript?.segments.map((s) => {
            const target = { kind: 'segment', id: s.id, parentId: transcript.id } as const;
            const marks = quoted.filter(
              (e) => e.source.kind === 'segment' && e.source.segmentId === s.id,
            );
            return (
              <button
                key={s.id}
                type="button"
                className={`research-segment is-${s.speaker}`}
                aria-current={
                  isSelected(target) ||
                  marks.some((e) => isSelected({ kind: 'evidence', id: e.id })) ||
                  undefined
                }
                onClick={() => select(target)}
              >
                <small>
                  {timeText(s.startMs)} {s.label || '参加者'}
                </small>
                <span className="research-original">
                  <MarkedText text={s.text} marks={marks.map((e) => e.source)} />
                </span>
              </button>
            );
          })}
          {interview && !transcript && (
            <p className="research-note">記録はまだありません。下に貼り付けてください。</p>
          )}
          {interview && (
            <details open={!transcript}>
              <summary>{transcript ? '訂正した記録を貼り付ける' : '記録を貼り付ける'}</summary>
              <Form
                key={interview.id}
                label="記録の貼り付け"
                action="この記録を追加"
                fields={[
                  {
                    name: 'text',
                    label: '1行に1つの発言（[00:14] 話者: 本文）',
                    kind: 'multiline',
                    placeholder: '[00:00] インタビュアー: 困難な点は何ですか？\n[00:14] P01: …',
                  },
                ]}
                edits={({ text }) => [
                  {
                    type: 'put',
                    collection: 'transcripts',
                    item: {
                      interviewId: interview.id,
                      ...(versions.length ? { supersedesId: versions.at(-1)!.id } : {}),
                      segments: parseTranscript(text!),
                    },
                  },
                ]}
                preview={(prepared) => <TranscriptPreview prepared={prepared} />}
                onDone={() => show({ transcript: undefined })}
              />
            </details>
          )}
        </section>
      </div>
      <div className="research-columns is-even">
        <section className="research-panel" aria-label="根拠の一覧">
          <h3>この記録の根拠</h3>
          {quoted.map((e) => (
            <EvidenceCard key={e.id} id={e.id} />
          ))}
          {!quoted.length && (
            <p className="research-note">発言を選び、範囲を指定すると根拠を作れます</p>
          )}
          <p className="research-note">
            調査全体の根拠は {content.evidence.length}件（旧版の記録を指す根拠{' '}
            {content.evidence.filter((e) => trace.evidence(e.id)?.superseded).length}件）
          </p>
        </section>
        <Codes />
      </div>
      <People />
    </>
  );
}
function TranscriptPreview({ prepared }: { prepared: PreparedResearchEdit }) {
  const { segments } = prepared.after.transcripts.at(-1)!;
  const interviewer = segments.filter((s) => s.speaker === 'interviewer').length;
  return (
    <>
      <p>
        発言 {segments.length}件（参加者 {segments.length - interviewer}件、面接者 {interviewer}件）
      </p>
      <ol className="research-list is-plain">
        {segments.slice(0, 5).map((s) => (
          <li key={s.id}>
            <small>
              {timeText(s.startMs)} {s.speaker === 'interviewer' ? '面接者' : '参加者'} {s.label}
            </small>{' '}
            {s.text}
          </li>
        ))}
      </ol>
      {segments.length > 5 && <p className="research-note">ほか{segments.length - 5}件</p>}
    </>
  );
}

function Codes() {
  const { content } = useResearch();
  return (
    <section className="research-panel" aria-label="コード">
      <h3>コード</h3>
      <ul className="research-list">
        {content.codes.map((c) => (
          <li key={c.id}>
            <TextField
              label={`コード ${c.label}`}
              hideLabel
              value={c.label}
              edits={(label) => [{ type: 'put', collection: 'codes', item: { id: c.id, label } }]}
            />
            <small>{referencesTo(content, 'codes', c.id).length}件</small>
            <EditButton
              aria-label={`コード ${c.label} を削除`}
              edits={[{ type: 'remove', collection: 'codes', id: c.id }]}
            >
              削除
            </EditButton>
          </li>
        ))}
      </ul>
      <TextField
        label="コードを追加"
        adds
        value=""
        placeholder="コードの名前を入力してEnter"
        edits={(label) => [{ type: 'put', collection: 'codes', item: { id: newId(), label } }]}
      />
    </section>
  );
}

function People() {
  const { content, isSelected, select } = useResearch();
  const { attributes } = content.study;
  return (
    <section className="research-panel" aria-label="参加者と属性">
      <h3>参加者 {content.participants.length}名</h3>
      <div className="research-scroll" tabIndex={0} role="group" aria-label="参加者の表">
        <table>
          <thead>
            <tr>
              <th scope="col">参加者</th>
              {attributes.map((a) => (
                <th key={a.key} scope="col">
                  {a.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {content.participants.map((p) => (
              <tr key={p.id}>
                <th scope="row">
                  <button
                    type="button"
                    className="research-link"
                    aria-current={isSelected({ kind: 'participants', id: p.id }) || undefined}
                    onClick={() => select({ kind: 'participants', id: p.id })}
                  >
                    {p.pseudonym || p.id}
                  </button>
                </th>
                {attributes.map((a) => (
                  <td key={a.key}>
                    {Object.hasOwn(p.attributes, a.key) ? p.attributes[a.key] : '—'}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="research-columns is-even">
        <Form
          label="参加者の追加"
          action="参加者を追加"
          fields={[
            { name: 'id', label: '参加者ID', placeholder: 'P13' },
            { name: 'pseudonym', label: '仮名' },
          ]}
          edits={({ id, pseudonym }) => {
            if (content.participants.some((p) => p.id === id))
              throw new Error(`参加者 ${id} は既にあります`);
            return [
              {
                type: 'put',
                collection: 'participants',
                item: { id: id!.trim(), pseudonym: pseudonym!, attributes: {} },
              },
            ];
          }}
          onDone={({ after }) =>
            select({ kind: 'participants', id: after.participants.at(-1)!.id })
          }
        />
        <div>
          <h4>属性</h4>
          <ul className="research-list">
            {attributes.map((a) => (
              <li key={a.key}>
                <TextField
                  label={`属性 ${a.label}`}
                  hideLabel
                  value={a.label}
                  edits={(label) => (c) => [
                    {
                      type: 'study',
                      study: {
                        ...c.study,
                        attributes: c.study.attributes.map((x) =>
                          x.key === a.key ? { ...x, label } : x,
                        ),
                      },
                    },
                  ]}
                />
                <small>CSVの列 {a.key}</small>
                <EditButton
                  aria-label={`属性 ${a.label} を削除`}
                  edits={(c) => [
                    {
                      type: 'study',
                      study: {
                        ...c.study,
                        attributes: c.study.attributes.filter((x) => x.key !== a.key),
                      },
                    },
                  ]}
                >
                  削除
                </EditButton>
              </li>
            ))}
          </ul>
          <Form
            label="属性の追加"
            action="属性を追加"
            fields={[
              { name: 'label', label: '属性の名前', placeholder: '部署' },
              { name: 'key', label: 'CSVの列名（英小文字）', placeholder: 'department' },
            ]}
            edits={({ key, label }) =>
              (c) => [
                {
                  type: 'study',
                  study: {
                    ...c.study,
                    attributes: [...c.study.attributes, { key: key!.trim(), label: label! }],
                  },
                },
              ]}
          />
        </div>
      </div>
    </section>
  );
}

export function InterviewDetails({ id }: { id: string }) {
  const { content, select, show } = useResearch();
  const interview = content.interviews.find((i) => i.id === id);
  if (!interview) return null;
  const set = content.questionSets.find((s) => s.id === interview.questionSetId);
  return (
    <>
      <TextField
        label="題名"
        value={interview.title}
        edits={(title) => [
          { type: 'put', collection: 'interviews', item: { ...interview, title } },
        ]}
      />
      <dl className="research-facts">
        <dt>参加者</dt>
        <dd>{personName(content, interview.participantId)}</dd>
        <dt>質問票</dt>
        <dd>{set?.label ?? 'なし'}</dd>
        <dt>記録の版</dt>
        <dd>{versionsOf(content.transcripts, id).length}</dd>
      </dl>
      <EditButton
        edits={[{ type: 'remove', collection: 'interviews', id }]}
        onDone={() => {
          select(undefined);
          show({ interview: undefined, transcript: undefined });
        }}
      >
        インタビューを削除（記録も削除）
      </EditButton>
    </>
  );
}

export function ParticipantDetails({ id }: { id: string }) {
  const { content, select, open } = useResearch();
  const person = content.participants.find((p) => p.id === id);
  if (!person) return null;
  return (
    <>
      <h3>{person.pseudonym || person.id}</h3>
      <p className="research-note">参加者ID {person.id}</p>
      <TextField
        label="仮名"
        value={person.pseudonym}
        edits={(pseudonym) => [
          { type: 'put', collection: 'participants', item: { ...person, pseudonym } },
        ]}
      />
      {content.study.attributes.map((a) => (
        <TextField
          key={a.key}
          label={a.label}
          value={Object.hasOwn(person.attributes, a.key) ? person.attributes[a.key]! : ''}
          edits={(text) => {
            const attributes = { ...person.attributes };
            if (text.trim()) attributes[a.key] = text;
            else delete attributes[a.key];
            return [{ type: 'put', collection: 'participants', item: { ...person, attributes } }];
          }}
        />
      ))}
      <ul className="research-list is-plain">
        {content.interviews
          .filter((i) => i.participantId === id)
          .map((i) => (
            <li key={i.id}>
              <button
                type="button"
                className="research-link"
                onClick={() => open({ kind: 'interviews', id: i.id })}
              >
                {i.title || 'インタビュー'}
              </button>
            </li>
          ))}
      </ul>
      <EditButton
        edits={[{ type: 'remove', collection: 'participants', id }]}
        onDone={() => select(undefined)}
      >
        参加者を削除
      </EditButton>
    </>
  );
}

export function SegmentDetails({ transcriptId, id }: { transcriptId: string; id: string }) {
  const { content, select, readOnly } = useResearch();
  const { reason, apply } = useEdit();
  const transcript = content.transcripts.find((t) => t.id === transcriptId);
  const segment = transcript?.segments.find((s) => s.id === id);
  if (!transcript || !segment) return null;
  const current = currentTranscripts(content).get(transcript.interviewId)!.id === transcriptId;
  const quoted = content.evidence.filter(
    ({ source }) =>
      source.kind === 'segment' && source.transcriptId === transcriptId && source.segmentId === id,
  );
  return (
    <>
      <h3>{segment.label || (segment.speaker === 'interviewer' ? '面接者' : '参加者')} の発言</h3>
      {segment.speaker === 'interviewer' ? (
        <p className="research-original">{segment.text}</p>
      ) : (
        <RangePicker key={`${transcriptId} ${id}`} label="原文" text={segment.text}>
          {(range, clear) => (
            <>
              <button
                type="button"
                className="research-primary"
                disabled={readOnly || !range || !current}
                onClick={() => {
                  if (!range) return;
                  const quote = segment.text.slice(range.start, range.end);
                  const same = quoted.find(
                    ({ source }) => source.start === range.start && source.end === range.end,
                  );
                  if (same) return select({ kind: 'evidence', id: same.id });
                  apply(
                    [
                      {
                        type: 'put',
                        collection: 'evidence',
                        item: {
                          codeIds: [],
                          note: '',
                          source: { kind: 'segment', transcriptId, segmentId: id, ...range, quote },
                        },
                      },
                    ],
                    clear,
                  );
                }}
              >
                ＋ 選択範囲を根拠に追加
              </button>
              <Reason>{reason}</Reason>
            </>
          )}
        </RangePicker>
      )}
      {!current && (
        <p className="research-note">
          旧版の記録には新しい根拠を作れません。現在の記録で選んでください。
        </p>
      )}
      {segment.speaker === 'interviewer' && (
        <p className="research-note">面接者の発言は根拠にできません。</p>
      )}
      {quoted.map((e) => (
        <EvidenceCard key={e.id} id={e.id} />
      ))}
    </>
  );
}

export function EvidenceDetails({ id }: { id: string }) {
  const { content, select } = useResearch();
  const evidence = content.evidence.find((e) => e.id === id);
  if (!evidence) return null;
  const references = referencesTo(content, 'evidence', id).filter((r) => r.field !== 'codeIds');
  const count = (collection: string) =>
    new Set(references.filter((r) => r.collection === collection).map((r) => r.id)).size;
  return (
    <>
      <EvidenceCard id={id} />
      <SourceText id={id} />
      <TextField
        label="メモ"
        multiline
        value={evidence.note}
        edits={(note) => [{ type: 'put', collection: 'evidence', item: { ...evidence, note } }]}
      />
      <Checks
        label="コード"
        options={content.codes.map((c) => [c.id, c.label])}
        value={evidence.codeIds}
        empty="コードはまだありません"
        edits={(codeIds) => [
          { type: 'put', collection: 'evidence', item: { ...evidence, codeIds } },
        ]}
      />
      <Rebind evidence={evidence} />
      <p className="research-note">
        使われている場所: 配置 {count('placements')}件、発見 {count('findings')}件、ジャーニー{' '}
        {count('journeys')}件、ペルソナ {count('personas')}件
      </p>
      <EditButton
        edits={[{ type: 'remove', collection: 'evidence', id }]}
        onDone={() => select(undefined)}
      >
        根拠を削除
      </EditButton>
      {references.length > 0 && (
        <EditButton
          edits={[{ type: 'remove', collection: 'evidence', id, detach: true }]}
          onDone={() => select(undefined)}
        >
          参照も外して削除
        </EditButton>
      )}
    </>
  );
}

const around = 30;
function InContext({ transcript, target }: { transcript: Transcript; target: RebindTarget }) {
  const text = transcript.segments.find((s) => s.id === target.segmentId)!.text;
  const from = Math.max(0, target.start - around);
  return (
    <span className="research-original">
      {from > 0 && '…'}
      {text.slice(from, target.start)}
      <mark>{text.slice(target.start, target.end)}</mark>
      {text.slice(target.end, target.end + around)}
      {target.end + around < text.length && '…'}
    </span>
  );
}
/** Move evidence of an older transcript to the same words in the current one. */
function Rebind({ evidence }: { evidence: Evidence }) {
  const { content, prepare, commit, readOnly } = useResearch();
  const { superseded } = useTrace().evidence(evidence.id)!;
  const [at, setAt] = useState(0);
  const [preview, setPreview] = useState<{
    prepared: PreparedResearchEdit;
    before: typeof content;
  }>();
  const [reason, setReason] = useState('');
  const { source } = evidence;
  if (!superseded || source.kind !== 'segment') return null;
  const targets = rebindTargets(content, evidence);
  const target = targets[at] ?? targets[0];
  const transcripts = new Map(content.transcripts.map((t) => [t.id, t]));
  const effect = preview && confirmationEffect(preview.before, preview.prepared.after, evidence.id);
  return (
    <section className="research-options" aria-label="旧版の根拠の付け替え">
      <h4>現在の記録への付け替え</h4>
      <p>
        <Tag tone="warn">旧版</Tag> この根拠は置き換えられた記録を指しています。
      </p>
      {!target ? (
        <p className="research-note">
          現在の記録に同じ引用文がありません。新しい根拠を作り、発見を確認し直してください。
        </p>
      ) : (
        <>
          {targets.length > 1 && !preview && (
            <label className="research-field">
              <span>付け替え先（{targets.length}か所）</span>
              <select value={at} onChange={(event) => setAt(Number(event.currentTarget.value))}>
                {targets.map((t, i) => (
                  <option key={`${t.segmentId} ${t.start}`} value={i}>
                    {`${i + 1}か所目（発言 ${t.segmentId}）`}
                  </option>
                ))}
              </select>
            </label>
          )}
          {!preview && (
            <button
              type="button"
              disabled={readOnly}
              onClick={() => {
                const prepared = prepare([{ type: 'rebind', evidenceId: evidence.id, ...target }]);
                if ('reason' in prepared) setReason(prepared.reason);
                else {
                  setReason('');
                  setPreview({ prepared, before: content });
                }
              }}
            >
              付け替えを確認
            </button>
          )}
          {preview && effect && (
            <Preview
              prepared={preview.prepared}
              action="同じ観察として付け替える"
              onConfirm={() => {
                const outcome = commit(preview.prepared);
                if (outcome.ok) setPreview(undefined);
                else setReason(outcome.reason);
              }}
              onCancel={() => setPreview(undefined)}
            >
              <dl className="research-facts">
                <dt>旧版の文脈</dt>
                <dd>
                  <InContext
                    transcript={transcripts.get(source.transcriptId)!}
                    target={{ ...source }}
                  />
                </dd>
                <dt>現在の文脈</dt>
                <dd>
                  <InContext transcript={transcripts.get(target.transcriptId)!} target={target} />
                </dd>
                <dt>確認が保たれる発見</dt>
                <dd>{effect.kept.length}件</dd>
                <dt>要再確認になる発見</dt>
                <dd>{effect.recheck.length}件</dd>
              </dl>
            </Preview>
          )}
        </>
      )}
      <Reason>{reason}</Reason>
    </section>
  );
}
