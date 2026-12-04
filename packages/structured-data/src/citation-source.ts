/**
 * Data as a citation source (docs/cross-artifact-citation-design.md 16.1 O2b).
 *
 * Targets, all version 1:
 *
 * | kind       | selector                    | usage     | representation   |
 * | ---------- | --------------------------- | --------- | ---------------- |
 * | `artifact` | `{}`                        | `display` | `oep/image-png@1` |
 * | `view`     | `{ viewId }`                | `display` | `oep/image-png@1` |
 * | `row`      | `{ rowId }`                 | `display` | `oep/image-png@1` |
 * | `column`   | `{ columnId }`              | `display` | `oep/image-png@1` |
 * | `cell`     | `{ rowId, columnId }`       | `value`   | `oep/quantity@1`  |
 *
 * Images are the table or chart SVG the Editor already draws, rasterized by the Host's pinned
 * renderer (resvg-wasm and fixed fonts); the renderer's digests become the projection's
 * `requires`. A quantity's unit is the column's `unit` (schema 4), `currency:<CODE>:<digits>` for a
 * currency column, or `dimensionless`. Targets are compared only by stable IDs.
 *
 * Every function takes a saved version the Host has authenticated and reads nothing else.
 */
import { canonicalJson } from '@editor-platform/artifact-core';
import {
  IMAGE_PNG_REPRESENTATION,
  QUANTITY_REPRESENTATION,
  quantityFormat,
  type QuantityValue,
} from '@editor-platform/artifact-references/citations';
import { CalculationError, decimal, numberDecimal } from '@editor-platform/calculation-core';
import { drawingSvg } from '@editor-platform/editor-core';
import type {
  CitationProjection,
  CitationSourceAdapter,
  CitationTargetComparison,
  CitationTargetItem,
  CitationTargetRef,
  ProvidedCitationDeclaration,
  ReferenceSnapshot,
} from '@editor-platform/extension-contract';
import { chartSvg } from './charts';
import {
  cellValue,
  displayCell,
  isStructuredData,
  validateData,
  type Column,
  type DataRow,
  type StructuredData,
} from './model';
import { defaultView, viewRows, type DataView } from './views';

export const dataCitationLimits = Object.freeze({
  /** Rows and columns one image shows; a larger target is refused, never cut silently. */
  rows: 100,
  columns: 30,
  pageSize: 200,
  /** Upper bound of one PNG projection (below the format's own 4 MiB). */
  imageBytes: 2 * 1024 * 1024,
});

const image = (kind: string): ProvidedCitationDeclaration =>
  Object.freeze({
    target: Object.freeze({ kind, version: 1 }),
    usage: 'display',
    representation: IMAGE_PNG_REPRESENTATION,
    maxProjectionBytes: dataCitationLimits.imageBytes,
    reproducible: true,
  });
/** What Data declares under `references@1-draft` `provides`. */
export const dataCitationProvides: readonly ProvidedCitationDeclaration[] = Object.freeze([
  image('artifact'),
  image('view'),
  image('row'),
  image('column'),
  Object.freeze({
    target: Object.freeze({ kind: 'cell', version: 1 }),
    usage: 'value',
    representation: QUANTITY_REPRESENTATION,
    maxProjectionBytes: quantityFormat.maxBytes,
    reproducible: true,
  }),
]);
/** The only recipes Data reads: nothing but the selector changes a Data projection. */
export const DATA_IMAGE_RECIPE = Object.freeze({
  schema: 'oep.data.image',
  version: 1,
  value: Object.freeze({}),
});
export const DATA_QUANTITY_RECIPE = Object.freeze({
  schema: 'oep.data.quantity',
  version: 1,
  value: Object.freeze({}),
});

/** The Host's pinned SVG renderer. Its digests are part of every image projection. */
export interface DataCitationRenderer {
  render(svg: string, width: number, height: number, signal: AbortSignal): Promise<Uint8Array>;
  /** Digests of the renderer and the font binaries (`resvg-wasm`, `font:<family>`). */
  requires: readonly Readonly<{ name: string; digest: string }>[];
}

