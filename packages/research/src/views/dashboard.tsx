import {
  aggregate,
  aggregateCsv,
  aggregateReason,
  amend,
  decimalText,
  isCrossRow,
  isCrossTarget,
  missingCount,
  newId,
  parseParticipantsCsv,
  parseResponsesCsv,
  participantsCsv,
  percentText,
  referencesTo,
  requiredMissing,
  responsesCsv,
} from '@editor-platform/research-core';
import type {
  AggregateConditions,
  AggregateResult,
  Aggregate,
  NamedView,
  PreparedResearchEdit,
  Question,
  ResearchContent,
  ResearchEdit,
} from '@editor-platform/research-core';
import { useMemo, useRef, useState } from 'react';
import { Owned, useResearch } from '../context';
import { EditButton, FilterEditor, Reason, TextField, filterText, useEdit } from '../fields';
import { Form, Preview } from '../form';
import { missingReasons, questionTypes } from '../labels';
import { MarkedText, RangePicker } from '../range';
import { EvidenceCard, personName } from '../trace';

/** The conditions a dashboard can always start with, or undefined without a published question. */
export function defaultConditions(content: ResearchContent): AggregateConditions | undefined {
  const set = content.questionSets.filter((s) => s.state === 'published').at(-1);
  const question = set?.questions[0];
  return set && question
    ? { lineageId: question.lineageId, questionSetIds: [set.id], filters: [], base: 'valid' }
    : undefined;
}
const conditionsOf = ({
  lineageId,
  questionSetIds,
  filters,
  crossBy,
  base,
}: AggregateConditions): AggregateConditions => ({
  lineageId,
  questionSetIds,
  filters,
  ...(crossBy ? { crossBy } : {}),
  base,
});
/** Conditions that still name existing questions, versions and attributes. */
export function currentConditions(
  content: ResearchContent,
  value: AggregateConditions | undefined,
): AggregateConditions | undefined {
  if (!value) return defaultConditions(content);
  const published = new Set(
    content.questionSets.filter((s) => s.state === 'published').map((s) => s.id),
  );
  const attributes = new Set(content.study.attributes.map((a) => a.key));
  const lineages = new Set(
    content.questionSets.flatMap((s) =>
      published.has(s.id) ? s.questions.map((q) => q.lineageId) : [],
    ),
  );
  const questionSetIds = value.questionSetIds.filter((id) => published.has(id));
  if (!questionSetIds.length) return defaultConditions(content);
  const { crossBy } = value;
  return conditionsOf({
    ...value,
    questionSetIds,
    filters: value.filters.filter((f) => attributes.has(f.attribute)),
    crossBy:
      crossBy &&
      (crossBy.attribute !== undefined
        ? attributes.has(crossBy.attribute)
        : lineages.has(crossBy.lineageId))
        ? crossBy
        : undefined,
  });
}

export function DashboardView({
  conditions,
  onConditions,
}: {
  conditions: AggregateConditions | undefined;
  onConditions(value: AggregateConditions): void;
}) {
  const { content } = useResearch();
  const current = useMemo(() => currentConditions(content, conditions), [content, conditions]);
  const result = useMemo(() => current && aggregate(content, current), [content, current]);
  return (
    <>
      {!current || !result ? (
        <p className="research-panel research-note">
          質問票を確定すると集計できます。回答は確定した質問票に結び付きます。
        </p>
      ) : (
        <>
          <Conditions value={current} onChange={onConditions} />
          <Result conditions={current} result={result} />
          <NamedViews conditions={current} onConditions={onConditions} />
        </>
      )}
      <ImportExport />
      <Responses />
    </>
  );
}

