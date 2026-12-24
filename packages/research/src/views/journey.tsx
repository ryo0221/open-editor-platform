import { amend, newId, removeStage } from '@editor-platform/research-core';
import type { Journey, JourneyEntry, JourneyLane } from '@editor-platform/research-core';
import { Owned, useResearch } from '../context';
import { Choice, EditButton, MoveButtons, Reason, Tag, TextField, moved, useEdit } from '../fields';
import { Form } from '../form';
import { emotions, entryBases, lanes } from '../labels';
import { EvidencePicker } from '../trace';

const laneIds = Object.keys(lanes) as JourneyLane[];
const changeStage = (journeyId: string, id: string, next: Partial<Journey['stages'][number]>) =>
  amend('journeys', journeyId, (j) => ({
    ...j,
    stages: j.stages.map((s) => (s.id === id ? { ...s, ...next } : s)),
  }));
const newEntry = (stageId: string, lane: JourneyLane): JourneyEntry => ({
  id: newId(),
  stageId,
  lane,
  text: '新しい項目',
  // Without evidence an entry can only be an assumption, and says so.
  note: '根拠はまだありません',
  ...(lane === 'emotion' ? { emotion: 0 as const } : {}),
  basis: 'inferred',
  evidenceIds: [],
});

export function JourneyView() {
  const { content, shown, show, select } = useResearch();
  const journey = content.journeys.find((j) => j.id === shown.journey) ?? content.journeys[0];
  return (
    <>
      <section className="research-panel" aria-label="ジャーニーの選択">
        <div className="research-row">
          {content.journeys.length > 0 && (
            <label className="research-pick">
              <span>ジャーニー</span>
              <select
                value={journey?.id}
                onChange={(event) => {
                  if (show({ journey: event.currentTarget.value })) select(undefined);
                }}
              >
                {content.journeys.map((j) => (
                  <option key={j.id} value={j.id}>
                    {j.label || '（名前なし）'}
                  </option>
                ))}
              </select>
            </label>
          )}
          <details>
            <summary>ジャーニーを追加</summary>
            <Form
              label="ジャーニーの追加"
              action="ジャーニーを追加"
              fields={[{ name: 'label', label: '名前' }]}
              edits={({ label }) => [
                {
                  type: 'put',
                  collection: 'journeys',
                  item: {
                    id: newId(),
                    label: label!,
                    stages: [{ id: newId(), label: '最初のステージ' }],
                    entries: [],
                  },
                },
              ]}
              onDone={({ after }) => show({ journey: after.journeys.at(-1)!.id })}
            />
          </details>
        </div>
        {journey && (
          <Owned by={{ kind: 'journeys', id: journey.id }} shows={{ journey: journey.id }}>
            <JourneySettings journey={journey} />
          </Owned>
        )}
      </section>
      {journey ? (
        <Owned by={{ kind: 'journeys', id: journey.id }} shows={{ journey: journey.id }}>
          <JourneyMap key={journey.id} journey={journey} />
        </Owned>
      ) : (
        <p className="research-panel research-note">ジャーニーはまだありません</p>
      )}
    </>
  );
}

function JourneySettings({ journey }: { journey: Journey }) {
  const { content, show, select } = useResearch();
  return (
    <div className="research-conditions">
      <TextField
        key={journey.id}
        label="ジャーニーの名前"
        value={journey.label}
        edits={(label) => amend('journeys', journey.id, (j) => ({ ...j, label }))}
      />
      <Choice
        label="対象のペルソナ"
        value={journey.personaId ?? ''}
        options={[['', 'なし'], ...content.personas.map((p) => [p.id, p.name] as const)]}
        edits={(personaId) =>
          amend('journeys', journey.id, ({ personaId: _, ...j }) =>
            personaId ? { ...j, personaId } : j,
          )
        }
      />
      <EditButton
        edits={[{ type: 'remove', collection: 'journeys', id: journey.id }]}
        onDone={() => {
          show({ journey: undefined });
          select(undefined);
        }}
      >
        ジャーニーを削除
      </EditButton>
    </div>
  );
}

