import { escapeXml, unionBounds, type Bounds } from './geometry';
import { layoutTextRuns } from './text';
import {
  hasRubyNotation,
  layoutGridText,
  parseRubyNotation,
  type GridGlyph,
} from './vertical-text';
import { newId } from '@editor-platform/artifact-core';
export const defaultDrawingFontFamily = 'Noto Sans CJK JP, sans-serif';
export const shapeNames = [
  'rectangle',
  'rounded-rectangle',
  'ellipse',
  'triangle',
  'right-triangle',
  'diamond',
  'parallelogram',
  'trapezoid',
  'pentagon',
  'hexagon',
  'octagon',
  'star',
  'arrow-right',
  'arrow-left',
  'arrow-up',
  'arrow-down',
  'arrow-both',
  'chevron',
  'callout',
  'cloud',
  'line',
  'arrow',
  'double-arrow',
  'elbow',
  'curve',
] as const;
export type ShapeKind = (typeof shapeNames)[number];
export interface TextStyle {
  fontFamily?: string;
  fontSize?: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  color?: string;
  lineHeight?: number;
  letterSpacing?: number;
  align?: 'left' | 'center' | 'right';
  verticalAlign?: 'top' | 'middle' | 'bottom';
  padding?: number;
  list?: boolean;
  overflow?: 'clip' | 'expand' | 'fit';
  /** Vertical writing (縦書き): columns right to left, set on a cell grid. */
  writingMode?: 'horizontal-tb' | 'vertical-rl';
}
export interface TextRun {
  text: string;
  style?: TextStyle;
}
export interface VisualStyle {
  shape?: ShapeKind;
  stroke?: string;
  strokeWidth?: number;
  dash?: string;
  opacity?: number;
  radius?: number;
  rotation?: number;
  flipX?: boolean;
  flipY?: boolean;
  locked?: boolean;
  hidden?: boolean;
  typography?: TextStyle;
  runs?: TextRun[];
  imageFit?: 'fit' | 'fill';
  crop?: { x: number; y: number; scale: number };
  alt?: string;
  arrowhead?: 'none' | 'end' | 'both';
  /**
   * Where a straight line, arrow or double arrow runs in its box (#589): `horizontal` (the
   * default) left to right, `vertical` top to bottom, `down` top-left to bottom-right, `up`
   * bottom-left to top-right. Flip reverses it.
   */
  lineDirection?: LineDirection;
}
export const lineDirections = ['horizontal', 'vertical', 'down', 'up'] as const;
export type LineDirection = (typeof lineDirections)[number];
export interface SvgPrimitive {
  tag:
    | 'g'
    | 'path'
    | 'rect'
    | 'ellipse'
    | 'line'
    | 'text'
    | 'tspan'
    | 'image'
    | 'defs'
    | 'clipPath'
    | 'title';
  attrs: Record<string, string | number>;
  children?: Array<SvgPrimitive | string>;
}
const p = (
  tag: SvgPrimitive['tag'],
  attrs: SvgPrimitive['attrs'],
  children?: SvgPrimitive['children'],
): SvgPrimitive => ({ tag, attrs, children });
/** Rendering-only projection, created by each domain adapter. Never persisted as domain content. */
export interface Drawing extends VisualStyle {
  id: string;
  kind: 'shape' | 'text' | 'image' | 'group' | 'table' | 'chart' | 'freehand';
  bounds: Bounds;
  clipBounds?: (Bounds & {
    rotation?: number;
    shape?: ShapeKind;
    polygon?: Array<{ x: number; y: number }>;
    radius?: number;
    flipX?: boolean;
    flipY?: boolean;
  })[];
  text: string;
  fill: string;
  src?: string;
  /** A domain-owned vector projected to safe geometry, never executable SVG markup. */
  vector?: {
    viewBox: Bounds;
    paths: string[];
    provenance: { source: string; name: string; version: string; license: string };
  };
  /** Rendering-only structured path projection, with world paint extent. */
  path?: { d: string; fillRule: 'nonzero' | 'evenodd'; paintBounds: Bounds };
  /** Normalized convex outline; caller supplies the same clip for inside stroke. */
  polygon?: Array<{ x: number; y: number }>;
  points?: Array<{ x: number; y: number }>;
  table?: {
    rows: string[][];
    header?: boolean;
    merges?: { row: number; col: number; rows: number; cols: number }[];
    columnWidths?: number[];
    rowHeights?: number[];
  };
  chart?: {
    labels: string[];
    values: number[];
    type?: 'bar' | 'line' | 'pie';
    label?: string;
    legend?: boolean;
  };
}
/** Shared normalized vertices for convex native outlines (clockwise in SVG coordinates). */
export function convexShapePoints(kind: ShapeKind): number[][] | undefined {
  switch (kind) {
    case 'triangle':
      return [
        [0.5, 0],
        [1, 1],
        [0, 1],
      ];
    case 'right-triangle':
      return [
        [0, 0],
        [1, 1],
        [0, 1],
      ];
    case 'diamond':
      return [
        [0.5, 0],
        [1, 0.5],
        [0.5, 1],
        [0, 0.5],
      ];
    case 'parallelogram':
      return [
        [0.2, 0],
        [1, 0],
        [0.8, 1],
        [0, 1],
      ];
    case 'trapezoid':
      return [
        [0.2, 0],
        [0.8, 0],
        [1, 1],
        [0, 1],
      ];
    case 'pentagon':
    case 'hexagon':
    case 'octagon': {
      const count = kind === 'pentagon' ? 5 : kind === 'hexagon' ? 6 : 8;
      return Array.from({ length: count }, (_, i) => {
        const angle = -Math.PI / 2 + (i * 2 * Math.PI) / count;
        return [0.5 + Math.cos(angle) / 2, 0.5 + Math.sin(angle) / 2];
      });
    }
    default:
      return undefined;
  }
}
export function shapePath(
  kind: ShapeKind,
  w: number,
  h: number,
  direction?: LineDirection,
): string {
  const polygon = (points: number[][]) =>
    points.map((xy, i) => `${i ? 'L' : 'M'}${xy[0] * w} ${xy[1] * h}`).join(' ') + 'Z';
  const convex = convexShapePoints(kind);
  if (convex) return polygon(convex);
  switch (kind) {
    case 'star':
      return polygon(
        Array.from({ length: 10 }, (_, i) => {
          const a = -Math.PI / 2 + (i * 2 * Math.PI) / 10,
            r = i % 2 ? 0.22 : 0.5;
          return [0.5 + Math.cos(a) * r, 0.5 + Math.sin(a) * r];
        }),
      );
    case 'arrow-right':
      return polygon([
        [0, 0.25],
        [0.6, 0.25],
        [0.6, 0],
        [1, 0.5],
        [0.6, 1],
        [0.6, 0.75],
        [0, 0.75],
      ]);
    case 'arrow-left':
      return polygon([
        [1, 0.25],
        [0.4, 0.25],
        [0.4, 0],
        [0, 0.5],
        [0.4, 1],
        [0.4, 0.75],
        [1, 0.75],
      ]);
    case 'arrow-up':
      return polygon([
        [0.25, 1],
        [0.25, 0.4],
        [0, 0.4],
        [0.5, 0],
        [1, 0.4],
        [0.75, 0.4],
        [0.75, 1],
      ]);
    case 'arrow-down':
      return polygon([
        [0.25, 0],
        [0.25, 0.6],
        [0, 0.6],
        [0.5, 1],
        [1, 0.6],
        [0.75, 0.6],
        [0.75, 0],
      ]);
    case 'arrow-both':
      return polygon([
        [0, 0.5],
        [0.25, 0],
        [0.25, 0.3],
        [0.75, 0.3],
        [0.75, 0],
        [1, 0.5],
        [0.75, 1],
        [0.75, 0.7],
        [0.25, 0.7],
        [0.25, 1],
      ]);
    case 'chevron':
      return polygon([
        [0, 0],
        [0.65, 0],
        [1, 0.5],
        [0.65, 1],
        [0, 1],
        [0.35, 0.5],
      ]);
    case 'callout':
      return polygon([
        [0, 0],
        [1, 0],
        [1, 0.78],
        [0.45, 0.78],
        [0.2, 1],
        [0.2, 0.78],
        [0, 0.78],
      ]);
    case 'cloud':
      return `M ${w * 0.16} ${h * 0.78} C ${-w * 0.08} ${h * 0.78} ${-w * 0.02} ${h * 0.3} ${w * 0.2} ${h * 0.32} C ${w * 0.12} ${-h * 0.08} ${w * 0.65} ${-h * 0.08} ${w * 0.68} ${h * 0.23} C ${w * 1.02} ${h * 0.02} ${w * 1.15} ${h * 0.65} ${w * 0.88} ${h * 0.7} C ${w * 0.9} ${h * 1.08} ${w * 0.43} ${h * 1.02} ${w * 0.41} ${h * 0.82} C ${w * 0.32} ${h * 1.08} ${w * 0.1} ${h * 0.98} ${w * 0.16} ${h * 0.78} Z`;
    case 'line':
    case 'arrow':
    case 'double-arrow': {
      if (!direction || direction === 'horizontal') return `M0 ${h / 2} H${w}`;
      const [start, end] = straightLineEnds({ x: 0, y: 0, width: w, height: h }, direction);
      return `M${start.x} ${start.y} L${end.x} ${end.y}`;
    }
    case 'elbow':
      return `M0 0 H${w / 2} V${h} H${w}`;
    case 'curve':
      return `M0 ${h} C${w / 2} ${h} ${w / 2} 0 ${w} 0`;
    default:
      return `M0 0H${w}V${h}H0Z`;
  }
}
/** The start and end of a straight line, arrow or double arrow in `b` (#589). */
export function straightLineEnds(
  b: Bounds,
  direction: LineDirection = 'horizontal',
): [{ x: number; y: number }, { x: number; y: number }] {
  const { x, y, width: w, height: h } = b;
  if (direction === 'vertical')
    return [
      { x: x + w / 2, y },
      { x: x + w / 2, y: y + h },
    ];
  if (direction === 'down')
    return [
      { x, y },
      { x: x + w, y: y + h },
    ];
  if (direction === 'up')
    return [
      { x, y: y + h },
      { x: x + w, y },
    ];
  return [
    { x, y: y + h / 2 },
    { x: x + w, y: y + h / 2 },
  ];
}
/**
 * A 10 × 12 open head at `tip`, pointing along the unit vector `u`; `n` is the line's normal,
 * so both heads of a line list their sides in the same order.
 */
