import { useEffect, useMemo, useRef, useState } from 'react';
import {
  GraphSurface,
  isGraphPresentationIntent,
  type GraphBinding,
  type GraphProjection,
} from '@editor-platform/structured-graph';
import {
  gateSummaries,
  GATE_TIMING_LABEL,
  owdElementKey,
  owdElementKinds,
  owdElements,
  owdIdTaken,
  parseOwdElementKey,
  validOwdId,
  owdRenamedPresentation,
  workflowDefinitionCommand,
  workflowDefinitionDiagnostics,
  workflowDefinitionDiff,
  owdElements as elementsOf,
  owdVisibleNodes,
  owdFlowView,
  owdIntentsFromGraph,
  owdFlowViewAfterEdit,
  owdFlowViewWithFilter,
  owdReconcileFlowView,
  type OwdFlowView,
  OWD_NO_FILTER,
  OWD_PHASES_ONLY,
  type OwdFlowFilter,
  type OwdFlowKind,
  type OwdDefinition,
  type OwdElementKind,
  type OwdElementRef,
  type OwdRecord,
  type WorkflowDefinitionCheck,
  type WorkflowDefinitionIntent,
} from '../model';
import {
  kindLabels,
  sameRef,
  useWorkflow,
  WorkflowContext,
  type WorkflowMindmapConnection,
  type WorkflowViewContext,
} from './context';
import { WorkflowMindmap } from './mindmap';
import { ProposalPanel, type WorkflowDefinitionProposal } from './proposal';
import { TextField } from './fields';
import { WorkflowLists } from './lists';
import { WorkflowMatrices } from './matrix';
import './styles.css';

export interface WorkflowDefinitionSurfaceProps {
  /**
   * The Host's binding of its OWD JSON (`createOwdGraphAdapter`). Every view reads the definition
   * through it and edits through its `execute`, so all edits share the Host's one Undo.
   */
  binding: GraphBinding<OwdDefinition>;
  /** Changes whenever the Host's source or sidecar changes, so the views read again. */
  revision: string;
  /** The Host's OWD check, shown as diagnostics. Without it the Surface says it is not checked. */
  check?: WorkflowDefinitionCheck;
  /** The version the draft started from; shows the changes tab. */
  baseline?: OwdDefinition;
  /** The view shown first (the flow by default). */
  initialTab?: WorkflowDefinitionTab;
  /** The Host's Mind Map: its branches and link requests; shows the Mind Map tab. */
  mindmap?: WorkflowMindmapConnection;
  /** An edit proposed from outside, shown for preview, apply or reject. */
  proposal?: WorkflowDefinitionProposal;
  /** The person applied (through the Host's `execute`) or rejected the proposal. */
  onProposal?(decision: 'applied' | 'rejected'): void;
  /**
   * The flow view's filter when it opens (the phase order alone by default). The filter is view
   * state: it is not saved and never changes the definition.
   */
  initialFlowFilter?: OwdFlowFilter;
}
const flowKindLabels: Record<OwdFlowKind, string> = {
  phase: '工程',
  deliverable: '成果物',
  acceptance: '達成条件',
  role: '役割',
};
/**
 * The flow opens no smaller than this, so node names stay readable: a long definition opens on
 * its first phases and the rest is reached by scrolling; 全体を表示 still shows everything.
 */
