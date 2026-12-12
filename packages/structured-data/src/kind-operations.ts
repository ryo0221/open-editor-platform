import type { KindOperations, OperationRequest } from '@editor-platform/artifact-kinds/operations';
import { command, withCommandReads, type EditorCommand } from '@editor-platform/editor-core';
import {
  addColumn,
  columnTypes,
  makeRow,
  parseCell,
  setCell,
  validateData,
  type ColumnType,
  type StructuredData,
} from './model';
import { dataProposalDiff } from './proposal-diff';
import { guardDataCommand } from './session';
import { deleteRows } from './views';

/**
 * Structured Data operations (docs/agent-operations-design.md K3, O3a): the table's own commands
 * named as records and fields. New records and columns name their IDs, so preparing the same
 * request again gives the same result. Everything else (preparing, checks, review, recheck,
 * adoption and Undo) is the shared contract.
 */
const str = (maxLength: number) => ({ type: 'string' as const, maxLength });
const schema = (
  fields: Record<string, ReturnType<typeof str>>,
  required = Object.keys(fields),
) => ({
  type: 'object' as const,
  additionalProperties: false as const,
  required,
  properties: fields,
});
const ID = str(64);
const declare = (id: string, title: string, inputSchema: ReturnType<typeof schema>) => ({
  id,
  version: '1.0.0',
  title,
  inputSchema,
});
type Input = Record<string, string>;
const reading = (cmd: EditorCommand<StructuredData>, ids: string[]) =>
  withCommandReads(cmd, { content: ids });

function setField(d: StructuredData, input: Input): EditorCommand<StructuredData> {
  const column = d.columns.find((c) => c.id === input.field);
  if (!column) throw new Error(`no field ${input.field}`);
  if (column.readOnly || column.type === 'formula')
    throw new Error(`field ${input.field} is read only`);
  const value = parseCell(input.text, column);
  const edit = setCell(input.record, column.id, value);
  return reading(
    {
      ...edit,
      apply: (current) => {
        const next = edit.apply(current);
        const row = next.rows.find((r) => r.id === input.record);
        if (!row) throw new Error(`no record ${input.record}`);
        // The table's own value rules for this field (type, options, references).
        const problem = validateData(next, [row]).find(
          (e) => e.columnId === column.id && e.message !== 'Required field',
        );
        if (problem) throw new Error(`${input.field}: ${problem.message}`);
        return next;
      },
    },
    [input.record, column.id],
  );
}

function dataCommand(
  operation: string,
  v: Input,
  content: StructuredData,
): EditorCommand<StructuredData> {
  switch (operation) {
    case 'record.add':
      return command('data.insert-row', 'Add record', (d: StructuredData) => {
        if (d.rows.some((r) => r.id === v.id)) throw new Error(`record ${v.id} exists`);
        return { ...d, rows: [...d.rows, makeRow(d, v.id)] };
      });
    case 'record.set-field':
      return setField(content, v);
    case 'record.delete':
      // Like the Editor: incoming relations to the deleted record are cleared.
      return reading(deleteRows([v.record]), [v.record]);
    case 'column.add':
      return addColumn({ id: v.id, name: v.name, type: v.type as ColumnType });
    default:
      throw new Error(`unknown operation ${operation}`);
  }
}

export const dataOperations: KindOperations<StructuredData> = {
  declarations: [
    declare('record.add', 'Add a record', schema({ id: ID })),
    declare(
      'record.set-field',
      'Set a field of a record (typed as on screen)',
      schema({ record: ID, field: ID, text: str(4000) }),
    ),
    declare('record.delete', 'Delete a record', schema({ record: ID })),
    declare(
      'column.add',
      'Add a field',
      schema({
        id: ID,
        name: str(200),
        type: { ...str(16), enum: columnTypes.filter((t) => t !== 'formula') } as ReturnType<
          typeof str
        >,
      }),
    ),
  ],
  adapter: {
    checkInput: (operation, input, content) => {
      const v = input as Input;
      if (operation === 'record.add' && content.rows.some((r) => r.id === v.id))
        return [`record ${v.id} exists`];
      if (operation === 'column.add' && content.columns.some((c) => c.id === v.id))
        return [`field ${v.id} exists`];
      return [];
    },
    // The table's own guard (references, required relations, column and row rules) runs on every
    // operation, so a prepared result is one the Editor would also accept.
    command: (operation, input, content) =>
      guardDataCommand(dataCommand(operation, input as Input, content)),
  },
  review: dataProposalDiff,
  conformance: {
    content: () => ({
      schemaVersion: 2,
      columns: [
        { id: 'name', name: 'Task', type: 'text' },
        { id: 'status', name: 'Status', type: 'select', options: ['Planned', 'Active', 'Done'] },
      ],
      rows: [{ id: 'r1', values: { name: 'Design', status: 'Planned' } }],
    }),
    operations: [
      op('record.add', { id: 'r2' }),
      op('record.set-field', { record: 'r2', field: 'name', text: 'Build' }),
      op('record.set-field', { record: 'r1', field: 'status', text: 'Active' }),
    ],
    outside: {
      exempt: 'Structured Data offers no content.patch; every change goes through its operations',
    },
    example,
  },
};
function op(id: string, input: Input): OperationRequest {
  return { id, version: '1.0.0', input };
}
/**
 * For the selected (or first) record: the next status of its first choice field, and dates a week
 * later in its first two date fields. Typed as text, as a person would type them.
 */
function example(d: StructuredData, selected: readonly string[]) {
  const row = d.rows.find((r) => selected.includes(r.id)) ?? d.rows[0];
  if (!row) return undefined;
  const operations: OperationRequest[] = [];
  const writable = d.columns.filter((c) => !c.readOnly && c.type !== 'formula');
  const status = writable.find((c) => c.type === 'select' && c.options?.length);
  if (status) {
    const options = status.options!;
    const next =
      options[(options.indexOf(String(row.values[status.id] ?? '')) + 1) % options.length];
    operations.push(op('record.set-field', { record: row.id, field: status.id, text: next }));
  }
  for (const date of writable.filter((c) => c.type === 'date').slice(0, 2)) {
    const day = Date.parse(`${String(row.values[date.id] ?? '')}T00:00:00Z`);
    if (Number.isNaN(day)) continue;
    const text = new Date(day + 7 * 86_400_000).toISOString().slice(0, 10);
    operations.push(op('record.set-field', { record: row.id, field: date.id, text }));
  }
  if (!operations.length) return undefined;
  return { summary: 'Advance the record status and move its dates by one week.', operations };
}
