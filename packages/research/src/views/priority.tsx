import {
  actionsCsv,
  amend,
  newId,
  prioritizedActions,
  findingStates,
} from '@editor-platform/research-core';
import type { Action, Measure, Rating } from '@editor-platform/research-core';
import { useMemo } from 'react';
import { Owned, useResearch } from '../context';
import { Checks, Choice, EditButton, Reason, Tag, TextField, readNumber, useEdit } from '../fields';
import { actionStates, confidences } from '../labels';
import { FindingTrace, useTrace } from '../trace';

const ratings: readonly Rating[] = [1, 2, 3, 4, 5];
const ratingOptions: [string, string][] = [
  ['', '未評価'],
  ...ratings.map((n): [string, string] => [String(n), String(n)]),
];

export function PriorityView() {
  const { content, select, isSelected, download, readOnly } = useResearch();
  const { reason, apply } = useEdit();
  const { rated, unrated } = useMemo(() => prioritizedActions(content), [content]);
  const number = new Map(content.actions.map((a, i) => [a.id, i + 1]));
  const pin = (a: Action) => (
    <button
      key={a.id}
      type="button"
      className="research-pin"
      aria-label={`施策${number.get(a.id)} ${a.title}`}
      title={a.title}
      aria-current={isSelected({ kind: 'actions', id: a.id }) || undefined}
      onClick={() => select({ kind: 'actions', id: a.id })}
    >
      {number.get(a.id)}
    </button>
  );
  return (
    <>
      <section className="research-panel" aria-label="影響と工数の図">
        <h3>影響 × 工数</h3>
        <div className="research-plot">
          <span className="research-axis is-impact">影響 大 ↑</span>
          <table>
            <tbody>
              {[...ratings].reverse().map((impact) => (
                <tr key={impact}>
                  <th scope="row" aria-label={`影響 ${impact}`}>
                    {impact}
                  </th>
                  {ratings.map((effort) => (
                    <td
                      key={effort}
                      className={
                        impact >= 4 && effort <= 2
                          ? 'is-first'
                          : impact <= 2 && effort >= 4
                            ? 'is-later'
                            : undefined
                      }
                    >
                      {rated.filter((a) => a.impact === impact && a.effort === effort).map(pin)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td />
                {ratings.map((effort) => (
                  <th key={effort} scope="col" aria-label={`工数 ${effort}`}>
                    {effort}
                  </th>
                ))}
              </tr>
            </tfoot>
          </table>
          <span className="research-axis is-effort">工数 大 →</span>
        </div>
        <p className="research-note">
          影響・工数は人が付けた 1〜5 の評価です。合成した点数は計算しません。
        </p>
      </section>
      <section className="research-panel" aria-label="施策一覧">
        <header className="research-row">
          <h3>
            施策 <small>{content.actions.length}件</small>
          </h3>
          <button
            type="button"
            disabled={readOnly}
            onClick={() => {
              const id = newId();
              apply(
                [
                  {
                    type: 'put',
                    collection: 'actions',
                    item: {
                      id,
                      title: '新しい施策',
                      findingIds: [],
                      confidence: 'unknown',
                      rationale: '',
                      state: 'idea',
                      measures: [],
                    },
                  },
                ],
                () => select({ kind: 'actions', id }),
              );
            }}
          >
            ＋ 施策を追加
          </button>
          {download && (
            <>
              <button
                type="button"
                onClick={() => download('research-actions.csv', actionsCsv(content))}
              >
                施策CSV
              </button>
              <span className="research-note">CSVには根拠・配置・発見・履歴は含まれません</span>
            </>
          )}
        </header>
        <Reason>{reason}</Reason>
        <div className="research-scroll" tabIndex={0} role="group" aria-label="施策の表">
          <table>
            <thead>
              <tr>
                {[
                  '施策',
                  '影響',
                  '工数',
                  '確信度',
                  '状態',
                  '発見と根拠',
                  '指標（基準値 → 目標）',
                ].map((label) => (
                  <th key={label} scope="col">
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rated.map((a) => (
                <ActionRow key={a.id} action={a} number={number.get(a.id)!} />
              ))}
              {unrated.length > 0 && (
                <tr>
                  <th colSpan={7} scope="rowgroup" className="research-divider">
                    未評価（影響か工数がまだない施策）
                  </th>
                </tr>
              )}
              {unrated.map((a) => (
                <ActionRow key={a.id} action={a} number={number.get(a.id)!} />
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
const measureText = (m: Measure) =>
  `${m.name}: ${m.baseline ? `${m.baseline.value}${m.unit}（${m.baseline.basis === 'measured' ? '実測' : '推定'}）` : '未測定'} → ${m.target === undefined ? '未設定' : `${m.target}${m.unit}`}`;

function ActionRow({ action, number }: { action: Action; number: number }) {
  const { content, select, isSelected } = useResearch();
  const { findings } = useTrace();
  const linked = content.findings.filter((f) => action.findingIds.includes(f.id));
  const evidence = new Set(linked.flatMap((f) => [...f.supportIds, ...f.counterIds])).size;
  return (
    <tr>
      <th scope="row">
        <button
          type="button"
          className="research-link"
          aria-current={isSelected({ kind: 'actions', id: action.id }) || undefined}
          onClick={() => select({ kind: 'actions', id: action.id })}
        >
          {`${number}. ${action.title || '（名前なし）'}`}
        </button>
      </th>
      <td>{action.impact ?? '—'}</td>
      <td>{action.effort ?? '—'}</td>
      <td>{confidences[action.confidence]}</td>
      <td>{actionStates[action.state]}</td>
      <td>
        発見 {linked.length}件・根拠 {evidence}件
        {linked.map((f) => {
          const { state } = findings.status(f);
          return (
            <Tag key={f.id} tone={state}>
              {findingStates[state]}
            </Tag>
          );
        })}
      </td>
      <td>
        {action.measures.map((m) => (
          <div key={m.id}>{measureText(m)}</div>
        ))}
        {!action.measures.length && '—'}
      </td>
    </tr>
  );
}

export function ActionDetails({ id }: { id: string }) {
  const { content, select } = useResearch();
  const action = content.actions.find((a) => a.id === id);
  if (!action) return null;
  const put = (next: Partial<Action>) => amend('actions', id, (a) => ({ ...a, ...next }));
  const rate = (key: 'impact' | 'effort') => (value: string) =>
    amend('actions', id, (a) => {
      const next = { ...a };
      if (value) next[key] = Number(value) as Rating;
      else delete next[key];
      return next;
    });
  const changeMeasure = (measureId: string, change: (measure: Measure) => Measure) =>
    amend('actions', id, (a) => ({
      ...a,
      measures: a.measures.map((m) => (m.id === measureId ? change(m) : m)),
    }));
  return (
    <>
      <TextField label="施策の名前" value={action.title} edits={(title) => put({ title })} />
      <div className="research-pair">
        <Choice
          label="影響（1〜5）"
          value={String(action.impact ?? '')}
          options={ratingOptions}
          edits={rate('impact')}
        />
        <Choice
          label="工数（1〜5）"
          value={String(action.effort ?? '')}
          options={ratingOptions}
          edits={rate('effort')}
        />
        <Choice
          label="確信度"
          value={action.confidence}
          options={Object.entries(confidences)}
          edits={(value) => put({ confidence: value as Action['confidence'] })}
        />
        <Choice
          label="状態"
          value={action.state}
          options={Object.entries(actionStates)}
          edits={(value) => put({ state: value as Action['state'] })}
        />
      </div>
      <TextField
        label="理由"
        multiline
        value={action.rationale}
        edits={(rationale) => put({ rationale })}
      />
      <Checks
        label="つなぐ発見"
        options={content.findings.map((f) => [f.id, f.statement || '（文が未入力）'])}
        value={action.findingIds}
        empty="発見はまだありません"
        edits={(findingIds) => put({ findingIds })}
      />
      <section className="research-options" aria-label="指標">
        <h4>指標</h4>
        {action.measures.map((m, i) => (
          <Owned key={m.id} by={{ kind: 'measure', id: m.id, parentId: id }}>
            <fieldset className="research-options">
              <legend>指標 {i + 1}</legend>
              <div className="research-pair">
                <TextField
                  label="指標の名前"
                  value={m.name}
                  edits={(name) => changeMeasure(m.id, (x) => ({ ...x, name }))}
                />
                <TextField
                  label="単位"
                  value={m.unit}
                  edits={(unit) => changeMeasure(m.id, (x) => ({ ...x, unit }))}
                />
                <TextField
                  label="基準値"
                  numeric
                  value={m.baseline ? String(m.baseline.value) : ''}
                  edits={(text) => {
                    const value = readNumber('基準値', text);
                    if (typeof value === 'object') return value;
                    return changeMeasure(m.id, ({ baseline, ...x }) =>
                      value === undefined
                        ? x
                        : { ...x, baseline: { value, basis: baseline?.basis ?? 'estimated' } },
                    );
                  }}
                />
                {m.baseline && (
                  <Choice
                    label="基準値の種類"
                    value={m.baseline.basis}
                    options={[
                      ['measured', '実測'],
                      ['estimated', '推定'],
                    ]}
                    edits={(basis) =>
                      changeMeasure(m.id, (x) => ({
                        ...x,
                        baseline: { ...x.baseline!, basis: basis as 'measured' | 'estimated' },
                      }))
                    }
                  />
                )}
                <TextField
                  label="目標"
                  numeric
                  value={m.target === undefined ? '' : String(m.target)}
                  edits={(text) => {
                    const value = readNumber('目標', text);
                    if (typeof value === 'object') return value;
                    return changeMeasure(m.id, ({ target: _, ...x }) =>
                      value === undefined ? x : { ...x, target: value },
                    );
                  }}
                />
              </div>
              <EditButton
                edits={amend('actions', id, (a) => ({
                  ...a,
                  measures: a.measures.filter((x) => x.id !== m.id),
                }))}
              >
                指標 {i + 1} を削除
              </EditButton>
            </fieldset>
          </Owned>
        ))}
        <TextField
          label="指標を追加"
          adds
          value=""
          placeholder="指標の名前を入力してEnter"
          edits={(name) =>
            amend('actions', id, (a) => ({
              ...a,
              measures: [...a.measures, { id: newId(), name, unit: '' }],
            }))
          }
        />
      </section>
      <section aria-label="根拠をたどる">
        <h4>根拠をたどる</h4>
        {action.findingIds.map((f) => (
          <FindingTrace key={f} id={f} />
        ))}
        {!action.findingIds.length && (
          <p className="research-note">発見につなぐと、根拠と原文までたどれます</p>
        )}
      </section>
      <EditButton
        edits={[{ type: 'remove', collection: 'actions', id }]}
        onDone={() => select(undefined)}
      >
        施策を削除
      </EditButton>
    </>
  );
}