function Conditions({
  value,
  onChange,
}: {
  value: AggregateConditions;
  onChange(value: AggregateConditions): void;
}) {
  const { content } = useResearch();
  const sets = content.questionSets.filter((s) => s.state === 'published');
  const chosen = sets.filter((s) => value.questionSetIds.includes(s.id));
  const questions = new Map<string, Question>();
  for (const set of sets) for (const q of set.questions) questions.set(q.lineageId, q);
  const target = questions.get(value.lineageId);
  const axes = [...questions.values()].filter(
    (q) =>
      isCrossRow(q) &&
      q.lineageId !== value.lineageId &&
      chosen.every((s) => s.questions.some((x) => x.lineageId === q.lineageId)),
  );
  const cross = value.crossBy
    ? value.crossBy.attribute !== undefined
      ? `a:${value.crossBy.attribute}`
      : `q:${value.crossBy.lineageId}`
    : '';
  // Another choice of versions can leave the axis behind. It stays visible until it is changed.
  const lost =
    value.crossBy?.lineageId !== undefined &&
    axes.every((q) => q.lineageId !== value.crossBy!.lineageId);
  const without = ({ crossBy: _, ...rest }: AggregateConditions) => rest;
  return (
    <section className="research-panel" aria-label="集計条件">
      <h3>集計条件</h3>
      <div className="research-conditions">
        <label className="research-field">
          <span>質問</span>
          <select
            value={value.lineageId}
            onChange={(event) => {
              const lineageId = event.currentTarget.value;
              const having = sets.filter((s) => s.questions.some((q) => q.lineageId === lineageId));
              const kept = having.filter((s) => value.questionSetIds.includes(s.id));
              onChange({
                ...without(value),
                lineageId,
                questionSetIds: (kept.length ? kept : having).map((s) => s.id),
              });
            }}
          >
            {[...questions].map(([id, q]) => (
              <option key={id} value={id}>
                {q.text || '（文が未入力）'}
              </option>
            ))}
          </select>
        </label>
        <label className="research-field">
          <span>クロス軸</span>
          <select
            value={cross}
            disabled={!target || !isCrossTarget(target)}
            onChange={(event) => {
              const [kind, key] = [
                event.currentTarget.value.slice(0, 1),
                event.currentTarget.value.slice(2),
              ];
              onChange(
                kind
                  ? { ...value, crossBy: kind === 'a' ? { attribute: key } : { lineageId: key } }
                  : without(value),
              );
            }}
          >
            <option value="">なし</option>
            {content.study.attributes.map((a) => (
              <option key={a.key} value={`a:${a.key}`}>
                属性: {a.label}
              </option>
            ))}
            {axes.map((q) => (
              <option key={q.lineageId} value={`q:${q.lineageId}`}>
                質問: {q.text}
              </option>
            ))}
            {lost && (
              <option value={cross}>
                質問: {questions.get(value.crossBy!.lineageId!)?.text}（選んだ版にそろっていません）
              </option>
            )}
          </select>
        </label>
        <label className="research-field">
          <span>割合の分母</span>
          <select
            value={value.base}
            onChange={(event) =>
              onChange({ ...value, base: event.currentTarget.value as 'valid' | 'target' })
            }
          >
            <option value="valid">有効回答</option>
            <option value="target">対象（欠損・除外を含む）</option>
          </select>
        </label>
        <fieldset className="research-checks">
          <legend>質問票の版</legend>
          {sets.map((s) => (
            <label key={s.id}>
              <input
                type="checkbox"
                checked={value.questionSetIds.includes(s.id)}
                disabled={value.questionSetIds.length === 1 && value.questionSetIds[0] === s.id}
                onChange={(event) =>
                  onChange({
                    ...value,
                    questionSetIds: event.currentTarget.checked
                      ? [...value.questionSetIds, s.id]
                      : value.questionSetIds.filter((id) => id !== s.id),
                  })
                }
              />
              <span>{s.label || '（名前なし）'}</span>
            </label>
          ))}
        </fieldset>
      </div>
      <details>
        <summary>対象: {filterText(value.filters, content.study.attributes)}</summary>
        <FilterEditor
          label="参加者の条件"
          value={value.filters}
          onChange={(filters) => onChange({ ...value, filters })}
        />
      </details>
    </section>
  );
}

