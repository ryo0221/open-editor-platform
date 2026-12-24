import {
  amend,
  draftFrom,
  earlierVersions,
  editQuestion,
  newId,
  previousQuestion,
  sameWording,
} from '@editor-platform/research-core';
import type { Question, QuestionSet, QuestionType } from '@editor-platform/research-core';
import { useState } from 'react';
import { Owned, useResearch } from '../context';
import {
  Checks,
  Choice,
  EditButton,
  MoveButtons,
  Tag,
  TextField,
  moved,
  readNumber,
  useEdit,
  Reason,
} from '../fields';
import { questionTypes } from '../labels';

const structure: Record<QuestionType, () => Pick<Question, 'type' | 'options' | 'scale'>> = {
  text: () => ({ type: 'text' }),
  number: () => ({ type: 'number' }),
  scale: () => ({ type: 'scale', scale: { min: 1, max: 5 } }),
  single: () => ({ type: 'single', options: newOptions() }),
  multi: () => ({ type: 'multi', options: newOptions() }),
};
const newOptions = () => [
  { id: newId(), label: '選択肢1' },
  { id: newId(), label: '選択肢2' },
];
const newQuestion = (): Question => ({
  id: newId(),
  lineageId: newId(),
  text: '新しい質問',
  required: false,
  hypothesisIds: [],
  type: 'text',
});
function answerFormat(q: Question): string {
  const name = questionTypes[q.type];
  if (q.options) return `${name}（${q.options.map((o) => o.label).join('・')}）`;
  if (q.scale) {
    const { min, max, minLabel, maxLabel } = q.scale;
    return `${name} ${min}${minLabel ? ` ${minLabel}` : ''} 〜 ${max}${maxLabel ? ` ${maxLabel}` : ''}`;
  }
  return q.range?.unit ? `${name}（${q.range.unit}）` : name;
}

export function shownQuestionSet(sets: readonly QuestionSet[], id: string | undefined) {
  return sets.find((s) => s.id === id) ?? sets.at(-1);
}