/**
 * Locale of every text a projection formats or sorts (numbers on charts, label and row order), so
 * the same version gives the same bytes in every Host.
 */
export const DATA_CITATION_LOCALE = 'en-US';

type Table = { kind: 'table'; title: string; header: string[]; rows: string[][] };
type Chart = { kind: 'chart'; title: string; svg: string; width: number; height: number };
type Model = Table | Chart | { kind: 'quantity'; value: QuantityValue };
type Resolved = { model: Model } | { problems: string[] };

const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 512;
function selectorProblems(selector: unknown, keys: readonly string[]): string[] {
  if (!selector || typeof selector !== 'object' || Array.isArray(selector))
    return ['selector must be an object'];
  const s = selector as Record<string, unknown>;
  const names = Object.keys(s);
  if (names.some((k) => !keys.includes(k)) || keys.some((k) => !isId(s[k])))
    return [`selector must have exactly ${keys.length ? keys.join(', ') : 'no properties'}`];
  return [];
}
function dataOf(snapshot: ReferenceSnapshot): StructuredData {
  const d = snapshot.content;
  if (!isStructuredData(d) || validateData(d).length) throw new Error('Invalid Data version');
  return d;
}
/**
 * Only saved views, by their stable ID. The table's default view has no ID of its own; it is the
 * `artifact` target, so it can never shadow a saved view.
 */
const viewOf = (data: StructuredData, viewId: string): DataView | undefined =>
  data.views?.find((v) => v.id === viewId);
const shownColumns = (data: StructuredData, view: DataView) =>
  data.columns.filter((c) => !view.hidden.includes(c.id));
