import {
  editBatchOperations,
  editBatchRequest,
  type KindOperations,
} from '@editor-platform/artifact-kinds/operations';
import {
  reactUiCommand,
  type ReactUiDocument,
  type ReactUiEdit,
  type ReactUiNode,
} from '@editor-platform/react-ui-core';

/**
 * React UI operations (docs/agent-operations-design.md K3, O3c): the model's own edit batch
 * (`reactUiCommand`: set / reset props and bindings, insert, move, delete nodes) as one
 * operation. Only components the Host registered in the document can be placed; their code stays
 * Host-owned. The model checks the whole composition after every batch; there is no content.patch.
 */
const UI_EDITS = 'ui.edits';

/**
 * Add (or remove) "(agent)" at the end of the first free-text prop of the selected (or first)
 * node: a prop its registered component declares as a string, not bound, that can hold the result.
 */
const mark = ' (agent)';
const toggled = (text: string) => (text.endsWith(mark) ? text.slice(0, -mark.length) : text + mark);
function example(content: ReactUiDocument, selected: readonly string[]) {
  const sameRef = (a: ReactUiNode['component'], b: ReactUiNode['component']) =>
    a.registryId === b.registryId && a.componentId === b.componentId && a.version === b.version;
  const withText = content.nodes
    .map((node) => {
      const component = content.components.find((c) => sameRef(c.ref, node.component));
      const prop = Object.keys(node.props)
        .sort()
        .find((key) => {
          const value = node.props[key],
            schema = component?.props[key]?.schema;
          return (
            typeof value === 'string' &&
            !node.bindings[key] &&
            schema?.type === 'string' &&
            (schema.maxLength === undefined || toggled(value).length <= schema.maxLength)
          );
        });
      return { node, prop };
    })
    .filter((x): x is { node: ReactUiNode; prop: string } => !!x.prop);
  const pick = withText.find((x) => selected.includes(x.node.id)) ?? withText[0];
  if (!pick) return undefined;
  const before = pick.node.props[pick.prop] as string;
  const value = toggled(before);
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
