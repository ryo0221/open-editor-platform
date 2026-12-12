import {
  editBatchOperations,
  editBatchRequest,
  type KindOperations,
} from '@editor-platform/artifact-kinds/operations';
import {
  reactUiCommand,
  type ReactUiDocument,
  type ReactUiEdit,
} from '@editor-platform/react-ui-core';

/**
 * React UI operations (docs/agent-operations-design.md K3, O3c): the model's own edit batch
 * (`reactUiCommand`: set / reset props and bindings, insert, move, delete nodes) as one
 * operation. Only components the Host registered in the document can be placed; their code stays
 * Host-owned. The model checks the whole composition after every batch; there is no content.patch.
 */
const UI_EDITS = 'ui.edits';

/** Add (or remove) "(agent)" at the end of the first text prop of the selected (or first) node. */
function example(content: ReactUiDocument, selected: readonly string[]) {
  const withText = content.nodes
    .map((node) => ({
      node,
      prop: Object.keys(node.props)
        .sort()
        .find((key) => typeof node.props[key] === 'string' && !node.bindings[key]),
    }))
    .filter((x): x is { node: ReactUiDocument['nodes'][number]; prop: string } => !!x.prop);
  const pick = withText.find((x) => selected.includes(x.node.id)) ?? withText[0];
  if (!pick) return undefined;
  const before = pick.node.props[pick.prop] as string;
  const mark = ' (agent)';
  const value = before.endsWith(mark) ? before.slice(0, -mark.length) : before + mark;
  const edit: ReactUiEdit = { type: 'set-prop', nodeId: pick.node.id, prop: pick.prop, value };
  return {
    summary: `${pick.node.id} の ${pick.prop} を書き換える`,
    operations: [editBatchRequest(UI_EDITS, [edit])],
  };
}

/** The Host supplies the starter document (its registered components) as the conformance sample. */
export const reactUiOperations = (
  starter: () => ReactUiDocument,
): KindOperations<ReactUiDocument> => ({
  ...editBatchOperations<ReactUiDocument>(
    UI_EDITS,
    "Edit the React composition (the model's edit batch as JSON)",
    (_content, edits) => reactUiCommand(edits as ReactUiEdit[], 'Agent edit'),
  ),
  conformance: {
    content: starter,
    operationsFor: (content) => example(content, [])?.operations ?? [],
    outside: {
      exempt: 'React UI offers no content.patch; every change goes through its edit batch',
    },
    example,
  },
});
