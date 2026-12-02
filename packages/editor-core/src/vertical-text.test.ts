import { describe, expect, it } from 'vitest';
import { layoutGridText, parseRubyNotation, verticalGlyphKind } from './vertical-text';
import {
  drawingPrimitives,
  gridTextExtent,
  gridTextLayout,
  serializeSvg,
  type Drawing,
} from './drawing';

const box = { x: 0, y: 0, width: 200, height: 260 };
const text = (l: ReturnType<typeof layoutGridText>) =>
  l.lines.map((line) => line.glyphs.map((g) => g.text).join(''));

describe('#20 ruby notation', () => {
  it('reads explicit and kanji-run ruby and removes the notation', () => {
    expect(parseRubyNotation('｜小人国《リリパット》の王')).toEqual({
      plain: '小人国の王',
      source: [1, 2, 3, 11, 12],
      ruby: [{ start: 0, end: 3, text: 'リリパット' }],
    });
    expect(parseRubyNotation('巨人《きょじん》が|来た《きた》')).toEqual({
      plain: '巨人が来た',
      source: [0, 1, 8, 10, 11],
      ruby: [
        { start: 0, end: 2, text: 'きょじん' },
        { start: 3, end: 5, text: 'きた' },
      ],
    });
    // Brackets without a base stay as written
    expect(parseRubyNotation('《題》').ruby).toEqual([]);
  });
});

