import { amend, newId, population } from '@editor-platform/research-core';
import type { Persona, PersonaClaimKind } from '@editor-platform/research-core';
import { useResearch } from '../context';
import {
  Choice,
  EditButton,
  FilterEditor,
  Reason,
  Tag,
  TextField,
  filterText,
  useEdit,
} from '../fields';
import { Form } from '../form';
import { claimKinds } from '../labels';
import { EvidencePicker, useTrace } from '../trace';

const kinds = Object.keys(claimKinds) as PersonaClaimKind[];

/** Marks evidence of people whom the persona's conditions do not describe. */
function useSegment(persona: Persona | undefined) {
  const { content } = useResearch();
  const { evidence } = useTrace();
  const people = new Set(population(content, persona?.criteria ?? []).map((p) => p.id));
  return {
    size: people.size,
    noteOf: (id: string) => {
      const from = evidence(id)?.participantId;
      return from !== undefined && !people.has(from) ? 'セグメント外' : undefined;
    },
  };
}

export function PersonaView() {
  const { content, shown, show, select, isSelected, readOnly } = useResearch();
  const { reason, apply } = useEdit();
  const add = useEdit();
  const persona = content.personas.find((p) => p.id === shown.persona) ?? content.personas[0];
  const segment = useSegment(persona);
  return (
    <>
      <section className="research-panel research-row" aria-label="ペルソナの選択">
        {content.personas.length > 0 && (
          <label className="research-pick">
            <span>ペルソナ</span>
            <select
              value={persona?.id}
              onChange={(event) => {
                if (show({ persona: event.currentTarget.value })) select(undefined);
              }}
            >
              {content.personas.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name || '（名前なし）'}
                </option>
              ))}
            </select>
          </label>
        )}
        <details>
          <summary>ペルソナを追加</summary>
          <Form
            label="ペルソナの追加"
            action="ペルソナを追加"
            fields={[{ name: 'name', label: '名前' }]}
            edits={({ name }) => [
              {
                type: 'put',
                collection: 'personas',
                item: { id: newId(), name: name!, criteria: [], claims: [], limitations: '' },
              },
            ]}
            onDone={({ after }) => show({ persona: after.personas.at(-1)!.id })}
          />
        </details>
      </section>
      {!persona && <p className="research-panel research-note">ペルソナはまだありません</p>}
      {persona && (
        <>
          <section
            className="research-panel"
            aria-label="ペルソナ"
            key={persona.id}
            data-shown={`persona ${persona.id}`}
          >
            <p className="research-tags">
              <Tag tone="warn">仮説ペルソナ</Tag>
              <Tag>{`該当 ${segment.size}名 / 参加者 ${content.participants.length}名`}</Tag>
            </p>
            <TextField
              label="名前"
              value={persona.name}
              edits={(name) => amend('personas', persona.id, (p) => ({ ...p, name }))}
            />
            <details>
              <summary>
                セグメント条件: {filterText(persona.criteria, content.study.attributes)}
              </summary>
              <FilterEditor
                label="条件に合う参加者"
                value={persona.criteria}
                disabled={readOnly}
                onChange={(criteria) =>
                  apply(amend('personas', persona.id, (p) => ({ ...p, criteria })))
                }
              />
              <Reason>{reason}</Reason>
            </details>
          </section>
          <div className="research-columns is-even">
            {kinds.map((kind) => (
              <section key={kind} className="research-panel" aria-label={claimKinds[kind]}>
                <header className="research-row">
                  <h3>{claimKinds[kind]}</h3>
                  <button
                    type="button"
                    disabled={readOnly}
                    aria-label={`${claimKinds[kind]}を追加`}
                    onClick={() => {
                      const claim = { id: newId(), kind, text: '新しい項目', evidenceIds: [] };
                      add.apply(
                        amend('personas', persona.id, (p) => ({
                          ...p,
                          claims: [...p.claims, claim],
                        })),
                        () => select({ kind: 'claim', id: claim.id, parentId: persona.id }),
                      );
                    }}
                  >
                    ＋ 追加
                  </button>
                </header>
                <ul className="research-list is-plain">
                  {persona.claims
                    .filter((c) => c.kind === kind)
                    .map((c) => {
                      const target = { kind: 'claim', id: c.id, parentId: persona.id } as const;
                      const outside = c.evidenceIds.filter((e) => segment.noteOf(e)).length;
                      return (
                        <li key={c.id}>
                          <button
                            type="button"
                            className="research-item"
                            aria-current={isSelected(target) || undefined}
                            onClick={() => select(target)}
                          >
                            <span>
                              <strong>{c.text || '（未入力）'}</strong>
                              <small>
                                根拠 {c.evidenceIds.length}件
                                {outside > 0 && `（セグメント外 ${outside}件）`}
                              </small>
                            </span>
                          </button>
                        </li>
                      );
                    })}
                </ul>
                {!persona.claims.some((c) => c.kind === kind) && (
                  <p className="research-note">記載なし</p>
                )}
              </section>
            ))}
            <section
              className="research-panel"
              aria-label="限界"
              data-shown={`persona ${persona.id}`}
            >
              <TextField
                key={persona.id}
                label="限界（このペルソナで言えないこと）"
                multiline
                value={persona.limitations}
                edits={(limitations) =>
                  amend('personas', persona.id, (p) => ({ ...p, limitations }))
                }
              />
            </section>
          </div>
          <Reason>{add.reason}</Reason>
          <EditButton
            edits={[{ type: 'remove', collection: 'personas', id: persona.id }]}
            onDone={() => {
              show({ persona: undefined });
              select(undefined);
            }}
          >
            ペルソナを削除
          </EditButton>
        </>
      )}
    </>
  );
}

export function ClaimDetails({ personaId, id }: { personaId: string; id: string }) {
  const { content, select } = useResearch();
  const persona = content.personas.find((p) => p.id === personaId);
  const { noteOf } = useSegment(persona);
  const claim = persona?.claims.find((c) => c.id === id);
  if (!persona || !claim) return null;
  const put = (next: Partial<Persona['claims'][number]>) =>
    amend('personas', personaId, (p) => ({
      ...p,
      claims: p.claims.map((c) => (c.id === id ? { ...c, ...next } : c)),
    }));
  return (
    <>
      <TextField label="内容" multiline value={claim.text} edits={(text) => put({ text })} />
      <Choice
        label="種類"
        value={claim.kind}
        options={Object.entries(claimKinds)}
        edits={(kind) => put({ kind: kind as PersonaClaimKind })}
      />
      <EvidencePicker
        label="根拠"
        value={claim.evidenceIds}
        noteOf={noteOf}
        edits={(evidenceIds) => put({ evidenceIds })}
      />
      <EditButton
        edits={amend('personas', personaId, (p) => ({
          ...p,
          claims: p.claims.filter((c) => c.id !== id),
        }))}
        onDone={() => select(undefined)}
      >
        項目を削除
      </EditButton>
    </>
  );
}