const rowLabel = (data: StructuredData, row: DataRow) => {
  const column = data.columns.find((c) => c.type === 'text') ?? data.columns[0];
  return (column && displayCell(data, row, column)) || row.id;
};
function table(
  data: StructuredData,
  title: string,
  rows: readonly DataRow[],
  columns: readonly Column[],
): Resolved {
  if (!columns.length) return { problems: ['no columns to show'] };
  if (rows.length > dataCitationLimits.rows)
    return { problems: [`more than ${dataCitationLimits.rows} rows; narrow the view`] };
  if (columns.length > dataCitationLimits.columns)
    return { problems: [`more than ${dataCitationLimits.columns} columns`] };
  return {
    model: {
      kind: 'table',
      title,
      header: columns.map((c) => c.name),
      rows: rows.map((r) => columns.map((c) => displayCell(data, r, c))),
    },
  };
}
function viewModel(data: StructuredData, view: DataView): Resolved {
  const used = [
    ...view.filters.map((f) => f.columnId),
    ...view.sorts.map((s) => s.columnId),
    view.groupBy,
    ...(view.projection === 'Chart' ? [view.chart.x, view.chart.y, view.chart.series ?? ''] : []),
  ].filter(Boolean);
  if (used.some((id) => !data.columns.some((c) => c.id === id)))
    return { problems: ['the view uses a deleted column'] };
  const rows = viewRows(data, view, DATA_CITATION_LOCALE);
  if (view.projection === 'Chart') {
    if (rows.length > dataCitationLimits.rows)
      return { problems: [`more than ${dataCitationLimits.rows} rows; narrow the view`] };
    const width = 900,
      height = 430;
    return {
      model: {
        kind: 'chart',
        title: view.name,
        svg: chartSvg(data, rows, view.chart, width, height, view.accent, DATA_CITATION_LOCALE),
        width,
        height,
      },
    };
  }
  return table(data, view.name, rows, shownColumns(data, view));
}
/** The quantity of one cell, or why it has none. Nothing is rounded. */
function quantityOf(data: StructuredData, row: DataRow, column: Column): Resolved {
  if (!['number', 'formula'].includes(column.type))
    return { problems: ['only number and formula columns are quantities'] };
  if (column.format === 'percent' || column.format === 'iso-date')
    return { problems: [`a ${column.format} column is not a quantity`] };
  let value: unknown;
  try {
    value = cellValue(data, row, column);
  } catch {
    return { problems: ['the cell has a calculation error'] };
  }
  if (value === null || value === '') return { problems: ['the cell is empty'] };
  if (typeof value !== 'number') return { problems: ['the cell is not a number'] };
  let unit = 'dimensionless',
    digits = column.decimals;
  if (column.format === 'currency') {
    if (!column.currency || !/^[A-Z]{3}$/.test(column.currency))
      return { problems: ['the currency column has no currency code'] };
    const minor = column.decimals ?? (column.currency === 'JPY' ? 0 : 2);
    if (!Number.isInteger(minor) || minor < 0 || minor > 4)
      return { problems: ['the currency has unsupported digits'] };
    unit = `currency:${column.currency}:${minor}`;
    digits = minor;
  } else if (column.unit !== undefined) unit = column.unit;
  try {
    const amount = numberDecimal(value);
    const scale = Math.max(decimal(amount).scale, digits ?? 0);
    if (scale > 12) return { problems: ['the number is too precise'] };
    return { model: { kind: 'quantity', value: { amount, unit, scale } } };
  } catch (error) {
    return {
      problems: [error instanceof CalculationError ? error.code : 'the number cannot be cited'],
    };
  }
}
function resolve(data: StructuredData, target: CitationTargetRef): Resolved {
  if (target.version !== 1) return { problems: ['unknown target version'] };
  const s = target.selector as Record<string, string>;
  switch (target.kind) {
    case 'artifact': {
      const problems = selectorProblems(target.selector, []);
      return problems.length ? { problems } : viewModel(data, defaultView(data));
    }
    case 'view': {
      const problems = selectorProblems(target.selector, ['viewId']);
      if (problems.length) return { problems };
      const view = viewOf(data, s.viewId);
      return view ? viewModel(data, view) : { problems: ['no such view'] };
    }
    case 'row': {
      const problems = selectorProblems(target.selector, ['rowId']);
      if (problems.length) return { problems };
      const row = data.rows.find((r) => r.id === s.rowId);
      return row
        ? table(data, rowLabel(data, row), [row], data.columns)
        : { problems: ['no such row'] };
    }
    case 'column': {
      const problems = selectorProblems(target.selector, ['columnId']);
      if (problems.length) return { problems };
      const column = data.columns.find((c) => c.id === s.columnId);
      return column
        ? table(data, column.name, data.rows, [column])
        : { problems: ['no such column'] };
    }
    case 'cell': {
      const problems = selectorProblems(target.selector, ['rowId', 'columnId']);
      if (problems.length) return { problems };
      const row = data.rows.find((r) => r.id === s.rowId),
        column = data.columns.find((c) => c.id === s.columnId);
      if (!row || !column) return { problems: ['no such cell'] };
      return quantityOf(data, row, column);
    }
    default:
      return { problems: ['unknown target kind'] };
  }
}
/** Whether the target's stable IDs still exist (removed), apart from whether it can be shown. */
function exists(data: StructuredData, target: CitationTargetRef): boolean {
  const s = target.selector as Record<string, string>;
  const row = () => data.rows.some((r) => r.id === s.rowId),
    column = () => data.columns.some((c) => c.id === s.columnId);
  switch (target.kind) {
    case 'artifact':
      return true;
    case 'view':
      return !!viewOf(data, s.viewId);
    case 'row':
      return row();
    case 'column':
      return column();
    case 'cell':
      return row() && column();
    default:
      return false;
  }
}
function tableSvg(model: Table) {
  // Every allowed table fits the image format's 4096 px side: columns narrow from 160 px.
  const column = Math.min(160, Math.floor(4096 / model.header.length));
  const width = Math.max(400, model.header.length * column),
    height = Math.max(64, (model.rows.length + 1) * 40);
  const svg = drawingSvg(
    [
      {
        id: 'citation-table',
        kind: 'table',
        bounds: { x: 0, y: 0, width, height },
        text: '',
        fill: '#253044',
        table: { header: true, rows: [model.header, ...model.rows] },
      },
    ],
    { x: 0, y: 0, width, height },
    '#fff',
  );
  return { svg, width, height };
}
const sameRecipe = (recipe: unknown, expected: unknown) =>
  canonicalJson(recipe) === canonicalJson(expected);