export function QuestionnaireView() {
  const { content, shown, go, isSelected, select } = useResearch();
  const set = shownQuestionSet(content.questionSets, shown.questionSet);
  const { study } = content;
  const responses = set ? content.responses.filter((r) => r.questionSetId === set.id).length : 0;
  const continued = set && content.questionSets.some((s) => s.supersedesId === set.id);
  return (
    <>
      <section className="research-panel" aria-label="調査の目的">
        <TextField
          label="調査名"
          value={study.title}
          edits={(title) => (c) => [{ type: 'study', study: { ...c.study, title } }]}
        />
        <TextField
          label="調査の目的"
          multiline
          value={study.purpose}
          edits={(purpose) => (c) => [{ type: 'study', study: { ...c.study, purpose } }]}
        />
      </section>
      <section className="research-panel" aria-labelledby="research-hypotheses">
        <h3 id="research-hypotheses">仮説</h3>
        <ul className="research-list">
          {study.hypotheses.map((h, i) => (
            <li key={h.id}>
              <Owned by={{ kind: 'hypothesis', id: h.id }}>
                <TextField
                  label={`仮説 ${i + 1}`}
                  hideLabel
                  value={h.text}
                  edits={(text) => (c) => [
                    {
                      type: 'study',
                      study: {
                        ...c.study,
                        hypotheses: c.study.hypotheses.map((x) =>
                          x.id === h.id ? { ...x, text } : x,
                        ),
                      },
                    },
                  ]}
                />
              </Owned>
              <EditButton
                aria-label={`仮説 ${i + 1} を削除`}
                edits={(c) => [
                  {
                    type: 'study',
                    study: {
                      ...c.study,
                      hypotheses: c.study.hypotheses.filter((x) => x.id !== h.id),
                    },
                  },
                ]}
              >
                削除
              </EditButton>
            </li>
          ))}
        </ul>
        <TextField
          label="仮説を追加"
          adds
          value=""
          placeholder="確かめたいことを入力してEnter"
          edits={(text) => (c) => [
            {
              type: 'study',
              study: {
                ...c.study,
                hypotheses: [...c.study.hypotheses, { id: newId(), text }],
              },
            },
          ]}
        />
      </section>
      <section className="research-panel" aria-label="質問票">
        <header className="research-row">
          <h3>質問票</h3>
          {content.questionSets.length > 0 && (
            <label className="research-pick">
              <span>版</span>
              <select
                value={set?.id}
                onChange={(event) => {
                  go({ show: { questionSet: event.currentTarget.value }, select: undefined });
                }}
              >
                {content.questionSets.map((s) => (
                  <option key={s.id} value={s.id}>
                    {`${s.label || '（名前なし）'}（${s.state === 'draft' ? '下書き' : '確定'}）`}
                  </option>
                ))}
              </select>
            </label>
          )}
          <NewSetButton />
        </header>
        {!set && (
          <p className="research-note">質問票はまだありません。追加すると質問を書けます。</p>
        )}
        {set && (
          <>
            <Owned by={{ kind: 'questionSets', id: set.id }} shows={{ questionSet: set.id }}>
              <TextField
                key={set.id}
                label="質問票の名前"
                value={set.label}
                edits={(label) => amend('questionSets', set.id, (s) => ({ ...s, label }))}
              />
            </Owned>
            <div className="research-row">
              <Tag tone={set.state === 'draft' ? 'warn' : 'supported'}>
                {set.state === 'draft' ? '下書き' : '確定'}
              </Tag>
              <Tag>{`質問 ${set.questions.length}件`}</Tag>
              <Tag>{`回答票 ${responses}件`}</Tag>
              {set.state === 'draft' ? (
                <PublishButton set={set} />
              ) : continued ? (
                <span className="research-note">次の版があります</span>
              ) : (
                <NextVersionButton set={set} />
              )}
              <EditButton
                edits={[{ type: 'remove', collection: 'questionSets', id: set.id }]}
                onDone={() => select(undefined)}
              >
                {set.state === 'draft' ? '下書きを削除' : '確定版を削除'}
              </EditButton>
            </div>
            {set.state === 'published' && (
              <p className="research-note">
                確定した質問は変更できません。直すときは新しい版を作ります。
              </p>
            )}
            <ol className="research-questions">
              {set.questions.map((q, i) => {
                const target = { kind: 'question', id: q.id, parentId: set.id } as const;
                return (
                  <li key={q.id}>
                    <button
                      type="button"
                      className="research-item"
                      aria-current={isSelected(target) || undefined}
                      onClick={() => select(target)}
                    >
                      <Tag>{`問${i + 1}`}</Tag>
                      <span>
                        <strong>{q.text || '（文が未入力）'}</strong>
                        <small>
                          {answerFormat(q)}
                          {q.required ? '・必須' : ''}
                        </small>
                      </span>
                    </button>
                    {set.state === 'draft' && (
                      <MoveButtons
                        name={`問${i + 1}`}
                        index={i}
                        count={set.questions.length}
                        edits={(to) =>
                          amend('questionSets', set.id, (s) => ({
                            ...s,
                            questions: moved(s.questions, i, to),
                          }))
                        }
                      />
                    )}
                  </li>
                );
              })}
            </ol>
            {set.state === 'draft' && <AddQuestionButton set={set} />}
          </>
        )}
      </section>
    </>
  );
}

function NewSetButton() {
  const { go, readOnly } = useResearch();
  const { reason, apply } = useEdit();
  return (
    <span className="research-inline">
      <button
        type="button"
        disabled={readOnly}
        onClick={() => {
          const id = newId();
          apply(
            [
              {
                type: 'put',
                collection: 'questionSets',
                item: { id, label: '新しい質問票', state: 'draft', questions: [newQuestion()] },
              },
            ],
            () => go({ show: { questionSet: id }, select: undefined }),
          );
        }}
      >
        質問票を追加
      </button>
      <Reason>{reason}</Reason>
    </span>
  );
}
function NextVersionButton({ set }: { set: QuestionSet }) {
  const { go, readOnly } = useResearch();
  const { reason, apply } = useEdit();
  return (
    <span className="research-inline">
      <button
        type="button"
        disabled={readOnly}
        onClick={() => {
          const draft = draftFrom(set, `${set.label}（次の版）`);
          apply([{ type: 'put', collection: 'questionSets', item: draft }], () => {
            go({ show: { questionSet: draft.id }, select: undefined });
          });
        }}
      >
        次の版を作る
      </button>
      <Reason>{reason}</Reason>
    </span>
  );
}
function PublishButton({ set }: { set: QuestionSet }) {
  return (
    <EditButton className="research-primary" edits={[{ type: 'publish', questionSetId: set.id }]}>
      この版を確定
    </EditButton>
  );
}
function AddQuestionButton({ set }: { set: QuestionSet }) {
  const { select, readOnly } = useResearch();
  const { reason, apply } = useEdit();
  return (
    <span className="research-inline">
      <button
        type="button"
        disabled={readOnly}
        onClick={() => {
          const question = newQuestion();
          apply(
            amend('questionSets', set.id, (s) => ({ ...s, questions: [...s.questions, question] })),
            () => select({ kind: 'question', id: question.id, parentId: set.id }),
          );
        }}
      >
        ＋ 質問を追加
      </button>
      <Reason>{reason}</Reason>
    </span>
  );
}

