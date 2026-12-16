import { canonicalJson } from '@editor-platform/artifact-core';
import {
  editBatchRequest,
  typedEditOperations,
  type KindOperations,
} from '@editor-platform/artifact-kinds/operations';
import {
  deleteDrawingItems,
  f136DrawingSheets,
  moveDrawingItems,
  updateDrawingAnnotation,
  updateDrawingSheet,
  updateDrawingView,
  type DrawingAnnotation,
  type DrawingDocument,
  type DrawingSheet,
  type DrawingView,
  type Vec2,
} from '@editor-platform/drawing-core';

/**
 * Drawing operations (docs/agent-operations-design.md K3, O4). The model has no operation union,
 * only pure edits validated as a whole (`updateDrawingSheet`, `moveDrawingItems`, …); these name
 * them as typed edits. An agent may change, move or delete what exists. New views and notes, a
 * view's source version, and the title block's checker and approver and the revision table (the
 * human record of who checked and what changed) stay with people.
 */
export type DrawingAgentEdit =
  | { type: 'updateSheet'; sheet: DrawingSheet }
  | { type: 'updateView'; view: DrawingView }
  | { type: 'updateAnnotation'; annotation: DrawingAnnotation }
  | { type: 'move'; ids: string[]; delta: Vec2 }
  | { type: 'delete'; ids: string[] }
  // Closed to agents (people add views and notes in the Editor).
  | { type: 'addView'; view: DrawingView }
  | { type: 'addAnnotation'; annotation: DrawingAnnotation };

const DRAWING_EDITS = 'drawing.edits';
export const DRAWING_AGENT_TYPES: readonly DrawingAgentEdit['type'][] = [
  'updateSheet',
  'updateView',
  'updateAnnotation',
  'move',
  'delete',
];

const record = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const ids = (v: unknown) =>
  Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === 'string');

function apply(doc: DrawingDocument, edit: DrawingAgentEdit): DrawingDocument {
  switch (edit.type) {
    case 'updateSheet':
      return updateDrawingSheet(doc, edit.sheet);
    case 'updateView':
      return updateDrawingView(doc, edit.view);
    case 'updateAnnotation':
      return updateDrawingAnnotation(doc, edit.annotation);
    case 'move':
      return moveDrawingItems(doc, edit.ids, edit.delta);
    case 'delete':
      return deleteDrawingItems(doc, edit.ids);
    default:
      throw new Error(`${edit.type} is not an agent drawing edit`);
  }
}

function check(edit: DrawingAgentEdit & Record<string, unknown>, doc: DrawingDocument) {
  switch (edit.type) {
    case 'updateSheet':
      // The checker, approver and revision table are checked on the whole result (checkChange).
      return record(edit.sheet) && record(edit.sheet.title) ? undefined : 'sheet must be a sheet';
    case 'updateView': {
      if (!record(edit.view)) return 'view must be a view';
      const before = doc.views.find((v) => v.id === edit.view.id);
      if (!before) return `no view ${String(edit.view.id)}`;
      if (edit.view.kind !== before.kind || edit.view.sourceId !== before.sourceId)
        return "a view's kind and source version stay as they are";
      return undefined;
    }
    case 'updateAnnotation': {
      if (!record(edit.annotation)) return 'annotation must be an annotation';
      const before = doc.annotations.find((a) => a.id === edit.annotation.id);
      if (!before) return `no annotation ${String(edit.annotation.id)}`;
      if (edit.annotation.kind !== before.kind) return "an annotation's kind stays as it is";
      return undefined;
    }
    case 'move':
      return ids(edit.ids) &&
        Array.isArray(edit.delta) &&
        edit.delta.length === 2 &&
        edit.delta.every((n) => typeof n === 'number' && Number.isFinite(n))
        ? undefined
        : 'move needs ids and a delta [x, y] in mm';
    case 'delete':
      return ids(edit.ids) ? undefined : 'delete needs ids';
    default:
      return undefined;
  }
}

