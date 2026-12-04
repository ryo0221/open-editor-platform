import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  checkedCitationSource,
  defaultRepresentationRegistry,
  IMAGE_PNG_REPRESENTATION,
  imagePngFormat,
  QUANTITY_REPRESENTATION,
  quantityFormat,
} from '@editor-platform/artifact-references/citations';
import type { CitationTargetRef, ReferenceSnapshot } from '@editor-platform/extension-contract';
import {
  createDataCitationSource,
  DATA_IMAGE_RECIPE,
  DATA_QUANTITY_RECIPE,
  dataCitationProvides,
} from './citation-source';
import { isStructuredData, setColumnUnit, type StructuredData } from './model';
import { guardDataCommand } from './session';

/** A valid PNG of the given size (the renderer's output stands in for resvg here). */
function png(width: number, height: number) {
  const table = Array.from({ length: 256 }, (_, n) => {
    for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
    return n >>> 0;
  });
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    out.set(new TextEncoder().encode(type), 4);
    out.set(data, 8);
    let c = 0xffffffff;
    for (let i = 4; i < 8 + data.length; i++) c = table[(c ^ out[i]) & 255] ^ (c >>> 8);
    view.setUint32(8 + data.length, (c ^ 0xffffffff) >>> 0);
    return out;
  };
  const ihdr = new Uint8Array(13);
  new DataView(ihdr.buffer).setUint32(0, width);
  new DataView(ihdr.buffer).setUint32(4, height);
  ihdr.set([8, 6, 0, 0, 0], 8);
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', new Uint8Array(deflateSync(new Uint8Array(height * (1 + width * 4))))),
    chunk('IEND', new Uint8Array()),
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const requires = [
  { name: 'resvg-wasm', digest: 'a'.repeat(64) },
  { name: 'font:Noto Sans JP', digest: 'b'.repeat(64) },
];
function setup() {
  const drawn: { svg: string; width: number; height: number }[] = [];
  const adapter = createDataCitationSource({
    async render(svg, width, height) {
      drawn.push({ svg, width, height });
      return png(width, height);
    },
    requires,
  });
  const source = checkedCitationSource(adapter, {
    domain: 'data',
    provides: dataCitationProvides,
    validate: isStructuredData,
    registry: defaultRepresentationRegistry(),
  });
  return { source, drawn };
}
const data = (): StructuredData => ({
  schemaVersion: 4,
  columns: [
    { id: 'name', name: 'Part', type: 'text' },
    { id: 'mass', name: 'Mass', type: 'number', unit: 'kg' },
    { id: 'count', name: 'Count', type: 'number' },
    { id: 'price', name: 'Price', type: 'number', format: 'currency', currency: 'JPY' },
    {
      id: 'total',
      name: 'Total',
      type: 'formula',
      formula: 'Count * Price',
      format: 'currency',
      currency: 'JPY',
    },
    { id: 'share', name: 'Share', type: 'number', format: 'percent' },
  ],
  rows: [
    { id: 'r1', values: { name: 'Bolt', mass: 12.5, count: 4, price: 120, share: 0.4 } },
    { id: 'r2', values: { name: 'Nut', mass: 0.25, count: 10, price: null, share: 0.6 } },
  ],
  views: [
    {
      id: 'v-chart',
      name: 'Mass chart',
      projection: 'Chart',
      search: '',
      sorts: [],
      filters: [],
      filterMode: 'and',
      groupBy: '',
      hidden: [],
      widths: {},
      frozen: 1,
      chart: {
        type: 'bar',
        x: 'name',
        y: 'mass',
        aggregate: 'sum',
        sort: 'label',
        legend: true,
        labels: true,
        format: 'number',
      },
      timeline: { start: '', end: '', group: '', scale: 'week', from: '', to: '' },
      summary: { columnId: 'mass', aggregate: 'sum' },
      cardFields: [],
      widgets: [],
    },
  ],
});
const snapshot = (content: StructuredData, revision = 1): ReferenceSnapshot => ({
  artifactId: 'parts',
  domain: 'data',
  versionId: `v${revision}`,
  revision,
  contentHash: String(revision).repeat(64).slice(0, 64),
  content,
  dependencies: [],
});
const target = (kind: string, selector: Record<string, string>): CitationTargetRef => ({
  kind,
  version: 1,
  selector,
});
const cell = (rowId: string, columnId: string) => target('cell', { rowId, columnId });
const quantity = async (
  source: ReturnType<typeof setup>['source'],
  t: CitationTargetRef,
  d = data(),
) => {
  const projection = await source.project(
    snapshot(d),
    {
      target: t,
      usage: 'value',
      representation: QUANTITY_REPRESENTATION,
      recipe: DATA_QUANTITY_RECIPE,
    },
    new AbortController().signal,
  );
  expect(projection.requires).toEqual([]);
  return quantityFormat.decode(projection.bytes);
};