const Metric = ({ label, value, note }: { label: string; value: string; note?: string }) => (
  <div className="research-metric">
    <dt>{label}</dt>
    <dd>
      <strong>{value}</strong>
      {note && <small>{note}</small>}
    </dd>
  </div>
);

function Result({ conditions, result }: { conditions: AggregateConditions; result: Aggregate }) {
  const { content, download } = useResearch();
  if (result.status !== 'ok')
    return (
      <p role="status" className="research-panel research-warning">
        {aggregateReason(result)}
      </p>
    );
  const { counts, question, statistics } = result;
  const required = requiredMissing(content, conditions, conditions.lineageId);
  return (
    <section className="research-panel" aria-label="集計結果">
      <header className="research-row">
        <h3>{question.text}</h3>
        <small>{questionTypes[question.type]}</small>
        {download && (
          <button
            type="button"
            onClick={() => download('research-aggregate.csv', aggregateCsv(content, conditions))}
          >
            この集計のCSV
          </button>
        )}
      </header>
      <dl className="research-metrics">
        {statistics && (
          <>
            <Metric label="平均" value={decimalText(statistics.mean)} />
            <Metric label="中央値" value={decimalText(statistics.median)} />
            <Metric
              label="最小 / 最大"
              value={`${statistics.min ?? '—'} / ${statistics.max ?? '—'}`}
              note={question.range?.unit}
            />
          </>
        )}
        <Metric label="有効 / 対象" value={`${counts.valid} / ${counts.target}`} note="回答票" />
        <Metric
          label="欠損"
          value={String(missingCount(counts))}
          note={[
            ...Object.entries(counts.missing).map(
              ([key, n]) => [missingReasons[key as keyof typeof missingReasons], n] as const,
            ),
            ['記録なし', counts.noRecord] as const,
          ]
            .filter(([, n]) => n)
            .map(([label, n]) => `${label} ${n}`)
            .join('、')}
        />
        <Metric label="除外" value={String(counts.excluded)} />
        <Metric label="回答票なし" value={String(counts.noResponse)} note="対象に含まない参加者" />
        {question.required && <Metric label="必須の欠損" value={`${required}件`} />}
      </dl>
      {question.type === 'multi' && (
        <p className="research-note">複数選択のため、割合の合計は100%を超えることがあります。</p>
      )}
      {result.cross ? <CrossTable result={result} /> : <Distribution result={result} />}
      {question.type === 'text' && <TextAnswers result={result} />}
    </section>
  );
}