export function QuestionDetails({ setId, questionId }: { setId: string; questionId: string }) {
  const { content, select, readOnly } = useResearch();
  const [same, setSame] = useState(false);
  const { reason, apply } = useEdit();
  const set = content.questionSets.find((s) => s.id === setId);
  const q = set?.questions.find((x) => x.id === questionId);
  if (!set || !q) return null;
  const hypotheses = content.study.hypotheses.map((h) => [h.id, h.text || '（未入力）'] as const);
  if (set.state === 'published')
    return (
      <>
        <h3>{q.text}</h3>
        <dl className="research-facts">
          <dt>回答の形式</dt>
          <dd>{answerFormat(q)}</dd>
          <dt>必須</dt>
          <dd>{q.required ? 'はい' : 'いいえ'}</dd>
          <dt>質問の版</dt>
          <dd>{`${set.label}（確定）`}</dd>
          <dt>関係する仮説</dt>
          <dd>
            {hypotheses
              .filter(([id]) => q.hypothesisIds.includes(id))
              .map(([, text]) => text)
              .join('、') || 'なし'}
          </dd>
        </dl>
      </>
    );
  // The fields of an answer format go when another format is chosen.
  const has = (part: (q: Question) => unknown) => (c: typeof content) => {
    const now = c.questionSets.find((s) => s.id === set.id)?.questions.find((x) => x.id === q.id);
    return !!now && !!part(now);
  };
  /** Every change goes through the core, which decides whether the lineage continues. */
  const change =
    (next: Partial<Question> | ((q: Question) => Partial<Question>)) => (c: typeof content) => {
      const now = c.questionSets
        .find((s) => s.id === set.id)!
        .questions.find((x) => x.id === q.id)!;
      return editQuestion(
        c,
        set.id,
        { ...now, ...(typeof next === 'function' ? next(now) : next) },
        { sameMeaning: same },
      );
    };
  const previous = previousQuestion(content, set, q.id);
  const continues = previous?.lineageId === q.lineageId;
  const { options, scale, range } = q;
  return (
    <>
      <TextField label="質問文" multiline value={q.text} edits={(text) => change({ text })} />
      <Choice
        label="回答の形式"
        value={q.type}
        options={Object.entries(questionTypes)}
        edits={(type) =>
          change({
            options: undefined,
            scale: undefined,
            range: undefined,
            ...structure[type as QuestionType](),
          })
        }
      />
      <Checks
        label="回答の必須"
        options={[['required', '必ず答えてもらう']]}
        value={q.required ? ['required'] : []}
        edits={(ids) => change({ required: ids.length > 0 })}
      />
      {options && (
        <Owned by={has((now) => now.options)}>
          <fieldset className="research-options">
            <legend>選択肢</legend>
            {options.map((o, i) => (
              <div key={o.id} className="research-row">
                <Owned by={has((now) => now.options?.some((x) => x.id === o.id))}>
                  <TextField
                    label={`選択肢 ${i + 1}`}
                    hideLabel
                    value={o.label}
                    edits={(label) =>
                      change((now) => ({
                        options: now.options!.map((x) => (x.id === o.id ? { ...x, label } : x)),
                      }))
                    }
                  />
                </Owned>
                <MoveOption
                  index={i}
                  count={options.length}
                  edits={(to) => change((now) => ({ options: moved(now.options!, i, to) }))}
                />
                <EditButton
                  aria-label={`選択肢 ${i + 1} を削除`}
                  disabled={options.length <= 2}
                  edits={change((now) => ({ options: now.options!.filter((x) => x.id !== o.id) }))}
                >
                  削除
                </EditButton>
              </div>
            ))}
            <TextField
              label="選択肢を追加"
              adds
              value=""
              placeholder="選択肢を入力してEnter"
              edits={(label) =>
                change((now) => ({ options: [...now.options!, { id: newId(), label }] }))
              }
            />
          </fieldset>
        </Owned>
      )}
      {scale && (
        <Owned by={has((now) => now.scale)}>
          <fieldset className="research-options">
            <legend>尺度</legend>
            {(['min', 'max'] as const).map((end) => (
              <div key={end} className="research-pair">
                <TextField
                  label={end === 'min' ? '最小' : '最大'}
                  numeric
                  together="scale"
                  value={String(scale[end])}
                  edits={(text) => {
                    const value = readNumber('尺度', text);
                    if (typeof value === 'object') return value;
                    if (value === undefined) return { reason: '尺度の値を入力してください' };
                    return change((now) => ({ scale: { ...now.scale!, [end]: value } }));
                  }}
                />
                <TextField
                  label={end === 'min' ? '最小の意味' : '最大の意味'}
                  value={scale[`${end}Label`] ?? ''}
                  edits={(label) =>
                    change((now) => {
                      const next = { ...now.scale! };
                      if (label) next[`${end}Label`] = label;
                      else delete next[`${end}Label`];
                      return { scale: next };
                    })
                  }
                />
              </div>
            ))}
          </fieldset>
        </Owned>
      )}
      {q.type === 'number' && (
        <Owned by={has((now) => now.type === 'number')}>
          <fieldset className="research-options">
            <legend>数値の範囲</legend>
            {(['min', 'max'] as const).map((end) => (
              <TextField
                key={end}
                label={end === 'min' ? '最小（なしも可）' : '最大（なしも可）'}
                numeric
                together="range"
                value={range?.[end] === undefined ? '' : String(range[end])}
                edits={(text) => {
                  const value = readNumber('範囲', text);
                  if (typeof value === 'object') return value;
                  return change((now) => {
                    const next = { ...now.range };
                    if (value === undefined) delete next[end];
                    else next[end] = value;
                    return { range: next };
                  });
                }}
              />
            ))}
            <TextField
              label="単位"
              value={range?.unit ?? ''}
              edits={(unit) =>
                change((now) => {
                  const next = { ...now.range };
                  if (unit) next.unit = unit;
                  else delete next.unit;
                  return { range: next };
                })
              }
            />
          </fieldset>
        </Owned>
      )}
      <Checks
        label="関係する仮説"
        options={hypotheses}
        value={q.hypothesisIds}
        empty="仮説はまだありません"
        edits={(hypothesisIds) => change({ hypothesisIds })}
      />
      {previous && (
        <fieldset className="research-options" disabled={readOnly}>
          <legend>前の版との関係</legend>
          <p className="research-note">
            前の版の文: {previous.text}
            {previous.options && `（${previous.options.map((o) => o.label).join('・')}）`}
          </p>
          <p className="research-note">今の文: {q.text}</p>
          <p>
            {!continues
              ? '別の質問として、集計を分けます。'
              : sameWording(previous, q)
                ? '前の版と同じ質問です。'
                : '前の版と同じ意味と確認済みで、まとめて集計できます。'}
          </p>
          <label className="research-check">
            <input
              type="checkbox"
              checked={same}
              onChange={(event) => {
                const checked = event.currentTarget.checked;
                if (!checked || (continues && sameWording(previous, q))) setSame(checked);
                else
                  apply(
                    (c) =>
                      editQuestion(
                        c,
                        set.id,
                        c.questionSets
                          .find((s) => s.id === set.id)!
                          .questions.find((x) => x.id === q.id)!,
                        { sameMeaning: true },
                      ),
                    () => setSame(true),
                  );
              }}
            />
            前の版と同じ意味（表記の修正）
          </label>
          <small className="research-note">
            選んでいる間に変えた文言は、同じ意味の修正として集計をまとめます。
          </small>
          <Reason>{reason}</Reason>
        </fieldset>
      )}
      {!previous && earlierVersions(content, set).length > 0 && (
        <p className="research-note">この版で追加した質問です。</p>
      )}
      <EditButton
        edits={amend('questionSets', set.id, (s) => ({
          ...s,
          questions: s.questions.filter((x) => x.id !== q.id),
        }))}
        onDone={() => select(undefined)}
      >
        この質問を削除
      </EditButton>
    </>
  );
}
const MoveOption = (props: Omit<Parameters<typeof MoveButtons>[0], 'name'>) => (
  <MoveButtons name={`選択肢 ${props.index + 1}`} {...props} />
);