describe('Data citation source (O2b)', () => {
  it('lists the declared targets by stable ID, and pages long lists', () => {
    const { source } = setup();
    const s = snapshot(data());
    expect(source.listTargets(s, { kind: 'artifact', version: 1 }).items).toEqual([
      { target: target('artifact', {}), label: 'Default view' },
    ]);
    expect(
      source.listTargets(s, { kind: 'view', version: 1 }).items.map((i) => i.target.selector),
    ).toEqual([{ viewId: 'v-chart' }]);
    expect(source.listTargets(s, { kind: 'row', version: 1 }).items.map((i) => i.label)).toEqual([
      'Bolt',
      'Nut',
    ]);
    // Cells only of number and formula columns
    expect(source.listTargets(s, { kind: 'cell', version: 1 }).items).toHaveLength(2 * 5);
    const many = data();
    many.rows = Array.from({ length: 150 }, (_, i) => ({
      id: `r${i}`,
      values: { name: `P${i}`, mass: i },
    }));
    const first = source.listTargets(snapshot(many), { kind: 'row', version: 1 });
    expect(first.items).toHaveLength(150);
    let cursor: string | undefined,
      pages = 0;
    const seen = new Set<string>();
    do {
      const page = source.listTargets(snapshot(many), { kind: 'cell', version: 1 }, cursor);
      for (const item of page.items) seen.add(JSON.stringify(item.target.selector));
      cursor = page.next;
      pages++;
    } while (cursor);
    expect([seen.size, pages]).toEqual([150 * 5, 4]);
    expect(() => source.listTargets(s, { kind: 'sheet', version: 1 })).toThrow(/Undeclared/);
  });

  it('cites a cell as an exact quantity with the column unit, currency or no dimension', async () => {
    const { source } = setup();
    expect(await quantity(source, cell('r1', 'mass'))).toEqual({
      amount: '12.5',
      unit: 'kg',
      scale: 1,
    });
    expect(await quantity(source, cell('r2', 'mass'))).toEqual({
      amount: '0.25',
      unit: 'kg',
      scale: 2,
    });
    expect(await quantity(source, cell('r1', 'count'))).toEqual({
      amount: '4',
      unit: 'dimensionless',
      scale: 0,
    });
    expect(await quantity(source, cell('r1', 'price'))).toEqual({
      amount: '120',
      unit: 'currency:JPY:0',
      scale: 0,
    });
    // A formula column is cited with its calculated value
    expect(await quantity(source, cell('r1', 'total'))).toEqual({
      amount: '480',
      unit: 'currency:JPY:0',
      scale: 0,
    });
    const usd = data();
    usd.columns[3] = { ...usd.columns[3], currency: 'USD', decimals: 2 };
    expect(await quantity(source, cell('r1', 'price'), usd)).toEqual({
      amount: '120',
      unit: 'currency:USD:2',
      scale: 2,
    });
  });

  it('refuses cells that are not quantities, and malformed selectors, before projecting', async () => {
    const { source } = setup();
    const s = snapshot(data());
    expect(source.checkSelector(s, cell('r1', 'name'))).toEqual([
      'only number and formula columns are quantities',
    ]);
    expect(source.checkSelector(s, cell('r1', 'share'))).toEqual([
      'a percent column is not a quantity',
    ]);
    expect(source.checkSelector(s, cell('r2', 'price'))).toEqual(['the cell is empty']);
    expect(source.checkSelector(s, cell('r9', 'mass'))).toEqual(['no such cell']);
    expect(source.checkSelector(s, target('row', { rowId: 'r1', extra: 'x' }))).toEqual([
      'selector must have exactly rowId',
    ]);
    expect(source.checkSelector(s, target('view', { viewId: 'gone' }))).toEqual(['no such view']);
    await expect(
      source.project(
        s,
        {
          target: cell('r1', 'share'),
          usage: 'value',
          representation: QUANTITY_REPRESENTATION,
          recipe: DATA_QUANTITY_RECIPE,
        },
        new AbortController().signal,
      ),
    ).rejects.toThrow(/selector/);
  });

  it('draws tables and charts with the pinned renderer and names its digests', async () => {
    const { source, drawn } = setup();
    const s = snapshot(data());
    const display = (t: CitationTargetRef) =>
      source.project(
        s,
        {
          target: t,
          usage: 'display',
          representation: IMAGE_PNG_REPRESENTATION,
          recipe: DATA_IMAGE_RECIPE,
        },
        new AbortController().signal,
      );
    const row = await display(target('row', { rowId: 'r1' }));
    expect(row.requires).toEqual(requires);
    expect(imagePngFormat.decode(row.bytes)).toMatchObject({
      width: drawn[0].width,
      height: drawn[0].height,
    });
    expect(drawn[0].svg).toContain('Bolt');
    expect(drawn[0].svg).not.toContain('Nut');
    await display(target('column', { columnId: 'mass' }));
    expect(drawn[1].svg).toContain('Mass');
    expect(drawn[1].svg).not.toContain('Bolt');
    await display(target('view', { viewId: 'v-chart' }));
    expect([drawn[2].width, drawn[2].height]).toEqual([900, 430]);
    await display(target('artifact', {}));
    expect(drawn[3].svg).toContain('Part');
    // Another recipe, or a cell as an image, is refused
    await expect(
      source.project(
        s,
        {
          target: target('artifact', {}),
          usage: 'display',
          representation: IMAGE_PNG_REPRESENTATION,
          recipe: { schema: 'oep.data.image', version: 1, value: { scale: 2 } },
        },
        new AbortController().signal,
      ),
    ).rejects.toThrow(/Unsupported/);
    await expect(
      source.project(
        s,
        {
          target: cell('r1', 'mass'),
          usage: 'display',
          representation: IMAGE_PNG_REPRESENTATION,
          recipe: DATA_IMAGE_RECIPE,
        },
        new AbortController().signal,
      ),
    ).rejects.toThrow(/Undeclared/);
  });

  it('cites a saved view named "default" as that view; the default view is the artifact target', async () => {
    const { source, drawn } = setup();
    const d = data();
    d.views = [{ ...d.views![0], id: 'default', name: 'Saved default' }];
    expect(source.checkSelector(snapshot(d), target('view', { viewId: 'default' }))).toEqual([]);
    await source.project(
      snapshot(d),
      {
        target: target('view', { viewId: 'default' }),
        usage: 'display',
        representation: IMAGE_PNG_REPRESENTATION,
        recipe: DATA_IMAGE_RECIPE,
      },
      new AbortController().signal,
    );
    // The saved chart, not a new unfiltered grid.
    expect([drawn[0].width, drawn[0].height]).toEqual([900, 430]);
    const without = data();
    without.views = [];
    expect(source.checkSelector(snapshot(without), target('view', { viewId: 'default' }))).toEqual([
      'no such view',
    ]);
  });

  it('formats chart numbers in the pinned locale', async () => {
    const { source, drawn } = setup();
    const d = data();
    d.rows[0].values.mass = 1234.5;
    await source.project(
      snapshot(d),
      {
        target: target('view', { viewId: 'v-chart' }),
        usage: 'display',
        representation: IMAGE_PNG_REPRESENTATION,
        recipe: DATA_IMAGE_RECIPE,
      },
      new AbortController().signal,
    );
    expect(drawn[0].svg).toContain('1,234.5');
  });

  it('fits a table of the largest allowed size within the image format', async () => {
    const { source, drawn } = setup();
    const wide = data();
    wide.columns = Array.from({ length: 30 }, (_, i) => ({
      id: `c${i}`,
      name: `C${i}`,
      type: 'text' as const,
    }));
    wide.views = [];
    wide.rows = Array.from({ length: 100 }, (_, i) => ({ id: `r${i}`, values: { c0: `P${i}` } }));
    const projection = await source.project(
      snapshot(wide),
      {
        target: target('artifact', {}),
        usage: 'display',
        representation: IMAGE_PNG_REPRESENTATION,
        recipe: DATA_IMAGE_RECIPE,
      },
      new AbortController().signal,
    );
    expect(drawn[0].width).toBeLessThanOrEqual(4096);
    expect(drawn[0].height).toBeLessThanOrEqual(4096);
    expect(imagePngFormat.decode(projection.bytes).width).toBe(drawn[0].width);
  });

  it('refuses an image larger than the limits instead of cutting it', () => {
    const { source } = setup();
    const many = data();
    many.rows = Array.from({ length: 101 }, (_, i) => ({ id: `r${i}`, values: { name: `P${i}` } }));
    expect(source.checkSelector(snapshot(many), target('column', { columnId: 'name' }))).toEqual([
      'more than 100 rows; narrow the view',
    ]);
  });

  it('compares targets only by stable IDs', () => {
    const { source } = setup();
    const before = snapshot(data(), 1);
    const renamed = data();
    renamed.rows[1] = { ...renamed.rows[1], values: { ...renamed.rows[1].values, mass: 0.3 } };
    const after = snapshot(renamed, 2);
    expect(source.compareTargets(before, after, cell('r1', 'mass'))).toBe('same');
    expect(source.compareTargets(before, after, cell('r2', 'mass'))).toBe('changed');
    expect(source.compareTargets(before, after, target('row', { rowId: 'r1' }))).toBe('same');
    expect(source.compareTargets(before, after, target('column', { columnId: 'mass' }))).toBe(
      'changed',
    );
    // Removing a row with the same label at the same position is still a removal
    const removed = data();
    removed.rows = [removed.rows[0], { ...removed.rows[1], id: 'r3' }];
    expect(
      source.compareTargets(before, snapshot(removed, 3), target('row', { rowId: 'r2' })),
    ).toBe('removed');
    expect(source.compareTargets(before, snapshot(removed, 3), cell('r2', 'mass'))).toBe('removed');
  });
});