function items(data: StructuredData, kind: string): CitationTargetItem[] {
  const ref = (selector: Record<string, string>): CitationTargetRef => ({
    kind,
    version: 1,
    selector,
  });
  switch (kind) {
    case 'artifact':
      return [{ target: ref({}), label: 'Default view' }];
    case 'view':
      return [...(data.views ?? []).map((v) => ({ target: ref({ viewId: v.id }), label: v.name }))];
    case 'row':
      return data.rows.map((r) => ({ target: ref({ rowId: r.id }), label: rowLabel(data, r) }));
    case 'column':
      return data.columns.map((c) => ({ target: ref({ columnId: c.id }), label: c.name }));
    case 'cell':
      return data.columns
        .filter((c) => ['number', 'formula'].includes(c.type))
        .flatMap((c) =>
          data.rows.map((r) => ({
            target: ref({ rowId: r.id, columnId: c.id }),
            label: `${rowLabel(data, r)} · ${c.name}`.slice(0, 256),
          })),
        );
    default:
      return [];
  }
}

/**
 * The Data citation source. Pass it to `checkedCitationSource` with `dataCitationProvides`; the
 * Host gives the pinned renderer.
 */
export function createDataCitationSource(renderer: DataCitationRenderer): CitationSourceAdapter {
  const source: CitationSourceAdapter = {
    listTargets(snapshot, target, cursor) {
      const data = dataOf(snapshot);
      const all = items(data, target.kind).map((item) => ({
        ...item,
        label: item.label.slice(0, 256),
      }));
      const start = cursor === undefined ? 0 : Number(cursor);
      if (!Number.isSafeInteger(start) || start < 0 || start > all.length)
        throw new Error('Invalid cursor');
      const end = start + dataCitationLimits.pageSize;
      return { items: all.slice(start, end), ...(end < all.length ? { next: String(end) } : {}) };
    },
    checkSelector(snapshot, target) {
      const r = resolve(dataOf(snapshot), target);
      return 'problems' in r ? r.problems : [];
    },
    async project(snapshot, request, signal): Promise<CitationProjection> {
      const r = resolve(dataOf(snapshot), request.target);
      if ('problems' in r) throw new Error(`Cannot cite this target: ${r.problems[0]}`);
      if (r.model.kind === 'quantity') {
        if (request.usage !== 'value' || !sameRecipe(request.recipe, DATA_QUANTITY_RECIPE))
          throw new Error('Unsupported quantity request');
        return { bytes: quantityFormat.encode(r.model.value), requires: [] };
      }
      if (request.usage !== 'display' || !sameRecipe(request.recipe, DATA_IMAGE_RECIPE))
        throw new Error('Unsupported image request');
      const drawn = r.model.kind === 'chart' ? r.model : tableSvg(r.model);
      const bytes = await renderer.render(drawn.svg, drawn.width, drawn.height, signal);
      return { bytes, requires: renderer.requires };
    },
    compareTargets(before, after, target): CitationTargetComparison {
      const a = dataOf(before),
        b = dataOf(after);
      if (!exists(b, target)) return 'removed';
      if (!exists(a, target)) return 'unknown';
      const x = resolve(a, target),
        y = resolve(b, target);
      return canonicalJson(x) === canonicalJson(y) ? 'same' : 'changed';
    },
  };
  return Object.freeze(source);
}