describe('#20 vertical writing', () => {
  it('sets columns right to left, top to bottom, with kinsoku', () => {
    const l = layoutGridText('あいうえおかきくけこ。さしす', box, {
      vertical: true,
      fontSize: 20,
      padding: 0,
    });
    // 260 / 20 = 13 cells; 。 hangs at the end of the first column instead of starting the next
    expect(text(l)).toEqual(['あいうえおかきくけこ。さし', 'す']);
    const [first, second] = l.lines;
    expect(first.glyphs[0].x).toBeGreaterThan(second.glyphs[0].x);
    expect(first.glyphs[0].y).toBeLessThan(first.glyphs[1].y);
    expect(first.glyphs[0].x).toBe(200 - 10);
  });

  it('turns brackets and long vowels, raises 、。, stands two digits upright', () => {
    expect(['「', 'ー', 'A', '、', 'ゃ', '人'].map(verticalGlyphKind)).toEqual([
      'rotated',
      'rotated',
      'rotated',
      'punctuation',
      'small',
      'plain',
    ]);
    const l = layoutGridText('第12話', box, { vertical: true, fontSize: 20, padding: 0 });
    expect(l.lines[0].glyphs.map((g) => [g.text, g.kind])).toEqual([
      ['第', 'plain'],
      ['12', 'upright'],
      ['話', 'plain'],
    ]);
  });

  it('stands up to three digits and !? marks upright in one cell (縦中横)', () => {
    const l = layoutGridText(
      'あと120分!?2026年!!!',
      { x: 0, y: 0, width: 40, height: 600 },
      {
        vertical: true,
        fontSize: 20,
        padding: 0,
      },
    );
    expect(l.lines[0].glyphs.map((g) => [g.text, g.kind, g.advance])).toEqual([
      ['あ', 'plain', 20],
      ['と', 'plain', 20],
      ['120', 'upright', 20],
      ['分', 'plain', 20],
      ['!?', 'upright', 20],
      // Four digits or more lie on their side, digit by digit
      ['2', 'rotated', 11.6],
      ['0', 'rotated', 11.6],
      ['2', 'rotated', 11.6],
      ['6', 'rotated', 11.6],
      ['年', 'plain', 20],
      ['!!', 'upright', 20],
      ['!', 'upright', 20],
    ]);
  });

  it('draws an upright group at the full font size fitted into one cell', () => {
    const d = {
      id: 'tcy',
      kind: 'text',
      bounds: { x: 0, y: 0, width: 60, height: 200 },
      fill: '#000',
      stroke: 'none',
      strokeWidth: 0,
      rotation: 0,
      text: '30分!?',
      typography: { fontSize: 34, padding: 0, writingMode: 'vertical-rl' },
    } as Drawing;
    const svg = serializeSvg(drawingPrimitives(d, 'tcy'));
    for (const group of ['30', '!?']) {
      const tag = svg.match(new RegExp(`<text [^>]*>${group.replace('?', '\\?')}</text>`))![0];
      expect(tag).not.toContain('font-size');
      expect(tag).not.toContain('rotate');
      expect(tag).toContain('textLength="31.28"');
    }
  });

  it('does not start a column with an upright !? group', () => {
    const l = layoutGridText('あいう!?', box, { vertical: true, fontSize: 20, padding: 0 });
    const narrow = layoutGridText(
      'あいう!?',
      { x: 0, y: 0, width: 200, height: 60 },
      {
        vertical: true,
        fontSize: 20,
        padding: 0,
      },
    );
    expect(text(l)).toEqual(['あいう!?']);
    expect(text(narrow).every((line) => !line.startsWith('!'))).toBe(true);
  });

  it('places ruby beside its base and keeps the base on one column', () => {
    const l = layoutGridText('あいうえおかきくけこさし｜巨人《きょじん》', box, {
      vertical: true,
      fontSize: 20,
      padding: 0,
    });
    expect(text(l)).toEqual(['あいうえおかきくけこさし', '巨人']);
    const base = l.lines[1].glyphs;
    expect(l.ruby.map((r) => r.text).join('')).toBe('きょじん');
    for (const r of l.ruby) expect(r.x).toBeGreaterThan(base[0].x + 10);
    // The reading is centred on its base
    const mid = (l.ruby[0].y + l.ruby.at(-1)!.y) / 2;
    expect(mid).toBeCloseTo((base[0].y + base[1].y) / 2);
  });

  it('shrinks to fit, centres the block, and puts horizontal ruby above the base', () => {
    const long = 'あ'.repeat(200);
    const fit = layoutGridText(long, box, { vertical: true, fontSize: 28, padding: 0, fit: true });
    expect(fit.fontSize).toBeLessThan(28);
    expect(fit.across).toBeLessThanOrEqual(200);
    const centred = layoutGridText('あい', box, {
      vertical: true,
      fontSize: 20,
      padding: 0,
      align: 'center',
    });
    expect(centred.lines[0].glyphs[0].x).toBeCloseTo(100);
    const flat = layoutGridText('｜漢字《かんじ》', box, {
      vertical: false,
      fontSize: 20,
      padding: 0,
    });
    expect(flat.ruby.every((r) => r.y < flat.lines[0].glyphs[0].y)).toBe(true);
  });

  it('draws the same glyphs in every SVG output', () => {
    const d: Drawing = {
      id: 'balloon-text',
      kind: 'text',
      bounds: box,
      text: '「巨人《きょじん》だ！」',
      fill: '#111',
      typography: { fontSize: 20, writingMode: 'vertical-rl' },
    } as Drawing;
    const svg = serializeSvg(drawingPrimitives(d, 'x'));
    expect(svg).toContain('data-writing-mode="vertical-rl"');
    expect(svg).toContain('aria-label="「巨人だ！」"');
    expect(svg).toContain('rotate(90');
    expect(svg).toContain('>き</text>');
    expect(svg).not.toContain('《');
  });

  it('keeps readings inside the box, fits a long base, survives no advance (Codex on #29)', () => {
    const l = layoutGridText('漢字《かんじ》', box, { vertical: true, fontSize: 28 });
    for (const r of l.ruby) expect(r.x + r.size / 2).toBeLessThanOrEqual(box.width + 1e-6);
    const flat = layoutGridText('｜漢字《かんじ》', box, { vertical: false, fontSize: 28 });
    for (const r of flat.ruby) expect(r.y - r.size / 2).toBeGreaterThanOrEqual(-1e-6);
    // A reading longer than its base at the start of the line stays inside the box too.
    for (const vertical of [true, false]) {
      const over = layoutGridText('志《こころざし》', box, { vertical, fontSize: 28 });
      expect(over.ruby).toHaveLength(5);
      for (const r of over.ruby) {
        const along = vertical ? r.y : r.x;
        expect(along - r.size / 2).toBeGreaterThanOrEqual(-1e-6);
        expect(along + r.size / 2).toBeLessThanOrEqual((vertical ? box.height : box.width) + 1e-6);
      }
    }
    // Neighbouring readings longer than their bases do not overlap (Codex on #29).
    for (const vertical of [true, false]) {
      const pair = layoutGridText('志《こころざし》志《こころざし》', box, {
        vertical,
        fontSize: 28,
      });
      expect(pair.ruby).toHaveLength(10);
      const along = pair.ruby.map((r) => (vertical ? r.y : r.x));
      for (let k = 1; k < along.length; k++)
        expect(along[k]! - along[k - 1]!).toBeGreaterThanOrEqual(
          (pair.ruby[k]!.size + pair.ruby[k - 1]!.size) / 2 - 1e-6,
        );
    }
    // A long reading after a short one stays after it (Codex on #29).
    for (const vertical of [true, false]) {
      const l = layoutGridText('日《ひ》志《こころざしの》', box, { vertical, fontSize: 28 });
      const along = l.ruby.map((r) => (vertical ? r.y : r.x));
      expect(l.ruby[0]!.text).toBe('ひ');
      for (let k = 1; k < along.length; k++) expect(along[k]!).toBeGreaterThan(along[k - 1]!);
    }
    // An unbreakable base longer than the column shrinks until it fits the column.
    const tall = { x: 0, y: 0, width: 200, height: 100 };
    const fit = layoutGridText('｜あいうえおかきくけこ《よみ》', tall, {
      vertical: true,
      fontSize: 28,
      fit: true,
    });
    expect(fit.fontSize).toBeLessThan(28);
    expect(fit.along).toBeLessThanOrEqual(100 - 8 + 1e-6);
    // A letter spacing of minus the font size still lays out.
    expect(() =>
      layoutGridText('台詞', box, { vertical: true, fontSize: 28, letterSpacing: -28 }),
    ).not.toThrow();
  });

  it("keeps the box's underline and strike on grid text (Codex on #29)", () => {
    const lines = (writingMode?: 'vertical-rl') => {
      const d = {
        id: 't',
        kind: 'text',
        bounds: box,
        text: '漢字《かんじ》',
        fill: '#111',
        typography: { fontSize: 20, underline: true, strike: true, writingMode },
      } as unknown as Drawing;
      const svg = serializeSvg(drawingPrimitives(d, 'x'));
      expect(svg).toContain('data-text-decoration="underline line-through"');
      return [
        ...svg.matchAll(/<line x1="([\d.-]+)" y1="([\d.-]+)" x2="([\d.-]+)" y2="([\d.-]+)"/g),
      ].map((m) => m.slice(1).map(Number));
    };
    // Horizontal: two lines along the row, 2 cells long
    const row = lines();
    expect(row).toHaveLength(2);
    for (const [x1, y1, x2, y2] of row) {
      expect(y1).toBe(y2);
      expect(x2 - x1).toBeCloseTo(40);
    }
    // Vertical: two lines down the column
    const column = lines('vertical-rl');
    expect(column).toHaveLength(2);
    for (const [x1, y1, x2, y2] of column) {
      expect(x1).toBe(x2);
      expect(y2 - y1).toBeCloseTo(40);
    }
    // No decoration, no lines
    const plain = serializeSvg(
      drawingPrimitives(
        { id: 't', kind: 'text', bounds: box, text: '漢字《かんじ》', fill: '#111' } as Drawing,
        'x',
      ),
    );
    expect(plain).not.toContain('<line');
  });

  it('keeps formatted horizontal runs on the ordinary layout', () => {
    const d = {
      id: 't',
      kind: 'text',
      bounds: box,
      text: '漢字《かんじ》と太字',
      fill: '#111',
      typography: { fontSize: 20 },
      runs: [{ text: '漢字《かんじ》と' }, { text: '太字', style: { color: '#c00' } }],
    } as unknown as Drawing;
    const svg = serializeSvg(drawingPrimitives(d, 'x'));
    expect(svg).not.toContain('data-writing-mode');
    expect(svg).toContain('#c00');
  });

  it('keeps plain runs on the grid and bullets on a grid list (Codex on #29)', () => {
    const d = {
      id: 't',
      kind: 'text',
      bounds: box,
      text: '漢字《かんじ》',
      fill: '#111',
      typography: { fontSize: 20 },
      runs: [{ text: '漢字《かんじ》' }],
    } as unknown as Drawing;
    const svg = serializeSvg(drawingPrimitives(d, 'x'));
    expect(svg).toContain('data-writing-mode');
    expect(svg).not.toContain('《');
    const list = serializeSvg(
      drawingPrimitives({ ...d, typography: { fontSize: 20, list: true } } as Drawing, 'x'),
    );
    expect(list).toContain('•');
  });

  it('keeps run formatting on vertical text (Codex on #37)', () => {
    const d = {
      id: 't',
      kind: 'text',
      bounds: box,
      text: '巨人《きょじん》が来た',
      fill: '#111',
      typography: { fontSize: 20, writingMode: 'vertical-rl' },
      runs: [
        { text: '巨人《きょじん》' },
        { text: 'が', style: { bold: true, color: '#c00', underline: true } },
        { text: '来た', style: { fontSize: 30, italic: true, fontFamily: 'serif' } },
      ],
    } as unknown as Drawing;
    const svg = serializeSvg(drawingPrimitives(d, 'x'));
    expect(svg).toContain('data-writing-mode="vertical-rl"');
    const glyph = (g: string) => svg.match(new RegExp(`<text[^>]*>${g}</text>`))?.[0] ?? '';
    expect(glyph('が')).toContain('font-weight="700"');
    expect(glyph('が')).toContain('fill="#c00"');
    expect(glyph('来')).toContain('font-size="30"');
    expect(glyph('来')).toContain('font-style="italic"');
    expect(glyph('来')).toContain('font-family="serif"');
    expect(glyph('巨')).not.toContain('font-weight');
    // Only が is underlined, in its own colour.
    expect(svg).toContain('data-text-decoration="underline"');
    expect(svg.match(/<line[^>]*stroke="#c00"/g)).toHaveLength(1);
    // A list's bullets do not shift the runs onto other glyphs.
    const list = serializeSvg(
      drawingPrimitives(
        { ...d, typography: { fontSize: 20, writingMode: 'vertical-rl', list: true } } as Drawing,
        'x',
      ),
    );
    expect(list.match(/<text[^>]*>が<\/text>/)?.[0]).toContain('font-weight="700"');
    expect(list.match(/<text[^>]*>•<\/text>/)?.[0]).not.toContain('font-weight');
  });

  it('gives larger runs their room and keeps digit groups within a run (Codex on #38)', () => {
    const d = {
      id: 't',
      kind: 'text',
      bounds: { x: 0, y: 0, width: 100, height: 100 },
      text: '天地',
      fill: '#111',
      typography: { fontSize: 20, writingMode: 'vertical-rl', overflow: 'fit' },
      runs: [{ text: '天地', style: { fontSize: 60 } }],
    } as unknown as Drawing;
    const l = gridTextLayout(d);
    const [a, b] = l.lines.flatMap((line) => line.glyphs);
    const drawn = (l.fontSize * 60) / 20;
    // Glyphs as large as drawn do not overlap, and fit keeps them in the box.
    expect(Math.abs(b!.y - a!.y)).toBeGreaterThanOrEqual(drawn - 1e-6);
    for (const g of [a!, b!]) {
      expect(g.y - drawn / 2).toBeGreaterThanOrEqual(-1e-6);
      expect(g.y + drawn / 2).toBeLessThanOrEqual(100 + 1e-6);
      expect(g.x - drawn / 2).toBeGreaterThanOrEqual(-1e-6);
    }
    const digits = {
      ...d,
      text: '第12話',
      typography: { fontSize: 20, writingMode: 'vertical-rl' },
      runs: [{ text: '第' }, { text: '1', style: { bold: true, color: '#c00' } }, { text: '2話' }],
    } as unknown as Drawing;
    const glyphs = gridTextLayout(digits).lines.flatMap((line) => line.glyphs.map((g) => g.text));
    expect(glyphs).toEqual(['第', '1', '2', '話']);
    const svg = serializeSvg(drawingPrimitives(digits, 'x'));
    expect(svg.match(/<text[^>]*>1<\/text>/)?.[0]).toContain('fill="#c00"');
    expect(svg.match(/<text[^>]*>2<\/text>/)?.[0]).not.toContain('#c00');
    // Without runs, the two digits still stand together.
    expect(
      gridTextLayout({ ...digits, runs: undefined } as Drawing).lines.flatMap((line) =>
        line.glyphs.map((g) => g.text),
      ),
    ).toEqual(['第', '12', '話']);
  });

  it('reserves only the room of runs smaller than the box font (Codex on #38)', () => {
    const d = {
      id: 't',
      kind: 'text',
      bounds: { x: 0, y: 0, width: 20, height: 20 },
      text: '天',
      fill: '#111',
      typography: { fontSize: 60, writingMode: 'vertical-rl', overflow: 'fit' },
      runs: [{ text: '天', style: { fontSize: 10 } }],
    } as unknown as Drawing;
    const l = gridTextLayout(d);
    // The 10px glyph already fits the 12×12 inside of the box: fit leaves it as it is.
    expect((l.fontSize * 10) / 60).toBeCloseTo(10, 6);
  });

  it('keeps letter spacing apart from run sizes, and lays out long text (Codex on #38)', () => {
    const base = { id: 't', kind: 'text', fill: '#111' };
    const spaced = {
      ...base,
      bounds: { x: 0, y: 0, width: 80, height: 148 },
      typography: { fontSize: 20, letterSpacing: 10, writingMode: 'vertical-rl', overflow: 'fit' },
      text: '天地',
      runs: [{ text: '天地', style: { fontSize: 60 } }],
    } as unknown as Drawing;
    const l = gridTextLayout(spaced);
    expect((l.fontSize * 60) / 20).toBeCloseTo(60, 6);
    expect(l.lines[0].glyphs.map((g) => g.advance)).toEqual([70, 70]);
    const long = '天'.repeat(130_000);
    const big = {
      ...base,
      bounds: { x: 0, y: 0, width: 2000, height: 2000 },
      typography: { fontSize: 20, writingMode: 'vertical-rl' },
      text: long,
      runs: [{ text: long, style: { fontSize: 20 } }],
    } as unknown as Drawing;
    expect(() => gridTextLayout(big)).not.toThrow();
  });

  it('leaves line breaks out of the run sizes (Codex on #38)', () => {
    const d = {
      id: 't',
      kind: 'text',
      fill: '#111',
      bounds: { x: 0, y: 0, width: 40, height: 20 },
      typography: { fontSize: 60, writingMode: 'vertical-rl', overflow: 'fit' },
      text: '天\n地',
      runs: [
        { text: '天', style: { fontSize: 10 } },
        { text: '\n' },
        { text: '地', style: { fontSize: 10 } },
      ],
    } as unknown as Drawing;
    const l = gridTextLayout(d);
    expect((l.fontSize * 10) / 60).toBeCloseTo(10, 6);
    expect(l.lines.filter((line) => line.glyphs.length)).toHaveLength(2);
  });

  it('breaks and annotates small runs at their own size (Codex on #38)', () => {
    const base = {
      id: 't',
      kind: 'text',
      fill: '#111',
      typography: { fontSize: 60, writingMode: 'vertical-rl', overflow: 'fit' },
    };
    const col = {
      ...base,
      bounds: { x: 0, y: 0, width: 100, height: 40 },
      text: '天地玄黄宇宙',
      runs: [{ text: '天地玄黄宇宙', style: { fontSize: 10 } }],
    } as unknown as Drawing;
    const l = gridTextLayout(col);
    const drawn = (l.fontSize * 10) / 60;
    expect(drawn).toBeCloseTo(10, 6);
    for (const g of l.lines.flatMap((line) => line.glyphs))
      expect(g.y + drawn / 2).toBeLessThanOrEqual(40 + 1e-6);
    const ruby = {
      ...base,
      bounds: { x: 0, y: 0, width: 100, height: 100 },
      typography: { fontSize: 60, writingMode: 'vertical-rl' },
      text: '天《てん》',
      runs: [{ text: '天《てん》', style: { fontSize: 10 } }],
    } as unknown as Drawing;
    const r = gridTextLayout(ruby);
    // Readings at half the drawn size, inside the room the layout reports.
    for (const x of r.ruby) {
      expect(x.size).toBeLessThanOrEqual(5 + 1e-6);
      expect(x.x + x.size / 2).toBeLessThanOrEqual(100 + 1e-6);
    }
  });

  it('moves punctuation by its own size (Codex on #38)', () => {
    const d = {
      id: 't',
      kind: 'text',
      bounds: { x: 0, y: 0, width: 200, height: 100 },
      text: '。',
      fill: '#111',
      typography: { fontSize: 60, writingMode: 'vertical-rl' },
      runs: [{ text: '。', style: { fontSize: 10 } }],
    } as unknown as Drawing;
    const g = gridTextLayout(d).lines[0]!.glyphs[0]!;
    const svg = serializeSvg(drawingPrimitives(d, 'x'));
    const m = svg.match(/<text[^>]*x="([-\d.]+)"[^>]*y="([-\d.]+)"[^>]*>。<\/text>/)!;
    expect(Number(m[1]) - g.x).toBeCloseTo(5.5, 6);
    expect(Number(m[2])).toBeGreaterThan(0);
  });

  it('fits a run much larger than the box font (Codex on #38)', () => {
    const d = {
      id: 't',
      kind: 'text',
      bounds: { x: 0, y: 0, width: 100, height: 100 },
      text: '天地',
      fill: '#111',
      typography: { fontSize: 20, writingMode: 'vertical-rl', overflow: 'fit' },
      runs: [{ text: '天地', style: { fontSize: 200 } }],
    } as unknown as Drawing;
    const l = gridTextLayout(d);
    const drawn = (l.fontSize * 200) / 20;
    expect(drawn).toBeGreaterThanOrEqual(8);
    for (const g of l.lines.flatMap((line) => line.glyphs)) {
      expect(g.x - drawn / 2).toBeGreaterThanOrEqual(-1e-6);
      expect(g.x + drawn / 2).toBeLessThanOrEqual(100 + 1e-6);
      expect(g.y - drawn / 2).toBeGreaterThanOrEqual(-1e-6);
      expect(g.y + drawn / 2).toBeLessThanOrEqual(100 + 1e-6);
    }
  });

  it('underlines and measures run glyphs at their own size (Codex on #38)', () => {
    const d = {
      id: 't',
      kind: 'text',
      bounds: { x: 0, y: 0, width: 100, height: 100 },
      text: '天',
      fill: '#111',
      typography: { fontSize: 20, writingMode: 'vertical-rl', underline: true, overflow: 'expand' },
      runs: [{ text: '天', style: { fontSize: 200 } }],
    } as unknown as Drawing;
    const g = gridTextLayout(d).lines[0]!.glyphs[0]!;
    const svg = serializeSvg(drawingPrimitives(d, 'x'));
    const x1 = Number(svg.match(/<line[^>]*x1="([-\d.]+)"/)?.[1]);
    expect(x1 - g.x).toBeCloseTo(200 * 0.55, 6);
    const e = gridTextExtent(d);
    expect(e.x).toBeLessThanOrEqual(g.x - 100);
    expect(e.y + e.height).toBeGreaterThanOrEqual(g.y + 100);
  });

  it('keeps a keycap emoji whole instead of standing its digit upright (Codex on #29)', () => {
    const l = layoutGridText('第1️⃣話12', box, { vertical: true, fontSize: 28 });
    expect(l.lines.flatMap((line) => line.glyphs.map((g) => g.text))).toEqual([
      '第',
      '1️⃣',
      '話',
      '12',
    ]);
  });

  it('keeps a reading on a digit that starts or ends inside an upright pair (Codex on #29)', () => {
    for (const [notation, readings] of [
      ['1｜2《に》', ['に']],
      ['｜1《いち》｜2《に》', ['いち', 'に']],
    ] as const) {
      const l = layoutGridText(notation, box, { vertical: true, fontSize: 20, padding: 0 });
      expect(l.ruby.map((r) => r.text).join('')).toBe(readings.join(''));
      expect(text(l).join('')).toBe('12');
    }
  });
});