function Distribution({ result }: { result: AggregateResult }) {
  if (!result.rows.length) return null;
  const denominator = result.conditions.base === 'valid' ? '有効回答' : '対象';
  return (
    <table className="research-bars">
      <caption>
        分布（割合の分母: {denominator} {result.denominator}件）
      </caption>
      <thead className="research-hidden">
        <tr>
          <th scope="col">区分</th>
          <th scope="col">グラフ</th>
          <th scope="col">件数</th>
          <th scope="col">割合</th>
        </tr>
      </thead>
      <tbody>
        {result.rows.map((row) => (
          <tr key={row.key}>
            <th scope="row">{row.label}</th>
            <td aria-hidden="true">
              <span className="research-bar">
                <span style={{ inlineSize: `${row.percent ?? 0}%` }} />
              </span>
            </td>
            <td>{row.count}件</td>
            <td>{percentText(row.percent)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function CrossTable({ result }: { result: AggregateResult }) {
  const target = result.conditions.base === 'target';
  return (
    <div className="research-scroll" tabIndex={0} role="group" aria-label="クロス集計の表">
      <table>
        <caption>クロス集計（割合の分母: 各行の{target ? '対象' : '有効回答'}）</caption>
        <thead>
          <tr>
            <th scope="col">{result.cross!.question?.text ?? '属性'}</th>
            {result.rows.map((row) => (
              <th key={row.key} scope="col">
                {row.label}
              </th>
            ))}
            {target && (
              <>
                <th scope="col">除外</th>
                <th scope="col">欠損</th>
              </>
            )}
            <th scope="col">分母</th>
          </tr>
        </thead>
        <tbody>
          {result.cross!.rows.map((row) => (
            <tr key={`${row.kind} ${row.key}`}>
              <th scope="row">{row.label}</th>
              {row.cells.map((cell) => (
                <td key={cell.key}>
                  {cell.count}件 <small>{percentText(cell.percent)}</small>
                </td>
              ))}
              {target && (
                <>
                  <td>{row.excluded}件</td>
                  <td>{row.missing}件</td>
                </>
              )}
              <td>{row.denominator}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!result.cross!.rows.length && <p className="research-note">対象の回答票はありません</p>}
    </div>
  );
}

const shownAnswers = 50;
function TextAnswers({ result }: { result: AggregateResult }) {
  const { content, select, isSelected } = useResearch();
  const [count, setCount] = useState(shownAnswers);
  const selected = result.texts.findIndex((t) =>
    isSelected({ kind: 'answer', id: t.questionId, parentId: t.responseId }),
  );
  const texts = result.texts.slice(0, Math.max(count, selected + 1));
  return (
    <>
      <ul className="research-list is-plain" aria-label="自由記述の回答">
        {texts.map((t) => {
          const target = { kind: 'answer', id: t.questionId, parentId: t.responseId } as const;
          const marks = content.evidence.flatMap(({ source }) =>
            source.kind === 'answer' &&
            source.responseId === t.responseId &&
            source.questionId === t.questionId
              ? [source]
              : [],
          );
          return (
            <li key={t.responseId}>
              <button
                type="button"
                className="research-item"
                aria-current={isSelected(target) || undefined}
                onClick={() => select(target)}
              >
                <span>
                  <small>{personName(content, t.participantId)}</small>
                  <span className="research-original">
                    <MarkedText text={t.text} marks={marks} />
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {texts.length < result.texts.length && (
        <button type="button" onClick={() => setCount(texts.length + shownAnswers)}>
          続きを表示（{texts.length} / {result.texts.length}件）
        </button>
      )}
    </>
  );
}

function NamedViews({
  conditions,
  onConditions,
}: {
  conditions: AggregateConditions;
  onConditions(value: AggregateConditions): void;
}) {
  const { content, select, isSelected } = useResearch();
  return (
    <section className="research-panel" aria-label="名前付き集計">
      <h3>名前付き集計</h3>
      <ul className="research-list is-plain">
        {content.namedViews.map((view) => (
          <li key={view.id}>
            <button
              type="button"
              className="research-item"
              aria-current={isSelected({ kind: 'namedViews', id: view.id }) || undefined}
              onClick={() => {
                if (select({ kind: 'namedViews', id: view.id })) onConditions(conditionsOf(view));
              }}
            >
              <span>
                <strong>{view.label || '（名前なし）'}</strong>
                <small>{filterText(view.filters, content.study.attributes)}</small>
              </span>
            </button>
          </li>
        ))}
      </ul>
      <TextField
        label="今の条件に名前を付けて保存"
        adds
        value=""
        placeholder="名前を入力してEnter"
        edits={(label) => [
          {
            type: 'put',
            collection: 'namedViews',
            item: { id: newId(), label, ...conditionsOf(conditions) },
          },
        ]}
      />
    </section>
  );
}

export function NamedViewDetails({
  id,
  conditions,
}: {
  id: string;
  conditions: AggregateConditions | undefined;
}) {
  const { content, select, prepare, commit, readOnly } = useResearch();
  const [preview, setPreview] = useState<{ of: string; prepared: PreparedResearchEdit }>();
  const [reason, setReason] = useState('');
  const view = content.namedViews.find((v) => v.id === id);
  if (!view) return null;
  const findings = referencesTo(content, 'namedViews', id).length;
  const current = currentConditions(content, conditions);
  const next: NamedView | undefined = current && {
    id,
    label: view.label,
    ...conditionsOf(current),
  };
  const wanted = JSON.stringify(next);
  const same = !next || wanted === JSON.stringify({ id, label: view.label, ...conditionsOf(view) });
  // Other conditions need another preview: what is stored is what the screen shows.
  if (preview && preview.of !== wanted) setPreview(undefined);
  const prepared = preview?.prepared;
  return (
    <>
      <TextField
        label="集計の名前"
        value={view.label}
        edits={(label) => amend('namedViews', id, (v) => ({ ...v, label }))}
      />
      <p className="research-note">この集計を裏付けにする発見: {findings}件</p>
      {!prepared && next && (
        <button
          type="button"
          disabled={readOnly || same}
          onClick={() => {
            const result = prepare([{ type: 'put', collection: 'namedViews', item: next }]);
            if ('reason' in result) setReason(result.reason);
            else {
              setReason('');
              setPreview({ of: wanted, prepared: result });
            }
          }}
        >
          今の条件で更新
        </button>
      )}
      {prepared && (
        <Preview
          action="条件を更新"
          onConfirm={() => {
            const outcome = commit(prepared);
            if (outcome.ok) setPreview(undefined);
            else setReason(outcome.reason);
          }}
          onCancel={() => setPreview(undefined)}
        >
          <p>
            この集計を裏付けにする発見が {findings}件あります。
            {findings > 0 && '確認済みの発見は「要再確認」になります。'}
          </p>
        </Preview>
      )}
      <Reason>{reason}</Reason>
      <EditButton
        edits={[{ type: 'remove', collection: 'namedViews', id }]}
        onDone={() => select(undefined)}
      >
        名前付き集計を削除
      </EditButton>
    </>
  );
}

function ImportExport() {
  const { content, download } = useResearch();
  return (
    <section className="research-panel" aria-label="CSVの取り込みと出力">
      <h3>CSVの取り込みと出力</h3>
      <div className="research-columns is-even">
        <CsvImport
          label="参加者CSV"
          read={parseParticipantsCsv}
          summary={(after) =>
            `参加者 ${after.participants.length - content.participants.length}名を追加します`
          }
        />
        <CsvImport
          label="回答CSV"
          read={parseResponsesCsv}
          summary={(after) => {
            const added = after.responses.slice(content.responses.length);
            return `回答票 ${added.length}件（回答 ${added.reduce((n, r) => n + r.answers.length, 0)}件、除外 ${after.exclusions.length - content.exclusions.length}件）を追加します`;
          }}
        />
      </div>
      {download && (
        <div className="research-row">
          <button
            type="button"
            onClick={() => download('research-participants.csv', participantsCsv(content))}
          >
            参加者CSVを出力
          </button>
          <button
            type="button"
            onClick={() => download('research-responses.csv', responsesCsv(content))}
          >
            回答CSVを出力
          </button>
          <span className="research-note">CSVには根拠・配置・発見・履歴は含まれません</span>
        </div>
      )}
    </section>
  );
}

function CsvImport({
  label,
  read,
  summary,
}: {
  label: string;
  read(
    content: ResearchContent,
    text: string,
    options: { decodeFormulaGuard: boolean },
  ): ResearchEdit[];
  summary(after: ResearchContent): string;
}) {
  const { prepare, commit, readOnly } = useResearch();
  const [own, setOwn] = useState(false);
  const [reason, setReason] = useState('');
  const [ready, setReady] = useState<{ prepared: PreparedResearchEdit; text: string }>();
  const input = useRef<HTMLInputElement>(null);
  const clear = () => {
    setReady(undefined);
    if (input.current) input.current.value = '';
  };
  const choose = async (file: File | undefined) => {
    setReady(undefined);
    setReason('');
    if (!file) return;
    try {
      let text: string;
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      } catch {
        throw new Error('UTF-8のCSVではありません。UTF-8で保存し直してください');
      }
      const prepared = prepare((c) => read(c, text, { decodeFormulaGuard: own }));
      if ('reason' in prepared) throw new Error(prepared.reason);
      setReady({ prepared, text: summary(prepared.after) });
    } catch (error) {
      clear();
      setReason(error instanceof Error ? error.message : String(error));
    }
  };
  return (
    <fieldset className="research-options" disabled={readOnly}>
      <legend>{label}の取り込み</legend>
      <label className="research-check">
        <input
          type="checkbox"
          checked={own}
          disabled={!!ready}
          onChange={(event) => setOwn(event.currentTarget.checked)}
        />
        このEditorが出力したCSV
      </label>
      <label className="research-field">
        <span>{label}のファイル</span>
        <input
          ref={input}
          type="file"
          accept=".csv,text/csv"
          disabled={!!ready}
          onChange={(event) => void choose(event.currentTarget.files?.[0])}
        />
      </label>
      {ready && (
        <Preview
          action="取り込む"
          onConfirm={() => {
            const outcome = commit(ready.prepared);
            if (outcome.ok) clear();
            else setReason(outcome.reason);
          }}
          onCancel={clear}
        >
          <p>{ready.text}</p>
        </Preview>
      )}
      <Reason>{reason}</Reason>
    </fieldset>
  );
}

function Responses() {
  const { content, select, isSelected } = useResearch();
  const [count, setCount] = useState(shownAnswers);
  const sets = new Map(content.questionSets.map((s) => [s.id, s]));
  return (
    <details className="research-panel">
      <summary>回答票の一覧（{content.responses.length}件）</summary>
      <ul className="research-list is-plain">
        {content.responses.slice(0, count).map((r) => (
          <li key={r.id}>
            <button
              type="button"
              className="research-item"
              aria-current={isSelected({ kind: 'responses', id: r.id }) || undefined}
              onClick={() => select({ kind: 'responses', id: r.id })}
            >
              <span>
                <strong>{r.key}</strong>
                <small>
                  {personName(content, r.participantId)}・{sets.get(r.questionSetId)?.label}・回答{' '}
                  {r.answers.length}件
                </small>
              </span>
            </button>
          </li>
        ))}
      </ul>
      {count < content.responses.length && (
        <button type="button" onClick={() => setCount(count + shownAnswers)}>
          続きを表示
        </button>
      )}
    </details>
  );
}

export function ResponseDetails({ id }: { id: string }) {
  const { content, select } = useResearch();
  const response = content.responses.find((r) => r.id === id);
  const set = content.questionSets.find((s) => s.id === response?.questionSetId);
  if (!response || !set) return null;
  return (
    <>
      <h3>回答票 {response.key}</h3>
      <p className="research-note">
        {personName(content, response.participantId)}・{set.label}
      </p>
      <ul className="research-list is-plain">
        {response.answers.map((a) => (
          <li key={a.questionId}>
            <button
              type="button"
              className="research-item"
              onClick={() => select({ kind: 'answer', id: a.questionId, parentId: id })}
            >
              <span>
                <small>{set.questions.find((q) => q.id === a.questionId)!.text}</small>
                <AnswerText responseId={id} questionId={a.questionId} />
              </span>
            </button>
          </li>
        ))}
      </ul>
      <EditButton
        edits={[{ type: 'remove', collection: 'responses', id }]}
        onDone={() => select(undefined)}
      >
        回答票を削除
      </EditButton>
      <p className="research-note">値の訂正は、回答票を削除してから正しいCSVを取り込み直します。</p>
    </>
  );
}
function AnswerText({ responseId, questionId }: { responseId: string; questionId: string }) {
  const { content } = useResearch();
  const response = content.responses.find((r) => r.id === responseId)!;
  const question = content.questionSets
    .find((s) => s.id === response.questionSetId)!
    .questions.find((q) => q.id === questionId)!;
  const answer = response.answers.find((a) => a.questionId === questionId)!;
  const excluded = content.exclusions.some(
    (e) => e.responseId === responseId && e.questionId === questionId,
  );
  const text =
    answer.value === undefined
      ? `欠損（${missingReasons[answer.missing]}）`
      : question.options
        ? [answer.value]
            .flat()
            .map((v) => question.options!.find((o) => o.id === v)?.label ?? String(v))
            .join('・')
        : `${String(answer.value)}${question.range?.unit ?? ''}`;
  return (
    <span className="research-original">
      {text}
      {excluded && '（除外）'}
    </span>
  );
}

export function AnswerDetails({
  responseId,
  questionId,
}: {
  responseId: string;
  questionId: string;
}) {
  const { content, select, readOnly } = useResearch();
  const { reason, apply } = useEdit();
  const response = content.responses.find((r) => r.id === responseId);
  const question = content.questionSets
    .find((s) => s.id === response?.questionSetId)
    ?.questions.find((q) => q.id === questionId);
  const answer = response?.answers.find((a) => a.questionId === questionId);
  if (!response || !question || !answer) return null;
  const exclusion = content.exclusions.find(
    (e) => e.responseId === responseId && e.questionId === questionId,
  );
  const quoted = content.evidence.filter(
    ({ source }) =>
      source.kind === 'answer' &&
      source.responseId === responseId &&
      source.questionId === questionId,
  );
  const text = question.type === 'text' && typeof answer.value === 'string' ? answer.value : '';
  return (
    <>
      <h3>{question.text}</h3>
      <p className="research-note">
        {personName(content, response.participantId)}・回答票 {response.key}
      </p>
      {text && !exclusion ? (
        <RangePicker key={`${responseId} ${questionId}`} label="回答の原文" text={text}>
          {(range, clear) => (
            <>
              <button
                type="button"
                className="research-primary"
                disabled={readOnly || !range}
                onClick={() => {
                  if (!range) return;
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
                          source: {
                            kind: 'answer',
                            responseId,
                            questionId,
                            ...range,
                            quote: text.slice(range.start, range.end),
                          },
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
      ) : (
        <p>
          <AnswerText responseId={responseId} questionId={questionId} />
        </p>
      )}
      {quoted.map((e) => (
        <EvidenceCard key={e.id} id={e.id} />
      ))}
      {exclusion ? (
        <section className="research-options" aria-label="回答の除外">
          <Owned by={{ kind: 'exclusions', id: exclusion.id }}>
            <TextField
              label="除外した理由"
              value={exclusion.reason}
              edits={(value) => amend('exclusions', exclusion.id, (x) => ({ ...x, reason: value }))}
            />
          </Owned>
          <EditButton edits={[{ type: 'remove', collection: 'exclusions', id: exclusion.id }]}>
            除外を解除
          </EditButton>
        </section>
      ) : (
        <Owned
          by={(c) =>
            !c.exclusions.some((x) => x.responseId === responseId && x.questionId === questionId)
          }
        >
          <Form
            label="回答の除外"
            action="集計から除外"
            fields={[{ name: 'reason', label: '除外する理由' }]}
            edits={({ reason: value }) => [
              {
                type: 'put',
                collection: 'exclusions',
                item: { id: newId(), responseId, questionId, reason: value! },
              },
            ]}
          />
        </Owned>
      )}
      <button
        type="button"
        className="research-link"
        onClick={() => select({ kind: 'responses', id: responseId })}
      >
        回答票の全体を見る
      </button>
    </>
  );
}