describe('Data column unit (U3 = A, schema 4)', () => {
  const plain = (): StructuredData => ({
    schemaVersion: 3,
    columns: [
      { id: 'name', name: 'Part', type: 'text' },
      { id: 'len', name: 'Length', type: 'number' },
      { id: 'price', name: 'Price', type: 'number', format: 'currency', currency: 'JPY' },
    ],
    rows: [{ id: 'r1', values: { name: 'Bolt', len: 30 } }],
  });
  it('setting a unit makes the table schema 4; older schemas never carry a unit', () => {
    const before = plain();
    const after = setColumnUnit('len', 'mm').apply(before);
    expect(after.schemaVersion).toBe(4);
    expect(after.columns[1].unit).toBe('mm');
    expect(isStructuredData(after)).toBe(true);
    expect(isStructuredData({ ...after, schemaVersion: 3 })).toBe(false);
    // Clearing keeps schema 4; the other bytes do not change
    const cleared = setColumnUnit('len', undefined).apply(after);
    expect(cleared.columns[1]).toEqual(before.columns[1]);
    expect(cleared.rows).toEqual(before.rows);
  });
  it('refuses a unit on text, currency or percent columns, and unknown units', () => {
    expect(() => setColumnUnit('name', 'mm').apply(plain())).toThrow(/Invalid unit/);
    expect(() => setColumnUnit('price', 'mm').apply(plain())).toThrow(/Invalid unit/);
    expect(() => setColumnUnit('len', 'furlong').apply(plain())).toThrow(/Invalid unit/);
    expect(() => setColumnUnit('len', 'currency:JPY:0').apply(plain())).toThrow(/Invalid unit/);
    expect(() => setColumnUnit('gone', 'mm').apply(plain())).toThrow(/deleted/);
  });
  it('accepts a unit on a General column (format "")', () => {
    const general = plain();
    general.columns[1].format = '' as never;
    expect(setColumnUnit('len', 'mm').apply(general).columns[1]).toMatchObject({
      format: '',
      unit: 'mm',
    });
  });
  it('sets and clears the unit of a read-only column through the session executor', () => {
    const locked = plain();
    locked.columns[1].readOnly = true;
    const set = guardDataCommand(setColumnUnit('len', 'mm')).apply(locked);
    expect(set.columns[1].unit).toBe('mm');
    expect(
      guardDataCommand(setColumnUnit('len', undefined)).apply(set).columns[1].unit,
    ).toBeUndefined();
  });
});
