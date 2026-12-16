import { describe, expect, it } from 'vitest';
import { formatChangeSummary, summarizeChange } from '@editor-platform/artifact-kinds';
import { dataKind } from '@editor-platform/structured-data/kind';
import { createData, type StructuredData } from '@editor-platform/structured-data/model';

describe('Data display: rows, columns and saved views', () => {
  it('cell edits stay in the row unit even when a column ID is "column"', () => {
    const base = createData();
    const before: StructuredData = {
      ...base,
      columns: [
        { id: 'column', name: 'Note', type: 'text' },
        { id: 'other', name: 'Other', type: 'text' },
      ],
      rows: [{ id: 'r1', values: { column: 'a', other: 'b' } }],
    } as StructuredData;
    const after = structuredClone(before);
    after.rows[0].values = { column: 'A', other: 'B' };
    expect(formatChangeSummary(summarizeChange(dataKind, before, after))).toBe('1行を修正');
  });

  it('a saved view change alone is shown, not reported as no change', () => {
    const before = createData();
    // A saved view added: the Data review diff lists it apart from row and column changes.
    const after = {
      ...structuredClone(before),
      views: [{ id: 'v1', name: '一覧', search: '', sorts: [], filters: [], filterMode: 'and' }],
    } as unknown as StructuredData;
    const text = formatChangeSummary(summarizeChange(dataKind, before, after));
    expect(text).not.toBe('変更なし');
    expect(text).toContain('表示の設定を変更');
  });
});