const owdFlowReadableZoom = 0.8;
/** The flow view's filter band: kinds, a phase, the selected node's neighbours and text. */
function FlowFilterBand({
  filter,
  onChange,
  total,
  shown,
}: {
  filter: OwdFlowFilter;
  onChange: (f: OwdFlowFilter) => void;
  total: number;
  shown: number;
}) {
  const { definition } = useWorkflow();
  return (
    <div className="ep-wd-filter" role="group" aria-label="Flow filter">
      {(['phase', 'deliverable', 'acceptance', 'role'] as const).map((k) => (
        <label key={k}>
          <input
            type="checkbox"
            checked={filter.kinds[k]}
            onChange={(e) =>
              onChange({ ...filter, kinds: { ...filter.kinds, [k]: e.target.checked } })
            }
          />{' '}
          {flowKindLabels[k]}
        </label>
      ))}
      <label>
        工程で絞る{' '}
        <select
          value={
            elementsOf(definition, 'phase').some((p) => p.id === filter.phase) ? filter.phase : ''
          }
          onChange={(e) => onChange({ ...filter, phase: e.target.value })}
        >
          <option value="">すべての工程</option>
          {elementsOf(definition, 'phase').map((p) => (
            <option key={String(p.id)} value={String(p.id)}>
              {typeof p.name === 'string' && p.name ? p.name : String(p.id)}
            </option>
          ))}
        </select>
      </label>
      <label>
        <input
          type="checkbox"
          checked={filter.around}
          onChange={(e) => onChange({ ...filter, around: e.target.checked })}
        />{' '}
        選んだノードとつながるノードだけ
      </label>
      <label>
        文字で探す{' '}
        <input
          type="search"
          value={filter.text}
          onChange={(e) => onChange({ ...filter, text: e.target.value })}
        />
      </label>
      <output aria-label="Shown nodes">
        {total} 個のうち {shown} 個を表示
      </output>
      <button type="button" onClick={() => onChange(OWD_NO_FILTER)}>
        絞り込みを外す
      </button>
    </div>
  );
}
export type WorkflowDefinitionTab = 'flow' | 'lists' | 'matrix' | 'info' | 'mindmap' | 'changes';
type Tab = WorkflowDefinitionTab;
const tabLabels: Record<Tab, string> = {
  flow: '流れ',
  lists: '一覧',
  matrix: 'マトリクス',
  info: '定義の情報',
  mindmap: 'マインドマップ',
  changes: '差分',
};
const graphKinds = new Set<OwdElementKind>([
  'phase',
  'section',
  'deliverable',
  'acceptance',
  'role',
]);

function AddElement() {
  const { definition, readOnly, edit, selected, select } = useWorkflow();
  const [kind, setKind] = useState<OwdElementKind>('phase'),
    [id, setId] = useState(''),
    [name, setName] = useState(''),
    [error, setError] = useState<string>();
  if (readOnly) return null;
  const problem = !id
    ? undefined
    : !validOwdId(id)
      ? 'ID は英小文字の語を - と . でつなぎます（例 concept・process.complete）'
      : owdIdTaken(definition, kind, id)
        ? `ID ${id} はもう使われています`
        : undefined;
  const add = () => {
    if (!id || problem) return setError(problem ?? 'ID を入れてください');
    const fields: OwdRecord =
      kind === 'acceptance'
        ? { text: name }
        : kind === 'rule'
          ? { type: 'cites', to: [], min: 1 }
          : kind === 'item'
            ? {
                name,
                idForm: `${
                  id
                    .toUpperCase()
                    .replace(/[^A-Z0-9]/g, '')
                    .slice(0, 4) || 'X'
                }-{nn}`,
              }
            : { name };
    // A new phase goes right after the selected one, as the phase order reads.
    const index =
      kind === 'phase' && selected?.kind === 'phase'
        ? owdElements(definition, 'phase').findIndex((p) => p.id === selected.id) + 1
        : undefined;
    const failed = edit([{ type: 'add', kind, id, fields, ...(index ? { index } : {}) }]);
    setError(failed);
    if (!failed) {
      select({ kind, id });
      setId('');
      setName('');
    }
  };
  return (
    <form
      className="ep-wd-add"
      aria-label="Add element"
      onSubmit={(e) => {
        e.preventDefault();
        add();
      }}
    >
      <select
        aria-label="Element kind"
        value={kind}
        onChange={(e) => setKind(e.target.value as OwdElementKind)}
      >
        {owdElementKinds.map((k) => (
          <option key={k} value={k}>
            {kindLabels[k]}
          </option>
        ))}
      </select>
      <input
        aria-label="New element ID"
        placeholder="ID（英小文字）"
        value={id}
        aria-invalid={!!problem || undefined}
        onChange={(e) => {
          setId(e.target.value);
          setError(undefined);
        }}
      />
      {kind !== 'rule' && (
        <input
          aria-label="New element name"
          placeholder={kind === 'acceptance' ? '条件の文' : '名前'}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      )}
      <button type="submit">追加</button>
      {(problem || error) && (
        <span role="alert" className="ep-wd-error">
          {problem ?? error}
        </span>
      )}
    </form>
  );
}