const arrowheadPath = (
  tip: { x: number; y: number },
  u: { x: number; y: number },
  n: { x: number; y: number },
) =>
  `M${tip.x - 10 * u.x - 6 * n.x} ${tip.y - 10 * u.y - 6 * n.y} L${tip.x} ${tip.y} L${tip.x - 10 * u.x + 6 * n.x} ${tip.y - 10 * u.y + 6 * n.y}`;
/**
 * The arrowhead paths of a line shape in `b` (absolute coordinates): at its end for an arrow
 * or `arrowhead: 'end' | 'both'`, and at its start for a double arrow or `'both'`. A straight
 * line's heads follow its `lineDirection` (#589).
 */
export function lineArrowheads(
  kind: ShapeKind,
  b: Bounds,
  style: Pick<VisualStyle, 'arrowhead' | 'lineDirection'>,
): string[] {
  const end =
    kind === 'arrow' ||
    kind === 'double-arrow' ||
    style.arrowhead === 'end' ||
    style.arrowhead === 'both';
  const start = kind === 'double-arrow' || style.arrowhead === 'both';
  const heads: string[] = [];
  const straight = kind === 'line' || kind === 'arrow' || kind === 'double-arrow';
  const [from, to] = straightLineEnds(b, straight ? style.lineDirection : 'horizontal');
  const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
  const u = { x: (to.x - from.x) / length, y: (to.y - from.y) / length };
  const n = { x: -u.y, y: u.x };
  if (end) {
    const tip = straight
      ? to
      : { x: b.x + b.width, y: kind === 'elbow' ? b.y + b.height : kind === 'curve' ? b.y : to.y };
    heads.push(arrowheadPath(tip, straight ? u : { x: 1, y: 0 }, straight ? n : { x: 0, y: 1 }));
  }
  if (start) heads.push(arrowheadPath(from, { x: -u.x, y: -u.y }, n));
  return heads;
}
export function shapePrimitives(
  kind: ShapeKind,
  b: Bounds,
  style: VisualStyle,
  fill: string,
): SvgPrimitive[] {
  const attrs = {
    fill,
    stroke: style.stroke ?? '#5b6472',
    'stroke-width': style.strokeWidth ?? 1,
    'stroke-dasharray': style.dash ?? '',
  };
  if (kind === 'ellipse')
    return [
      p('ellipse', {
        cx: b.x + b.width / 2,
        cy: b.y + b.height / 2,
        rx: b.width / 2,
        ry: b.height / 2,
        ...attrs,
      }),
    ];
  if (kind === 'rectangle' || kind === 'rounded-rectangle')
    return [
      p('rect', {
        ...b,
        rx: kind === 'rounded-rectangle' ? (style.radius ?? 16) : (style.radius ?? 0),
        ...attrs,
      }),
    ];
  const line = ['line', 'arrow', 'double-arrow', 'elbow', 'curve'].includes(kind);
  const children = [
    p('path', {
      d: shapePath(kind, b.width, b.height, style.lineDirection),
      transform: `translate(${b.x} ${b.y})`,
      ...attrs,
      fill: line ? 'none' : fill,
    }),
  ];
  for (const d of lineArrowheads(kind, b, style))
    children.push(
      p('path', {
        d,
        fill: 'none',
        stroke: attrs.stroke,
        'stroke-width': attrs['stroke-width'],
      }),
    );
  return children;
}
export function textLines(text: string, width: number, style: TextStyle = {}): string[] {
  const size = style.fontSize ?? 24,
    spacing = style.letterSpacing ?? 0,
    advance = (s: string) =>
      Array.from(s).reduce(
        (sum, char) =>
          sum +
          ((char.codePointAt(0) ?? 0) > 255 ? 1 : /[il.,' ]/.test(char) ? 0.3 : 0.58) * size +
          spacing,
        0,
      );
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '',
      used = 0;
    for (const token of paragraph.match(/[A-Za-z0-9_]+| +|./gu) ?? []) {
      const length = advance(token);
      if (used + length > width && line) {
        lines.push(line.trimEnd());
        line = '';
        used = 0;
        if (!token.trim()) continue;
      }
      if (length > width) {
        for (const char of token) {
          const n = advance(char);
          if (used + n > width && line) {
            lines.push(line);
            line = '';
            used = 0;
          }
          line += char;
          used += n;
        }
      } else {
        line += token;
        used += length;
      }
    }
    lines.push(line.trimEnd());
  }
  return lines;
}
/** The same calculated fit, line runs, padding and origins drive SVG and Office plans. */
export function layoutDrawingText(d: Drawing) {
  const s = d.typography ?? {},
    pad = s.padding ?? (d.kind === 'text' ? 4 : 10),
    b = d.bounds;
  let font = s.fontSize ?? (d.kind === 'text' ? 28 : 18);
  const original = font;
  const layout = () =>
    layoutTextRuns(
      d.text,
      d.runs?.map((r) => ({
        ...r,
        style: {
          ...r.style,
          fontSize: Math.max(8, ((r.style?.fontSize ?? original) * font) / original),
        },
      })),
      Math.max(1, b.width - pad * 2 - (s.list ? font : 0)),
      { ...s, fontSize: font },
    );
  let lines = layout();
  if (s.overflow === 'fit')
    while (font > 8 && lines.reduce((n, line) => n + line.height, 0) > b.height - pad * 2) {
      font--;
      lines = layout();
    }
  const total = lines.reduce((n, line) => n + line.height, 0);
  const start =
    b.y +
    pad +
    (s.verticalAlign === 'middle'
      ? (b.height - pad * 2 - total) / 2
      : s.verticalAlign === 'bottom'
        ? b.height - pad * 2 - total
        : 0);
  const x =
    s.align === 'center'
      ? b.x + b.width / 2
      : s.align === 'right'
        ? b.x + b.width - pad
        : b.x + pad;
  return { fontSize: font, padding: pad, lines, totalHeight: total, startY: start, x };
}
export type DrawingTextLayout = ReturnType<typeof layoutDrawingText>;
export interface DrawingRenderOptions {
  /** Screen rendering may omit lines outside the existing clip, retaining font overscan.
   * Native text/layout and the default export primitives always retain the full content. */
  visibleTextOnly?: boolean;
  /**
   * Screen pixels per drawing unit, for screen rendering only (#124). Detail that would paint
   * under half a pixel is left out: text whose largest font is that small, and painted
   * drawings whose box is that small both ways. Omitted, every detail is kept (exports).
   */
  screenScale?: number;
}
/** Below this many screen pixels, text or a whole drawing is too small to see. */
const hiddenBelowPixels = 0.5;
function largestFont(d: Drawing) {
  const s = d.typography ?? {};
  return Math.max(
    s.fontSize ?? (d.kind === 'text' ? 28 : 18),
    ...(d.runs ?? []).map((run) => run.style?.fontSize ?? 0),
  );
}
/**
 * Vertical text, and horizontal text with ruby, are drawn on the cell grid. Horizontal text with
 * formatted runs keeps the ordinary layout, which draws its runs (ruby notation then shows as
 * typed), so adding a reading never drops formatting (Codex on #29).
 */
export const usesGridText = (d: Pick<Drawing, 'text' | 'typography' | 'runs'>) =>
  d.typography?.writingMode === 'vertical-rl' ||
  (!hasRunFormatting(d.runs, d.typography) && hasRubyNotation(d.text ?? ''));
/**
 * Runs that set some style of their own. Plain runs (as text entry leaves them) do not count, nor
 * does a run value equal to the box's own, as export font normalisation writes (Codex on #29).
 */
const hasRunFormatting = (runs: readonly TextRun[] | undefined, box: TextStyle | undefined) =>
  (runs ?? []).some(
    (run) =>
      run.style &&
      (Object.keys(run.style) as (keyof TextStyle)[]).some(
        (key) => run.style![key] !== undefined && run.style![key] !== box?.[key],
      ),
  );
/** The text a grid text box lays out: a list keeps its bullets on the grid too (Codex on #29). */
const gridSource = (d: Drawing) =>
  d.typography?.list
    ? (d.text ?? '')
        .split('\n')
        .map((line) => `• ${line}`)
        .join('\n')
    : (d.text ?? '');
/** The run style of each character of a grid text box, by offset without ruby notation. */
function gridPlainRuns(d: Drawing): (TextStyle | undefined)[] {
  const styles = gridRunStyles(d);
  return parseRubyNotation(gridSource(d)).source.map((i) => styles[i]);
}
/** The grid layout a grid text box draws, as `textPrimitives` sets it. */
export function gridTextLayout(d: Drawing) {
  const s = d.typography ?? {},
    b = d.bounds;
  const base = s.fontSize ?? (d.kind === 'text' ? 28 : 18);
  // Run font sizes take their room on the grid, and digit groups do not span runs (Codex on #38).
  const runs = gridPlainRuns(d);
  const cuts = runs.flatMap((r, k) => (k > 0 && r !== runs[k - 1] ? [k] : []));
  const sized = runs.some((r) => r?.fontSize !== undefined);
  return layoutGridText(gridSource(d), b, {
    ...(sized ? { scaleAt: (k: number) => (runs[k]?.fontSize ?? base) / base } : {}),
    ...(cuts.length ? { cuts } : {}),
    vertical: s.writingMode === 'vertical-rl',
    fontSize: s.fontSize ?? (d.kind === 'text' ? 28 : 18),
    lineHeight: s.lineHeight,
    padding: s.padding ?? (d.kind === 'text' ? 4 : 10),
    letterSpacing: s.letterSpacing,
    align: s.align,
    verticalAlign: s.verticalAlign,
    fit: s.overflow === 'fit',
  });
}
/**
 * The centre and size of each glyph and reading a grid text box draws, each glyph at its run's
 * size after any fit scaling, before rotation and clipping.
 */
export function gridTextCells(d: Drawing): { x: number; y: number; size: number }[] {
  const layout = gridTextLayout(d);
  const runs = gridPlainRuns(d);
  const scale = layout.fontSize / (d.typography?.fontSize ?? (d.kind === 'text' ? 28 : 18));
  const glyphSize = (g: GridGlyph) => {
    const own = runs[g.offset]?.fontSize;
    return own !== undefined ? own * scale : layout.fontSize;
  };
  return [
    ...layout.lines.flatMap((line) =>
      // Each glyph at its run's size, as drawn (Codex on #38).
      line.glyphs.map((g) => ({ x: g.x, y: g.y, size: glyphSize(g) })),
    ),
    ...layout.ruby,
  ];
}
/** Where a grid text box's glyphs and readings reach, before rotation and clipping. */
export function gridTextExtent(d: Drawing): Bounds {
  const cells = gridTextCells(d);
  if (!cells.length) return d.bounds;
  return unionBounds([
    d.bounds,
    ...cells.map((c) => ({
      x: c.x - c.size,
      y: c.y - c.size,
      width: 2 * c.size,
      height: 2 * c.size,
    })),
  ]);
}
/**
 * The style of the run under each character of a grid text box's source (the text the grid lays
 * out, with list bullets), or none. Runs are used only when they spell the box's text.
 */
function gridRunStyles(d: Drawing): (TextStyle | undefined)[] {
  const text = d.text ?? '';
  const runs = d.runs ?? [];
  const at: (TextStyle | undefined)[] = [];
  if (runs.map((r) => r.text).join('') === text)
    for (const run of runs) for (let i = 0; i < run.text.length; i++) at.push(run.style);
  if (!d.typography?.list) return at;
  // Bullets take the style of the first character of their paragraph.
  const out: (TextStyle | undefined)[] = [];
  let i = 0;
  for (const line of text.split('\n')) {
    out.push(at[i], at[i]);
    for (let k = 0; k < line.length; k++) out.push(at[i + k]);
    i += line.length;
    if (i < text.length) out.push(at[i++]);
  }
  return out;
}
function gridTextPrimitives(d: Drawing): SvgPrimitive[] {
  const s = d.typography ?? {},
    b = d.bounds;
  const layout = gridTextLayout(d);
  const size = layout.fontSize;
  // Formatted runs keep their formatting on the grid (Codex on #37): each glyph draws the style
  // of the run it comes from, with font sizes scaled as the box's own is by `fit`.
  const runs = gridPlainRuns(d);
  const scale = size / (s.fontSize ?? (d.kind === 'text' ? 28 : 18));
  const runOf = (g: GridGlyph) => runs[g.offset];
  const glyphStyle = (g: GridGlyph) => {
    const r = runOf(g);
    if (!r) return {};
    return {
      ...(r.fontFamily !== undefined && r.fontFamily !== s.fontFamily
        ? { 'font-family': r.fontFamily }
        : {}),
      ...(r.bold !== undefined && r.bold !== !!s.bold
        ? { 'font-weight': r.bold ? '700' : '400' }
        : {}),
      ...(r.italic !== undefined && r.italic !== !!s.italic
        ? { 'font-style': r.italic ? 'italic' : 'normal' }
        : {}),
      ...(r.color !== undefined && r.color !== s.color ? { fill: r.color } : {}),
    };
  };
  const glyphSize = (g: GridGlyph) => {
    const own = runOf(g)?.fontSize;
    return own !== undefined ? own * scale : size;
  };
  const glyphs = layout.lines.flatMap((line) =>
    line.glyphs.map((g) => {
      // 、。 and small kana move from the lower left of a horizontal cell to the upper right.
      const own = glyphSize(g);
      // The offsets follow the glyph's own size (Codex on #38).
      const shift = g.kind === 'punctuation' ? own * 0.55 : g.kind === 'small' ? own * 0.1 : 0;
      return p(
        'text',
        {
          x: g.x + shift,
          y: g.y - shift,
          ...(g.kind === 'rotated' ? { transform: `rotate(90 ${g.x} ${g.y})` } : {}),
          ...(own !== size ? { 'font-size': own } : {}),
          ...glyphStyle(g),
          // 縦中横: the group keeps the full glyph height and is fitted into one cell's width.
          ...(g.kind === 'upright' && g.text.length > 1
            ? { textLength: own * 0.92, lengthAdjust: 'spacingAndGlyphs' }
            : {}),
        },
        [g.text],
      );
    }),
  );
  const ruby = layout.ruby.map((r) => p('text', { x: r.x, y: r.y, 'font-size': r.size }, [r.text]));
  // Runs that set their own underline, strike or colour draw their marks glyph by glyph.
  const runMarks = layout.lines.some((line) =>
    line.glyphs.some((g) => {
      const r = runOf(g);
      return (
        !!r &&
        ((r.underline !== undefined && r.underline !== !!s.underline) ||
          (r.strike !== undefined && r.strike !== !!s.strike) ||
          ((s.underline || s.strike || r.underline || r.strike) &&
            ((r.color !== undefined && r.color !== s.color) || r.fontSize !== undefined)))
      );
    }),
  );
  // The box's underline and strike, drawn as lines along each line of base glyphs: below a row
  // (beside a column, on the right, in vertical text) and through its middle (Codex on #29).
  const marks = [...(s.underline ? [size * 0.55] : []), ...(s.strike ? [0] : [])];
  const decorations = runMarks
    ? []
    : marks.length
      ? layout.lines.flatMap((line) => {
          if (!line.glyphs.length) return [];
          const along = line.glyphs.map((g) => (layout.vertical ? g.y : g.x));
          const [from, to] = [Math.min(...along) - size / 2, Math.max(...along) + size / 2];
          const across = layout.vertical ? line.glyphs[0].x : line.glyphs[0].y;
          return marks.map((m) =>
            layout.vertical
              ? p('line', { x1: across + m, y1: from, x2: across + m, y2: to })
              : p('line', { x1: from, y1: across + m, x2: to, y2: across + m }),
          );
        })
      : [];
  const color = s.color ?? (d.kind === 'text' ? d.fill : '#253044');
  const usedMarks = { underline: false, strike: false };
  const glyphMarks = runMarks
    ? layout.lines.flatMap((line) =>
        line.glyphs.flatMap((g) => {
          const r = runOf(g);
          const underline = r?.underline ?? !!s.underline,
            strike = r?.strike ?? !!s.strike;
          usedMarks.underline ||= underline;
          usedMarks.strike ||= strike;
          const [from, to] = layout.vertical
            ? [g.y - g.advance / 2, g.y + g.advance / 2]
            : [g.x - g.advance / 2, g.x + g.advance / 2];
          const stroke = r?.color ?? color;
          // The underline sits beside the glyph at its own size (Codex on #38).
          return [...(underline ? [glyphSize(g) * 0.55] : []), ...(strike ? [0] : [])].map((m) =>
            layout.vertical
              ? p('line', { x1: g.x + m, y1: from, x2: g.x + m, y2: to, stroke })
              : p('line', { x1: from, y1: g.y + m, x2: to, y2: g.y + m, stroke }),
          );
        }),
      )
    : [];
  if (glyphMarks.length) decorations.push(...glyphMarks);
  const decoration = decorations.length
    ? [
        p(
          'g',
          {
            stroke: color,
            'stroke-width': Math.max(1, size / 14),
            'data-text-decoration': [
              (runMarks ? usedMarks.underline : s.underline) ? 'underline' : '',
              (runMarks ? usedMarks.strike : s.strike) ? 'line-through' : '',
            ]
              .filter(Boolean)
              .join(' '),
          },
          decorations,
        ),
      ]
    : [];
  const text = p(
    'g',
    {
      'font-family': s.fontFamily ?? defaultDrawingFontFamily,
      'font-size': size,
      'font-weight': s.bold ? '700' : '400',
      'font-style': s.italic ? 'italic' : 'normal',
      fill: color,
      'text-anchor': 'middle',
      'dominant-baseline': 'central',
      role: 'img',
      'aria-label': parseRubyNotation(d.text).plain,
      'data-writing-mode': layout.vertical ? 'vertical-rl' : 'horizontal-tb',
    },
    [...glyphs, ...ruby, ...decoration],
  );
  return s.overflow === 'expand'
    ? [text]
    : [
        p('clipPath', { id: `text-${d.id}` }, [p('rect', { ...b })]),
        p('g', { 'clip-path': `url(#text-${d.id})` }, [text]),
      ];
}
export function textPrimitives(d: Drawing, options: DrawingRenderOptions = {}): SvgPrimitive[] {
  const s = d.typography ?? {},
    b = d.bounds;
  if (options.screenScale !== undefined && largestFont(d) * options.screenScale < hiddenBelowPixels)
    return [];
  if (usesGridText(d)) return gridTextPrimitives(d);
  const { fontSize: font, lines, startY: start, x } = layoutDrawingText(d);
  const margin = 4 * lines.reduce((size, line) => Math.max(size, line.ascent), font);
  let offset = 0;
  const renderedLines = lines.flatMap((line) => {
    const top = start + offset;
    offset += line.height;
    if (
      options.visibleTextOnly &&
      s.overflow !== 'expand' &&
      (start + offset < b.y - margin || top > b.y + b.height + margin)
    )
      return [];
    return [
      p('tspan', { x, y: top + line.ascent }, [
        ...(s.list ? ['• '] : []),
        ...line.runs.map((run) =>
          p(
            'tspan',
            {
              'font-family': run.style?.fontFamily ?? s.fontFamily ?? defaultDrawingFontFamily,
              'font-size': run.style?.fontSize ?? font,
              'font-weight': run.style?.bold ? '700' : '400',
              'font-style': run.style?.italic ? 'italic' : 'normal',
              'text-decoration':
                [run.style?.underline ? 'underline' : '', run.style?.strike ? 'line-through' : '']
                  .filter(Boolean)
                  .join(' ') || 'none',
              'letter-spacing': run.style?.letterSpacing ?? 0,
              fill: run.style?.color ?? s.color ?? (d.kind === 'text' ? d.fill : '#253044'),
            },
            [run.text],
          ),
        ),
      ]),
    ];
  });
  const text = p(
    'text',
    {
      'font-family': s.fontFamily ?? defaultDrawingFontFamily,
      'font-size': font,
      'font-weight': s.bold ? '700' : '400',
      'font-style': s.italic ? 'italic' : 'normal',
      // Decorations on the parent cannot be removed by a child run's false override.
      'text-decoration': 'none',
      'letter-spacing': s.letterSpacing ?? 0,
      fill: s.color ?? (d.kind === 'text' ? d.fill : '#253044'),
      'text-anchor': s.align === 'center' ? 'middle' : s.align === 'right' ? 'end' : 'start',
      ...(options.visibleTextOnly ? { 'aria-label': d.text } : {}),
    },
    renderedLines,
  );
  return s.overflow === 'expand'
    ? [text]
    : [
        p('clipPath', { id: `text-${d.id}` }, [p('rect', { ...b })]),
        p('g', { 'clip-path': `url(#text-${d.id})` }, [text]),
      ];
}
export function chartPrimitives(d: Drawing): SvgPrimitive[] {
  const chart = d.chart;
  if (!chart) return [];
  if (chart.label) {
    const titleHeight = Math.min(28, d.bounds.height * 0.2);
    return [
      p(
        'text',
        {
          x: d.bounds.x + 12,
          y: d.bounds.y + titleHeight * 0.75,
          'font-size': Math.min(16, titleHeight * 0.65),
          fill: '#242a32',
        },
        [chart.label],
      ),
      ...chartPrimitives({
        ...d,
        chart: { ...chart, label: undefined },
        bounds: { ...d.bounds, y: d.bounds.y + titleHeight, height: d.bounds.height - titleHeight },
      }),
    ];
  }
  const b = d.bounds,
    n = chart.values.length;
  if (!n) return [p('text', { x: b.x + 12, y: b.y + 24 }, ['No chart data'])];
  if (chart.type === 'pie') {
    if (chart.values.some((v) => v < 0) || chart.values.reduce((a, b) => a + b, 0) <= 0)
      return [
        p('text', { x: b.x + 12, y: b.y + 24, fill: '#a42626' }, [
          'Pie needs non-negative values and a positive total',
        ]),
      ];
    const total = chart.values.reduce((a, b) => a + b, 0),
      r = Math.min(b.width, b.height - 30) * 0.42,
      cx = b.x + b.width / 2,
      cy = b.y + b.height / 2;
    let angle = -Math.PI / 2;
    return chart.values.flatMap((v, i) => {
      if (!v) return [];
      const start = angle;
      angle += (v / total) * Math.PI * 2;
      const end = angle;
      return [
        p('path', {
          d:
            v === total
              ? `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${r * 2} 0a${r} ${r} 0 1 0 ${-r * 2} 0`
              : `M${cx} ${cy}L${cx + Math.cos(start) * r} ${cy + Math.sin(start) * r}A${r} ${r} 0 ${end - start > Math.PI ? 1 : 0} 1 ${cx + Math.cos(end) * r} ${cy + Math.sin(end) * r}Z`,
          fill: ['#3978c6', '#62b3a0', '#ecb963', '#9474be', '#d67a87'][i % 5],
        }),
        p('text', { x: b.x + 5, y: b.y + 16 + i * 15, 'font-size': 11 }, [
          `${chart.labels[i]}: ${v}`,
        ]),
      ];
    });
  }
  const min = Math.min(0, ...chart.values),
    max = Math.max(1, ...chart.values),
    plotH = b.height - 60,
    step = (b.width - 35) / n,
    y = (v: number) => b.y + 20 + ((max - v) / (max - min)) * plotH,
    zero = y(0);
  const nodes: SvgPrimitive[] = [
    p('line', { x1: b.x + 30, y1: zero, x2: b.x + b.width, y2: zero, stroke: '#9aa4b4' }),
    p('text', { x: b.x + 2, y: b.y + 14, 'font-size': 11 }, [String(max)]),
    p('text', { x: b.x + 2, y: b.y + b.height - 30, 'font-size': 11 }, [String(min)]),
  ];
  if (chart.type === 'line')
    nodes.push(
      p('path', {
        d: chart.values
          .map((v, i) => `${i ? 'L' : 'M'}${b.x + 35 + (i + 0.35) * step} ${y(v)}`)
          .join(' '),
        stroke: d.fill,
        fill: 'none',
        'stroke-width': 3,
      }),
    );
  chart.values.forEach((v, i) => {
    const x = b.x + 35 + i * step;
    if (chart.type !== 'line')
      nodes.push(
        p('rect', {
          x,
          y: Math.min(y(v), zero),
          width: step * 0.7,
          height: Math.max(1, Math.abs(y(v) - zero)),
          fill: d.fill,
        }),
      );
    nodes.push(
      p('text', { x, y: b.y + b.height - 12, 'font-size': Math.min(12, step / 4) }, [
        (chart.labels[i] ?? '').slice(0, 15),
      ]),
      p('text', { x, y: y(v) - 5, 'font-size': 11 }, [String(v)]),
    );
  });
  return nodes;
}
/** Resources belong to a drawing occurrence. Exporters can provide a stable document-local ID. */
/** SVG image documents use their own root aspect ratio when embedded in an image viewport. */
function fittedImageSource(src: string, imageFit: Drawing['imageFit']): string {
  const prefix = 'data:image/svg+xml;base64,';
  if (!src.startsWith(prefix)) return src;
  try {
    // Keep UTF-8 bytes intact; only the ASCII root attribute changes for rendering.
    const svg = atob(src.slice(prefix.length));
    const root = svg.match(/<svg\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/)?.[0];
    if (!root) return src;
    const clean = root.replace(/\s+preserveAspectRatio\s*=\s*(?:"[^"]*"|'[^']*')/g, '');
    const close = clean.endsWith('/>') ? '/>' : '>';
    const aspect = imageFit === 'fit' ? 'xMidYMid meet' : 'xMidYMid slice';
    const fitted = clean.slice(0, -close.length) + ` preserveAspectRatio="${aspect}"` + close;
    return prefix + btoa(svg.replace(root, fitted));
  } catch {
    // Preserve the existing missing-image behavior for an invalid data URI.
    return src;
  }
}
/**
 * Where a drawing can paint, conservatively, or undefined when that is not known cheaply.
 * Text, images and vectors are already clipped to their own box; shapes add their stroke,
 * including the longest miter that SVG's default limit allows.
 * Lines, arrowheads, clouds, expanded text, tables, charts, groups and freehand are unknown.
 */
function paintExtent(d: Drawing): Bounds | undefined {
  if (d.path || d.polygon || d.points) return undefined;
  // Expanded text paints past its box, and an empty list item still paints its bullet.
  if (d.typography?.overflow === 'expand') return undefined;
  // Arrowheads have a fixed size, so they can reach past any box, whatever the outline.
  if (d.arrowhead && d.arrowhead !== 'none') return undefined;
  const b = d.bounds;
  let pad = 0;
  if (d.kind === 'shape' && !d.vector) {
    const kind = d.shape ?? 'rectangle';
    // Every other outline stays on or inside its box; the cloud's curves bulge past it.
    if (['line', 'arrow', 'double-arrow', 'elbow', 'curve', 'cloud'].includes(kind))
      return undefined;
    // Paths keep SVG's default miter joins (limit 4), so a sharp corner can reach twice the
    // stroke width past its vertex; half the stroke alone is not enough for triangles or stars.
    pad = (d.strokeWidth ?? 1) * 2 + 1;
  } else if (d.kind !== 'text' && d.kind !== 'image' && !(d.kind === 'shape' && d.vector))
    return undefined;
  const angle = ((d.rotation ?? 0) * Math.PI) / 180,
    cos = Math.abs(Math.cos(angle)),
    sin = Math.abs(Math.sin(angle));
  const w = b.width + pad * 2,
    h = b.height + pad * 2;
  // Rotation and flips turn about the box centre, so the extent stays centred there.
  const rw = w * cos + h * sin,
    rh = w * sin + h * cos;
  return {
    x: b.x + b.width / 2 - rw / 2,
    y: b.y + b.height / 2 - rh / 2,
    width: rw,
    height: rh,
  };
}
/**
 * A plain, upright frame clip that contains all the drawing can paint removes nothing, so it
 * is left out (#124: each clipping frame otherwise repeats its clip for every descendant,
 * which dominates large screens). Shaped, rotated or flipped clips are always kept.
 */
function cutsNothing(d: Drawing, clip: NonNullable<Drawing['clipBounds']>[number]): boolean {
  if (clip.shape || clip.polygon || clip.rotation || clip.flipX || clip.flipY) return false;
  const e = paintExtent(d);
  return (
    !!e &&
    e.x >= clip.x &&
    e.y >= clip.y &&
    e.x + e.width <= clip.x + clip.width &&
    e.y + e.height <= clip.y + clip.height
  );
}
/**
 * A painted drawing whose whole paint extent is under half a screen pixel both ways. The extent
 * is the conservative one used for frame clips, so expanded text, arrowheads, lines, clouds and
 * other drawings that may paint past their box are never left out. Transparent, unstroked boxes
 * are kept: they paint nothing and only serve hit testing.
 */
function tooSmallToSee(d: Drawing, scale: number) {
  if (d.fill === 'transparent' && (!d.stroke || d.stroke === 'none')) return false;
  const pad = d.path ? (d.strokeWidth ?? 2) : 0,
    box = d.path ? d.path.paintBounds : paintExtent(d);
  return (
    !!box &&
    (box.width + pad) * scale < hiddenBelowPixels &&
    (box.height + pad) * scale < hiddenBelowPixels
  );
}
export function drawingPrimitives(
  d: Drawing,
  resourceId = newId('graphic'),
  options: DrawingRenderOptions = {},
): SvgPrimitive[] {
  if (d.hidden) return [];
  if (options.screenScale !== undefined && tooSmallToSee(d, options.screenScale)) return [];
  // Every resource below, including ancestor frame clips, uses this occurrence ID.
  // The same native drawing can coexist in the canvas and before/after comparisons.
  d = { ...d, id: resourceId };
  const b = d.bounds;
  let nodes: SvgPrimitive[] = [];
  if (d.kind === 'image') {
    // An unbound native image slot remains editable, but has no visual asset to export.
    if (!d.src) return [];
    const crop = d.crop ?? { x: 0, y: 0, scale: 1 };
    nodes = [
      p('clipPath', { id: `image-${d.id}` }, [p('rect', { ...b })]),
      p('g', { 'clip-path': `url(#image-${d.id})` }, [
        p('image', {
          x: b.x + crop.x,
          y: b.y + crop.y,
          width: b.width * crop.scale,
          height: b.height * crop.scale,
          href: fittedImageSource(d.src, d.imageFit),
          preserveAspectRatio: d.imageFit === 'fit' ? 'xMidYMid meet' : 'xMidYMid slice',
        }),
      ]),
    ];
  } else if (d.kind === 'chart') nodes = chartPrimitives(d);
  else if (d.kind === 'table' && d.table) {
    const rows = d.table.rows,
      cols = Math.max(1, ...rows.map((r) => r.length));
    const widths = d.table.columnWidths ?? Array(cols).fill(b.width / cols);
    const heights = d.table.rowHeights ?? Array(rows.length).fill(b.height / rows.length);
    let y = b.y;
    for (let r = 0; r < rows.length; r++) {
      let x = b.x;
      for (let c = 0; c < cols; c++) {
        const covered = d.table.merges?.some(
          (m) =>
            r >= m.row &&
            r < m.row + m.rows &&
            c >= m.col &&
            c < m.col + m.cols &&
            (r !== m.row || c !== m.col),
        );
        const merge = d.table.merges?.find((m) => m.row === r && m.col === c);
        const cell = {
          x,
          y,
          width: widths.slice(c, c + (merge?.cols ?? 1)).reduce((a, v) => a + v, 0),
          height: heights.slice(r, r + (merge?.rows ?? 1)).reduce((a, v) => a + v, 0),
        };
        if (!covered)
          nodes.push(
            p('rect', {
              ...cell,
              fill: r === 0 && d.table.header !== false ? '#e6edf6' : '#ffffff',
              stroke: d.stroke ?? '#8e9eb5',
              'stroke-width': 1,
            }),
            ...textPrimitives(
              {
                ...d,
                id: `${d.id}-${r}-${c}`,
                kind: 'text',
                bounds: cell,
                text: rows[r][c] ?? '',
                typography: { fontSize: 16, padding: 8, ...d.typography, bold: r === 0 },
                fill: '#253044',
              },
              options,
            ),
          );
        x += widths[c];
      }
      y += heights[r];
    }
  } else if (d.kind === 'freehand')
    nodes = [
      p('path', {
        d:
          d.points
            ?.map((v, i) => `${i ? 'L' : 'M'}${b.x + v.x * b.width} ${b.y + v.y * b.height}`)
            .join(' ') ?? '',
        fill: 'none',
        stroke: d.stroke ?? d.fill,
        'stroke-width': d.strokeWidth ?? 3,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
      }),
    ];
  else if (d.kind === 'group') nodes = [];
  else if (d.kind === 'text') nodes = textPrimitives(d, options);
  else {
    if (d.polygon) {
      nodes = [
        p('path', {
          d: polygonOutline(d.polygon, b),
          fill: d.fill,
          stroke: d.stroke ?? 'none',
          'stroke-width': 2 * (d.strokeWidth ?? 2),
          'stroke-linejoin': 'bevel',
          'stroke-linecap': 'butt',
          'stroke-dasharray': d.dash ?? '',
        }),
      ];
    } else if (d.path) {
      nodes = [
        p('path', {
          d: d.path.d,
          'fill-rule': d.path.fillRule,
          fill: d.fill,
          stroke: d.stroke ?? 'none',
          'stroke-width': d.strokeWidth ?? 2,
          'stroke-dasharray': d.dash ?? '',
          'stroke-linecap': 'round',
          'stroke-linejoin': 'round',
        }),
      ];
    } else if (d.vector) {
      const v = d.vector.viewBox;
      const scale = Math.min(b.width / v.width, b.height / v.height);
      nodes = [
        p(
          'g',
          {
            transform: `translate(${b.x + (b.width - v.width * scale) / 2} ${b.y + (b.height - v.height * scale) / 2}) scale(${scale}) translate(${-v.x} ${-v.y})`,
            'data-vector-source': d.vector.provenance.source,
            'data-vector-name': d.vector.provenance.name,
            'data-vector-version': d.vector.provenance.version,
            'data-vector-license': d.vector.provenance.license,
          },
          [
            p('clipPath', { id: `vector-${d.id}`, clipPathUnits: 'userSpaceOnUse' }, [
              p('rect', { x: v.x, y: v.y, width: v.width, height: v.height }),
            ]),
            p(
              'g',
              { 'clip-path': `url(#vector-${d.id})` },
              d.vector.paths.map((path) =>
                p('path', {
                  d: path,
                  fill: d.fill,
                  stroke: d.stroke ?? 'none',
                  'stroke-width': d.strokeWidth ?? 2,
                  'stroke-linecap': 'round',
                  'stroke-linejoin': 'round',
                }),
              ),
            ),
          ],
        ),
      ];
    } else nodes = shapePrimitives(d.shape ?? 'rectangle', b, d, d.fill);
    if (d.text) nodes.push(...textPrimitives(d, options));
  }
  const cx = b.x + b.width / 2,
    cy = b.y + b.height / 2;
  const rendered = [
    p(
      'g',
      {
        opacity: d.opacity ?? 1,
        'font-family': d.typography?.fontFamily ?? defaultDrawingFontFamily,
        transform: `translate(${cx} ${cy}) rotate(${d.rotation ?? 0}) scale(${d.flipX ? -1 : 1} ${d.flipY ? -1 : 1}) translate(${-cx} ${-cy})`,
      },
      nodes,
    ),
  ];
  return (d.clipBounds ?? []).reduce<SvgPrimitive[]>(
    (children, clip, i) =>
      cutsNothing(d, clip)
        ? children
        : [
            p(
              'clipPath',
              {
                id: `frame-${d.id}-${i}`,
                ...(clip.shape || clip.polygon
                  ? {
                      transform: `translate(${clip.x + clip.width / 2} ${clip.y + clip.height / 2}) rotate(${clip.rotation ?? 0}) scale(${clip.flipX ? -1 : 1} ${clip.flipY ? -1 : 1}) translate(${-clip.x - clip.width / 2} ${-clip.y - clip.height / 2})`,
                    }
                  : {}),
              },
              [
                ...(clip.polygon
                  ? [p('path', { d: polygonOutline(clip.polygon, clip), fill: '#000' })]
                  : clip.shape
                    ? shapePrimitives(
                        clip.shape,
                        { x: clip.x, y: clip.y, width: clip.width, height: clip.height },
                        { radius: clip.radius, stroke: 'none', strokeWidth: 0 },
                        '#000',
                      )
                    : [
                        p('rect', {
                          x: clip.x,
                          y: clip.y,
                          width: clip.width,
                          height: clip.height,
                          transform: `rotate(${clip.rotation ?? 0} ${clip.x + clip.width / 2} ${clip.y + clip.height / 2})`,
                        }),
                      ]),
              ],
            ),
            p('g', { 'clip-path': `url(#frame-${d.id}-${i})` }, children),
          ],
    rendered,
  );
}
export function serializeSvg(nodes: SvgPrimitive[]): string {
  return nodes
    .map(
      (n) =>
        `<${n.tag}${Object.entries(n.attrs)
          .map(([k, v]) => ` ${k}="${escapeXml(String(v))}"`)
          .join(
            '',
          )}>${n.children?.map((c) => (typeof c === 'string' ? escapeXml(c) : serializeSvg([c]))).join('') ?? ''}</${n.tag}>`,
    )
    .join('');
}
/** `title` names the image (a page's title) for viewers, readers and assistants (#589). */
export function drawingSvg(
  drawings: Drawing[],
  bounds: Bounds,
  background?: string,
  title?: string,
): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${bounds.width}" height="${bounds.height}" viewBox="${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}">${title ? serializeSvg([p('title', {}, [title])]) : ''}${background ? serializeSvg([p('rect', { ...bounds, fill: background })]) : ''}${serializeSvg(drawings.flatMap((d, i) => drawingPrimitives(d, `graphic-${i}`)))}</svg>`;
}

export function polygonOutline(
  points: readonly { x: number; y: number }[],
  bounds: Bounds,
): string {
  return (
    points
      .map(
        (p, i) =>
          `${i ? 'L' : 'M'}${bounds.x + p.x * bounds.width} ${bounds.y + p.y * bounds.height}`,
      )
      .join(' ') + 'Z'
  );
}