function JourneyMap({ journey }: { journey: Journey }) {
  const { isSelected, select } = useResearch();
  return (
    <section className="research-panel" aria-label="ジャーニーマップ">
      <div className="research-scroll" tabIndex={0} role="group" aria-label="ジャーニーの表">
        <table className="research-journey">
          <thead>
            <tr>
              <th scope="col">観点</th>
              {journey.stages.map((stage, i) => (
                <th key={stage.id} scope="col">
                  <button
                    type="button"
                    className="research-title"
                    aria-current={
                      isSelected({ kind: 'stage', id: stage.id, parentId: journey.id }) || undefined
                    }
                    onClick={() => select({ kind: 'stage', id: stage.id, parentId: journey.id })}
                  >
                    {`${i + 1}. ${stage.label || '（名前なし）'}`}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {laneIds.map((lane) => (
              <tr key={lane}>
                <th scope="row">{lanes[lane]}</th>
                {journey.stages.map((stage) => (
                  <td key={stage.id}>
                    <LaneCell journey={journey} stageId={stage.id} lane={lane} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <TextField
        label="ステージを追加"
        adds
        value=""
        placeholder="ステージの名前を入力してEnter"
        edits={(label) =>
          amend('journeys', journey.id, (j) => ({
            ...j,
            stages: [...j.stages, { id: newId(), label }],
          }))
        }
      />
      <p className="research-note">
        「記載なし」はこの地図にまだ書いていないことです。マトリクスの「未観測」とは違います。
      </p>
    </section>
  );
}
function LaneCell({
  journey,
  stageId,
  lane,
}: {
  journey: Journey;
  stageId: string;
  lane: JourneyLane;
}) {
  const { isSelected, select, readOnly } = useResearch();
  const { reason, apply } = useEdit();
  const entries = journey.entries.filter((e) => e.stageId === stageId && e.lane === lane);
  const stage = journey.stages.find((s) => s.id === stageId)!.label;
  return (
    <div className={`research-lane is-${lane}`}>
      {entries.map((e) => (
        <button
          key={e.id}
          type="button"
          className="research-entry"
          aria-current={isSelected({ kind: 'entry', id: e.id, parentId: journey.id }) || undefined}
          onClick={() => select({ kind: 'entry', id: e.id, parentId: journey.id })}
        >
          {e.emotion !== undefined && <strong>{emotions[String(e.emotion)]}</strong>}
          <span>{e.text || '（未入力）'}</span>
          <span className="research-tags">
            <Tag tone={e.basis === 'inferred' ? 'warn' : undefined}>{entryBases[e.basis]}</Tag>
            <Tag>{`根拠 ${e.evidenceIds.length}件`}</Tag>
          </span>
        </button>
      ))}
      {!entries.length && <span className="research-note">記載なし</span>}
      <button
        type="button"
        className="research-add"
        disabled={readOnly}
        aria-label={`${stage}の${lanes[lane]}に項目を追加`}
        onClick={() => {
          const entry = newEntry(stageId, lane);
          apply(
            amend('journeys', journey.id, (j) => ({ ...j, entries: [...j.entries, entry] })),
            () => select({ kind: 'entry', id: entry.id, parentId: journey.id }),
          );
        }}
      >
        ＋
      </button>
      <Reason>{reason}</Reason>
    </div>
  );
}

export function StageDetails({ journeyId, id }: { journeyId: string; id: string }) {
  const { content, select } = useResearch();
  const journey = content.journeys.find((j) => j.id === journeyId);
  const index = journey?.stages.findIndex((s) => s.id === id) ?? -1;
  if (!journey || index < 0) return null;
  const count = journey.entries.filter((e) => e.stageId === id).length;
  return (
    <>
      <TextField
        label="ステージの名前"
        value={journey.stages[index]!.label}
        edits={(label) => changeStage(journeyId, id, { label })}
      />
      <div className="research-row">
        <span>並び順</span>
        <MoveButtons
          name="ステージ"
          index={index}
          count={journey.stages.length}
          sideways
          edits={(to) =>
            amend('journeys', journeyId, (j) => ({ ...j, stages: moved(j.stages, index, to) }))
          }
        />
      </div>
      <EditButton
        edits={amend('journeys', journeyId, (j) => removeStage(j, id))}
        onDone={() => select(undefined)}
      >
        ステージを削除（項目{count}件も削除）
      </EditButton>
    </>
  );
}

export function EntryDetails({ journeyId, id }: { journeyId: string; id: string }) {
  const { content, select } = useResearch();
  const journey = content.journeys.find((j) => j.id === journeyId);
  const entry = journey?.entries.find((e) => e.id === id);
  if (!journey || !entry) return null;
  const change = (next: (entry: JourneyEntry) => JourneyEntry) =>
    amend('journeys', journeyId, (j) => ({
      ...j,
      entries: j.entries.map((e) => (e.id === id ? next(e) : e)),
    }));
  const put = (next: Partial<JourneyEntry>) => change((e) => ({ ...e, ...next }));
  return (
    <>
      <TextField label="内容" multiline value={entry.text} edits={(text) => put({ text })} />
      <Choice
        label="ステージ"
        value={entry.stageId}
        options={journey.stages.map((s) => [s.id, s.label || '（名前なし）'])}
        edits={(stageId) => put({ stageId })}
      />
      <Choice
        label="観点"
        value={entry.lane}
        options={Object.entries(lanes)}
        edits={(value) =>
          change(({ emotion = 0, ...e }) => {
            const lane = value as JourneyLane;
            return lane === 'emotion' ? { ...e, lane, emotion } : { ...e, lane };
          })
        }
      />
      {entry.emotion !== undefined && (
        <Choice
          label="感情の値"
          value={String(entry.emotion)}
          options={['2', '1', '0', '-1', '-2'].map((v) => [v, emotions[v]!])}
          edits={(value) => put({ emotion: Number(value) as JourneyEntry['emotion'] })}
        />
      )}
      <Choice
        label="根拠の種類"
        value={entry.basis}
        options={Object.entries(entryBases)}
        edits={(basis) => put({ basis: basis as JourneyEntry['basis'] })}
      />
      <TextField
        label={entry.basis === 'inferred' ? '推定の理由' : 'メモ'}
        multiline
        value={entry.note}
        edits={(note) => put({ note })}
      />
      <EvidencePicker
        label="根拠"
        value={entry.evidenceIds}
        edits={(evidenceIds) => put({ evidenceIds })}
      />
      <EditButton
        edits={amend('journeys', journeyId, (j) => ({
          ...j,
          entries: j.entries.filter((e) => e.id !== id),
        }))}
        onDone={() => select(undefined)}
      >
        項目を削除
      </EditButton>
    </>
  );
}