function Info() {
  const { definition, readOnly, edit } = useWorkflow();
  const field = (key: string, label: string, multiline = false) => (
    <TextField
      label={label}
      value={typeof definition[key] === 'string' ? (definition[key] as string) : ''}
      readOnly={readOnly}
      required
      multiline={multiline}
      onCommit={(v) => edit([{ type: 'set-definition', fields: { [key]: v } }])}
    />
  );
  return (
    <section className="ep-wd-info" aria-label="Definition information">
      <p className="ep-wd-format" data-format={String(definition.format)}>
        形式 format {String(definition.format)}
      </p>
      <label>定義の ID {field('id', 'Definition ID')}</label>
      <label>版 {field('version', 'Version')}</label>
      <label>題 {field('title', 'Title')}</label>
      <label>目的 {field('purpose', 'Purpose', true)}</label>
      <label>
        <input
          type="checkbox"
          aria-label="Strict cites"
          checked={definition.strictCites === true}
          disabled={readOnly}
          onChange={(e) =>
            edit([
              { type: 'set-definition', fields: { strictCites: e.target.checked ? true : null } },
            ])
          }
        />
        規則に無い組の引用を違反にする（strictCites）
      </label>
      {(['separations', 'gates', 'placements'] as const).map((key) =>
        definition[key] === undefined ? null : (
          <details key={key}>
            <summary>
              {key === 'separations'
                ? '職務分離'
                : key === 'gates'
                  ? '既定のゲート'
                  : '置き場所の形'}
              （読むだけ。この Editor では編集しません）
            </summary>
            <pre>{JSON.stringify(definition[key], null, 2)}</pre>
          </details>
        ),
      )}
      <GateTimings />
    </section>
  );
}
/** Each default gate and when it runs (OWD `gate.when`). Read only, like the gates themselves. */
function GateTimings() {
  const { definition } = useWorkflow();
  const gates = gateSummaries(definition);
  if (!gates.length) return null;
  // Placement gates count too: a definition may give gates only through placements[].gates
  return (
    <details>
      <summary>ゲートの流す時点（読むだけ）</summary>
      <ul className="ep-wd-gate-timings" aria-label="Gate timings">
        {gates.map((g, i) => (
          <li key={i} data-timing={g.timing}>
            {g.placement ? `${g.placement}：` : ''}
            {g.name}：流す時点 {GATE_TIMING_LABEL[g.timing]}
            {g.raw ? ` ${g.raw}` : ''}
          </li>
        ))}
      </ul>
    </details>
  );
}
function Diagnostics() {
  const { diagnostics, select, selected } = useWorkflow();
  const [open, setOpen] = useState(false);
  const blocking = diagnostics.filter((d) => d.blocking).length;
  return (
    <section className="ep-wd-diagnostics" aria-label="Diagnostics">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        診断 {diagnostics.length} 件{blocking ? `（構造の問題 ${blocking}）` : ''}
      </button>
      {open && (
        <ul>
          {diagnostics.map((d, i) => (
            <li key={i} className={d.blocking ? 'ep-wd-blocking' : undefined}>
              <span className="ep-wd-source">{d.source === 'check' ? 'OWD の検査' : '構造'}</span>
              {d.target ? (
                <button
                  type="button"
                  aria-pressed={sameRef(selected, d.target)}
                  onClick={() => select(d.target)}
                >
                  {kindLabels[d.target.kind]} {d.target.id}
                </button>
              ) : (
                <span>定義全体</span>
              )}
              <span>{d.message}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
function Changes({ baseline }: { baseline: OwdDefinition }) {
  const { definition, select } = useWorkflow();
  const changes = workflowDefinitionDiff(baseline, definition);
  const words = { added: '追加', removed: '削除', changed: '変更', moved: '移動' };
  return (
    <section aria-label="Changes from the version">
      {changes.length === 0 ? (
        <p>版から変わっていません。</p>
      ) : (
        <ul className="ep-wd-changes">
          {changes.map((c, i) => (
            <li key={i}>
              <span className={`ep-wd-${c.change}`}>{words[c.change]}</span>
              {c.target ? (
                <button
                  type="button"
                  onClick={() => select(c.target)}
                  disabled={c.change === 'removed'}
                >
                  {kindLabels[c.target.kind]} {c.target.id}
                </button>
              ) : (
                <span>定義の {c.field}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
function Flow({
  binding,
  projection,
  error,
  filter,
  onFilter,
  added,
  onEdited,
}: {
  binding: GraphBinding<OwdDefinition>;
  projection?: GraphProjection;
  error?: string;
  filter: OwdFlowFilter;
  onFilter: (f: OwdFlowFilter) => void;
  added: readonly string[];
  /** The graph's edit as definition intents, after it applied (the view state follows it). */
  onEdited: (intents: WorkflowDefinitionIntent[]) => void;
}) {
  const { definition, readOnly, selected, select } = useWorkflow();
  const [notice, setNotice] = useState<string>();
  if (!projection) return <p role="alert">{error}</p>;
  const selectedKey =
    selected && graphKinds.has(selected.kind) ? owdElementKey(selected) : undefined;
  const visible = owdVisibleNodes(definition, projection.graph, filter, {
    selected: selectedKey,
    added,
  });
  return (
    <div className="ep-wd-flow">
      <FlowFilterBand
        filter={filter}
        onChange={onFilter}
        total={projection.graph.nodes.length}
        shown={visible.length}
      />
      {notice && (
        <p role="status" className="ep-wd-error">
          {notice}
        </p>
      )}
      <GraphSurface
        content={projection.graph}
        profile={projection.profile}
        stamp={projection.stamp}
        diagnostics={projection.diagnostics}
        readOnly={readOnly}
        locale="ja"
        initialView="fit"
        visibleNodeIds={visible}
        fitOnFilterChange
        fitMinZoom={owdFlowReadableZoom}
        toolbar={{ source: false, palette: false, addNode: false, addSection: false }}
        shapeOnCreate={false}
        sectionDrop={binding.sectionDrop}
        selectedId={selectedKey}
        select={(id) => {
          const ref = parseOwdElementKey(id);
          select(ref && graphKinds.has(ref.kind) ? ref : undefined);
        }}
        onError={setNotice}
        onEdit={(intents, base) => {
          try {
            // Presentation intents (moves, frames, looks) have no definition intents.
            const owd = owdIntentsFromGraph(
              binding.options.read().content,
              intents.filter((i) => !isGraphPresentationIntent(i)),
            );
            binding.apply(intents, base);
            if (owd.length) onEdited(owd);
            setNotice(undefined);
            return true;
          } catch (e) {
            setNotice(e instanceof Error ? e.message : String(e));
            return false;
          }
        }}
      />
    </div>
  );
}
/**
 * The workflow-definition Editor (design §3): flow, lists, matrices and the definition's fields
 * over one OWD JSON owned by the Host. It keeps no copy and no history of its own.
 */
export function WorkflowDefinitionSurface({
  binding,
  revision,
  check,
  baseline,
  initialTab = 'flow',
  mindmap,
  proposal,
  onProposal,
  initialFlowFilter = OWD_PHASES_ONLY,
}: WorkflowDefinitionSurfaceProps) {
  const [notice, setNotice] = useState<string>();
  // The flow view's state (filter and exemptions), matched to every Host revision (owdReconcileFlowView).
  const [flowState, setFlowState] = useState<OwdFlowView>(() => owdFlowView(initialFlowFilter));
  const [tab, setTab] = useState<Tab>(
      (initialTab === 'changes' && !baseline) || (initialTab === 'mindmap' && !mindmap)
        ? 'flow'
        : initialTab,
    ),
    [selected, select] = useState<OwdElementRef>();
  const source = binding.options.read();
  const { projection, error } = useMemo(() => {
    try {
      return { projection: binding.project(), error: undefined };
    } catch (e) {
      return { projection: undefined, error: e instanceof Error ? e.message : String(e) };
    }
    // The Host's revision covers the source and the sidecar.
  }, [binding, revision]);
  // Match the view to the definition as it is now (this Editor's edits and the Host's Undo/Redo).
  // Matched once per Host revision (this Editor's edits come back as one), never against a stale
  // definition between an edit and its revision.
  const reconciledAt = useRef<string | undefined>(undefined);
  const flow = useMemo(
    () =>
      reconciledAt.current === revision
        ? flowState
        : owdReconcileFlowView(source.content, flowState),
    // The Host's revision covers the source.
    [flowState, revision],
  );
  useEffect(() => {
    reconciledAt.current = revision;
    if (flow !== flowState) setFlowState(flow);
  }, [flow, flowState, revision]);
  const diagnostics = useMemo(
    () => workflowDefinitionDiagnostics(source.content, check),
    [revision, check],
  );
  const context: WorkflowViewContext = {
    definition: source.content,
    readOnly: source.readOnly,
    selected,
    select,
    diagnostics,
    mindmap,
    notify: setNotice,
    edit: (intents: WorkflowDefinitionIntent[], expect?: OwdDefinition, base?: OwdDefinition) => {
      const latest = binding.options.read();
      try {
        const command = workflowDefinitionCommand(intents, {
          base: base ?? latest.content,
          readOnly: latest.readOnly,
          ...(expect ? { expect } : {}),
        });
        const { commitWithPresentation, getPresentation, setPresentation } = binding.options;
        // A changed ID takes its saved place and frame along, in the same Undo record when the
        // Host can write both together.
        const moved = owdRenamedPresentation(getPresentation?.(), intents, !commitWithPresentation);
        if (moved && commitWithPresentation)
          commitWithPresentation({ command, presentation: moved, base: binding.project().stamp });
        else {
          binding.options.execute(command);
          if (moved) setPresentation?.(moved);
        }
        // An element added while the flow is filtered is shown at once (the filter would hide
        // it); a renamed phase filter or added element follows its new ID.
        setFlowState((v) => owdFlowViewAfterEdit(v, intents));
        return undefined;
      } catch (e) {
        return e instanceof Error ? e.message : String(e);
      }
    },
  };
  const tabs: Tab[] = [
    'flow',
    'lists',
    'matrix',
    'info',
    ...(mindmap ? (['mindmap'] as const) : []),
    ...(baseline ? (['changes'] as const) : []),
  ];
  return (
    <WorkflowContext.Provider value={context}>
      <div className="ep-wd" data-read-only={source.readOnly || undefined}>
        <header className="ep-wd-header">
          <h2>{source.content.title || source.content.id}</h2>
          <span className="ep-wd-meta">
            {source.content.id}@{source.content.version}
            {source.readOnly ? '・読み取り専用' : ''}
          </span>
          <Diagnostics />
        </header>
        {notice && (
          <p role="alert" className="ep-wd-error ep-wd-notice">
            {notice}{' '}
            <button type="button" aria-label="Dismiss notice" onClick={() => setNotice(undefined)}>
              ×
            </button>
          </p>
        )}
        {proposal && <ProposalPanel proposal={proposal} resolve={(d) => onProposal?.(d)} />}
        <AddElement />
        <div role="tablist" aria-label="Workflow definition views" className="ep-wd-tabs">
          {tabs.map((t) => (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={tab === t}
              onClick={() => setTab(t)}
            >
              {tabLabels[t]}
            </button>
          ))}
        </div>
        <div role="tabpanel" aria-label={tabLabels[tab]} className="ep-wd-panel">
          {tab === 'flow' && (
            <Flow
              binding={binding}
              projection={projection}
              error={error}
              filter={flow.filter}
              onFilter={(f) =>
                setFlowState((v) => owdFlowViewWithFilter(v, f, binding.options.read().content))
              }
              added={flow.added}
              onEdited={(intents) => setFlowState((v) => owdFlowViewAfterEdit(v, intents))}
            />
          )}
          {tab === 'lists' && <WorkflowLists />}
          {tab === 'matrix' && <WorkflowMatrices />}
          {tab === 'info' && <Info />}
          {tab === 'mindmap' && <WorkflowMindmap />}
          {tab === 'changes' && baseline && <Changes baseline={baseline} />}
        </div>
      </div>
    </WorkflowContext.Provider>
  );
}