/** The human record of a sheet: who checked and approved it, and what changed in each revision. */
const humanRecord = (sheet: DrawingSheet) =>
  canonicalJson({
    checkedBy: sheet.title.checkedBy,
    approvedBy: sheet.title.approvedBy,
    revisions: sheet.revisions,
  });
const hasHumanRecord = (sheet: DrawingSheet) =>
  !!sheet.title.checkedBy || !!sheet.title.approvedBy || sheet.revisions.length > 0;

/**
 * Checked on the whole result, whatever edit got there (Ryo on #188): a sheet's checker, approver
 * and revision table stay as they were, and a sheet that holds any of them is not deleted.
 */
export function drawingChangeProblems(before: DrawingDocument, after: DrawingDocument) {
  const out: string[] = [];
  for (const sheet of before.sheets) {
    const next = after.sheets.find((s) => s.id === sheet.id);
    if (!next) {
      if (hasHumanRecord(sheet))
        out.push(
          `sheet ${sheet.id} holds the checker, approver or revision table; deleting it stays with people`,
        );
    } else if (humanRecord(next) !== humanRecord(sheet))
      out.push(`the checker, approver and revision table of sheet ${sheet.id} stay with people`);
  }
  return out;
}

/** Add (or remove) "(agent)" at the end of the selected (or first) note's text. */
function example(content: DrawingDocument, selected: readonly string[]) {
  const notes = content.annotations.filter((a) => a.kind === 'note');
  const note = notes.find((a) => selected.includes(a.id)) ?? notes[0];
  if (!note || note.kind !== 'note') return undefined;
  const mark = ' (agent)';
  const text = note.text.endsWith(mark) ? note.text.slice(0, -mark.length) : note.text + mark;
  const edit: DrawingAgentEdit = { type: 'updateAnnotation', annotation: { ...note, text } };
  return {
    summary: `注記 ${note.id} の文を書き換える`,
    operations: [editBatchRequest(DRAWING_EDITS, [edit])],
  };
}

export const drawingOperations: KindOperations<DrawingDocument> = {
  ...typedEditOperations<DrawingDocument, DrawingAgentEdit>({
    id: DRAWING_EDITS,
    title:
      'Change, move or delete existing sheets, views and annotations (typed drawing edits as JSON)',
    label: 'Agent drawing edit',
    types: DRAWING_AGENT_TYPES,
    apply,
    check,
  }),
  checkChange: drawingChangeProblems,
  conformance: {
    content: f136DrawingSheets,
    operationsFor: (content) => example(content, [])?.operations ?? [],
    // A type the kind does not open to agents.
    outside: [
      editBatchRequest(DRAWING_EDITS, [
        {
          type: 'addAnnotation',
          annotation: {
            id: 'n',
            sheetId: 'sheet-1',
            kind: 'note',
            at: [0, 0],
            text: 'x',
            heightMm: 3.5,
          },
        },
      ]),
    ],
    example,
    unitContent: drawingUnitSample,
  },
};

/**
 * The per-unit display check's content (#225): the sheet example with two CAD sources and a
 * front and a top view of the first, members the sheet example leaves empty.
 */
export function drawingUnitSample(): DrawingDocument {
  const doc = f136DrawingSheets();
  const source = (id: string, name: string): DrawingDocument['sources'][number] => ({
    id,
    kind: 'cad',
    artifactId: `part-${id}`,
    versionId: 'v1',
    contentHash: 'a'.repeat(64),
    name,
  });
  doc.sources.push(source('src-plate', 'Plate'), source('src-bridge', 'Bridge'));
  const view = (id: string, name: string, direction: 'front' | 'top', y: number): DrawingView => ({
    id,
    kind: 'cad-projection',
    sheetId: doc.sheets[0]!.id,
    sourceId: 'src-plate',
    name,
    at: [150, y],
    scale: '1:1',
    label: true,
    direction,
    only: [],
    hiddenLines: true,
    centerLines: true,
  });
  doc.views.push(view('view-front', '正面図', 'front', 180), view('view-top', '平面図', 'top', 90));
  return doc;
}
