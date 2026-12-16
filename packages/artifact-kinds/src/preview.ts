import { contentHash } from '@editor-platform/artifact-core';
import { SaxesParser } from 'saxes';
import {
  collectionsAt,
  membersOf,
  type DisplayLocale,
  type DisplayUnit,
  type KindDisplay,
} from './display';

/**
 * Deliverable display, preview (docs/deliverable-display-design.md section 3). A preview is
 * computed without a DOM from one content (and the external files the kind declares it reads),
 * and every failure is a value: the Host shows the card without it.
 */

/**
 * The limits every preview is held to. A Host may make them stricter, never looser. The time
 * limit here is measured after the call returns; code a Host does not trust runs in the isolated
 * runtime, which stops it at the limit (D3b).
 */
export const PREVIEW_LIMITS: {
  readonly lines: number;
  readonly lineLength: number;
  readonly names: number;
  readonly svgBytes: number;
  readonly svgElements: number;
  readonly svgDepth: number;
  readonly timeMs: number;
} = Object.freeze({
  /** Outline lines shown; the rest are counted. */
  lines: 12,
  /** Characters in one outline line. */
  lineLength: 120,
  /** Member names one default outline line lists. */
  names: 3,
  /** Bytes of SVG accepted from a kind and returned to a Host. */
  svgBytes: 256 * 1024,
  /** Elements in one SVG. */
  svgElements: 10_000,
  /** Nesting depth of one SVG. */
  svgDepth: 64,
  /** Milliseconds one preview may take. */
  timeMs: 2_000,
});
export type PreviewLimits = typeof PREVIEW_LIMITS;

export type PreviewFormat = 'outline' | 'svg';

/** An external file a preview reads, as the Host passes it. */
export interface PreviewInputFile {
  version: string;
  /**
   * The SHA-256 (hex) of `data`: of its bytes when it is a `Uint8Array`, else of its canonical
   * JSON (`contentHash`). `renderPreview` checks it against the data it uses, so the version and
   * hash a ready preview records always describe the data it was made from.
   */
  hash: string;
  data: unknown;
}

/** The hash `PreviewInputFile.hash` must equal for this data. */
export async function inputHash(data: unknown): Promise<string> {
  if (data instanceof Uint8Array) {
    const digest = await crypto.subtle.digest('SHA-256', Uint8Array.from(data));
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return contentHash(data);
}
/** An external file a ready preview read: what the Host checks against the version it shows. */
export interface PreviewInputRecord {
  name: string;
  version: string;
  hash: string;
}

export interface PreviewOutline {
  lines: readonly { unit?: string; text: string }[];
  /** Lines left out at the line limit. */
  more: number;
}

export type Preview =
  | Readonly<{
      status: 'ready';
      format: 'outline';
      body: PreviewOutline;
      contentHash: string;
      inputs: readonly PreviewInputRecord[];
    }>
  | Readonly<{
      status: 'ready';
      format: 'svg';
      /** Sanitized SVG (see `sanitizeSvg`). */
      body: string;
      contentHash: string;
      inputs: readonly PreviewInputRecord[];
    }>
  | Readonly<{
      status: 'unsupported' | 'failed';
      reason: PreviewFailure;
      /** Present when the content could be hashed. */
      contentHash?: string;
    }>;

export type PreviewFailure =
  | 'no-preview'
  | 'format-unsupported'
  | 'invalid-content'
  | 'missing-input'
  | 'input-mismatch'
  | 'threw'
  | 'invalid-output'
  | 'output-too-large'
  | 'unsafe-svg'
  | 'time-limit'
  | 'memory-limit'
  | 'crashed'
  | 'busy'
  | 'revoked';

/** Thrown by a kind's preview function to fail with a reason other than `threw` (the isolated runtime uses it). */
export class PreviewFailed extends Error {
  constructor(readonly reason: PreviewFailure) {
    super(reason);
  }
}

/** How a kind makes its preview (`display.preview`). */
export interface KindPreview {
  capability: 'outline' | 'image' | 'none';
  /**
   * The outline's lines. Absent: the default outline (each unit with a collection, its count and
   * the first members' names).
   */
  outline?(
    content: unknown,
    locale: DisplayLocale,
  ): readonly (string | { unit?: string; text: string })[] | Promise<unknown>;
  /** For `image`: an SVG of the content. The result is sanitized and size-checked. */
  image?(
    content: unknown,
    inputs: Readonly<Record<string, PreviewInputFile>>,
  ): string | Promise<unknown>;
  /** The external files the preview reads, by the names the Host passes them under. */
  inputs?: readonly string[];
}

export interface PreviewKind {
  kind: string;
  validate(content: unknown): boolean;
  display?: KindDisplay;
}

export interface PreviewOptions {
  /** Default: `svg` for an image preview, else `outline`. */
  format?: PreviewFormat;
  locale?: DisplayLocale;
  /** The external files by name. Only the declared ones reach the kind. */
  inputs?: Readonly<Record<string, PreviewInputFile>>;
  limits?: Partial<PreviewLimits>;
}

/** The preview a kind can make: declared, or the default outline where it has units. */
export function previewCapability(kind: { display?: KindDisplay }): KindPreview['capability'] {
  const declared = kind.display?.preview?.capability;
  if (declared) return declared;
  return outlineUnits(kind.display).length ? 'outline' : 'none';
}

const outlineUnits = (display: KindDisplay | undefined): DisplayUnit[] =>
  (display?.units ?? []).filter((u) => u.at && !u.sameMembersAs);

const NAME_FIELDS = ['title', 'name', 'label', 'text', 'summary', 'description'];
function nameOf(member: unknown, id: string): string {
  if (typeof member === 'string') return member;
  if (member && typeof member === 'object')
    for (const field of NAME_FIELDS) {
      const value = (member as Record<string, unknown>)[field];
      if (typeof value === 'string' && value.trim()) return value.trim().replace(/\s+/g, ' ');
    }
  return id;
}

/** The default outline: for each unit with a collection, its member count and first names. */
export function defaultOutline(
  display: KindDisplay | undefined,
  content: unknown,
  locale: DisplayLocale = 'ja',
  names = PREVIEW_LIMITS.names,
): { unit: string; text: string }[] {
  const out: { unit: string; text: string }[] = [];
  for (const unit of outlineUnits(display)) {
    const members = collectionsAt(content, unit.at!).flatMap((c) => membersOf(c, unit.memberKey));
    if (!members.length) continue;
    const shown = members.slice(0, names).map(([id, m]) => nameOf(m, id));
    const rest = members.length - shown.length;
    const text =
      locale === 'ja'
        ? `${unit.label.ja} ${members.length}件：${shown.join('、')}${rest ? ' ほか' : ''}`
        : `${members.length} ${unit.label.en}${members.length === 1 ? '' : 's'}: ${shown.join(', ')}${rest ? ', …' : ''}`;
    out.push({ unit: unit.id, text });
  }
  return out;
}

const fail = (status: 'unsupported' | 'failed', reason: PreviewFailure, hash?: string): Preview =>
  Object.freeze(hash ? { status, reason, contentHash: hash } : { status, reason });

const clip = (text: string, max: number) =>
  max < 1 ? '' : [...text].length > max ? `${[...text].slice(0, max - 1).join('')}…` : text;

/**
 * The preview of one content. Never throws: an invalid content, a missing declared input, a kind
 * that throws or returns something unusable, an unsafe or too large SVG and a slow call all come
 * back as `failed`; a kind without a preview as `unsupported`. A ready preview carries the hash of
 * the content it was made from and the version and hash of each input it read, so a Host shows it
 * only beside that version (`previewMatches`).
 */
export async function renderPreview(
  kind: PreviewKind,
  given: unknown,
  options: PreviewOptions = {},
): Promise<Preview> {
  const limits = { ...PREVIEW_LIMITS, ...stricter(options.limits) };
  // Own a copy before the first await: the hash, the validation and the preview all read the same
  // content even if the caller changes its object meanwhile.
  // The declared inputs are owned the same way: version, hash and data as one set.
  const declared = [...new Set(kind.display?.preview?.inputs ?? [])].sort();
  const pending: { files: Record<string, PreviewInputFile>; missing: boolean } = {
    files: {},
    missing: false,
  };
  let content: unknown;
  let hash: string;
  try {
    for (const name of declared) {
      const file = options.inputs?.[name];
      if (!file || typeof file.version !== 'string' || typeof file.hash !== 'string')
        pending.missing = true;
      else
        pending.files[name] = Object.freeze({
          version: file.version,
          hash: file.hash,
          data: structuredClone(file.data),
        });
    }
    content = structuredClone(given);
    hash = await contentHash(content);
  } catch {
    return fail('failed', 'invalid-content');
  }
  let valid = false;
  try {
    valid = kind.validate(content) === true;
  } catch {
    valid = false;
  }
  if (!valid) return fail('failed', 'invalid-content', hash);
  const capability = previewCapability(kind);
  if (capability === 'none') return fail('unsupported', 'no-preview', hash);
  const format = options.format ?? (capability === 'image' ? 'svg' : 'outline');
  if (format === 'svg' && capability !== 'image')
    return fail('unsupported', 'format-unsupported', hash);
  const preview = kind.display?.preview;
  if (
    format === 'outline' &&
    capability === 'image' &&
    !preview?.outline &&
    !outlineUnits(kind.display).length
  )
    return fail('unsupported', 'format-unsupported', hash);
  if (pending.missing) return fail('failed', 'missing-input', hash);
  const files = pending.files;
  for (const name of declared) {
    let actual: string;
    try {
      actual = await inputHash(files[name].data);
    } catch {
      return fail('failed', 'input-mismatch', hash);
    }
    if (actual !== files[name].hash) return fail('failed', 'input-mismatch', hash);
  }
  const inputs = Object.freeze(
    declared.map((name) =>
      Object.freeze({ name, version: files[name].version, hash: files[name].hash }),
    ),
  );
  const started = Date.now();
  let produced: unknown;
  try {
    produced = await (format === 'svg'
      ? preview!.image!(content, Object.freeze(files))
      : preview?.outline
        ? preview.outline(content, options.locale ?? 'ja')
        : defaultOutline(kind.display, content, options.locale ?? 'ja', limits.names));
  } catch (error) {
    return fail('failed', error instanceof PreviewFailed ? error.reason : 'threw', hash);
  }
  if (Date.now() - started > limits.timeMs) return fail('failed', 'time-limit', hash);
  if (format === 'svg') {
    if (typeof produced !== 'string') return fail('failed', 'invalid-output', hash);
    if (new TextEncoder().encode(produced).length > limits.svgBytes)
      return fail('failed', 'output-too-large', hash);
    const clean = sanitizeSvg(produced, limits);
    if (!clean.ok) return fail('failed', clean.reason, hash);
    return Object.freeze({ status: 'ready', format, body: clean.svg, contentHash: hash, inputs });
  }
  if (!Array.isArray(produced)) return fail('failed', 'invalid-output', hash);
  const lines: { unit?: string; text: string }[] = [];
  for (const line of produced as unknown[]) {
    const text = typeof line === 'string' ? line : (line as { text?: unknown } | null)?.text;
    const unit = typeof line === 'string' ? undefined : (line as { unit?: unknown } | null)?.unit;
    if (typeof text !== 'string' || (unit !== undefined && typeof unit !== 'string'))
      return fail('failed', 'invalid-output', hash);
    const shown = clip(text.replace(/\p{Cc}+/gu, ' ').trim(), limits.lineLength);
    if (shown) lines.push(Object.freeze(unit ? { unit, text: shown } : { text: shown }));
  }
  const body: PreviewOutline = Object.freeze({
    lines: Object.freeze(lines.slice(0, limits.lines)),
    more: Math.max(0, lines.length - limits.lines),
  });
  return Object.freeze({ status: 'ready', format, body, contentHash: hash, inputs });
}

function stricter(given: Partial<PreviewLimits> | undefined): Partial<PreviewLimits> {
  const out: Partial<Record<keyof PreviewLimits, number>> = {};
  for (const key of Object.keys(PREVIEW_LIMITS) as (keyof PreviewLimits)[]) {
    const value = given?.[key];
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0)
      out[key] = Math.min(value, PREVIEW_LIMITS[key]);
  }
  return out;
}

/**
 * The preview belongs to the version a Host shows: the same content hash and, for every input the
 * preview read, the same version and hash. A Host shows nothing for a preview that does not match.
 */
export function previewMatches(
  preview: Preview,
  shown: { contentHash: string; inputs?: readonly PreviewInputRecord[] },
): boolean {
  if (preview.status !== 'ready' || preview.contentHash !== shown.contentHash) return false;
  const want = new Map((shown.inputs ?? []).map((i) => [i.name, i]));
  if (want.size !== preview.inputs.length) return false;
  return preview.inputs.every((i) => {
    const w = want.get(i.name);
    return !!w && w.version === i.version && w.hash === i.hash;
  });
}

// ---- SVG sanitizing ----

const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';
/**
 * Elements kept. Anything else (script, foreignObject, image, style, animate, a, use, symbol, …) is
 * dropped with what it holds. `use` is left out so that the drawn element count is the source
 * element count: no reference can multiply what is drawn.
 */
const ELEMENTS = new Set([
  'svg',
  'g',
  'defs',
  'title',
  'desc',
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'text',
  'tspan',
  'linearGradient',
  'radialGradient',
  'stop',
  'clipPath',
  'marker',
]);
/** Attributes kept (presentation and geometry only). */
const ATTRIBUTES = new Set([
  'id',
  'viewBox',
  'preserveAspectRatio',
  'width',
  'height',
  'x',
  'y',
  'x1',
  'y1',
  'x2',
  'y2',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'fx',
  'fy',
  'dx',
  'dy',
  'd',
  'points',
  'transform',
  'fill',
  'fill-opacity',
  'fill-rule',
  'stroke',
  'stroke-width',
  'stroke-opacity',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-dasharray',
  'stroke-dashoffset',
  'stroke-miterlimit',
  'opacity',
  'clip-path',
  'clip-rule',
  'clipPathUnits',
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'text-anchor',
  'dominant-baseline',
  'letter-spacing',
  'offset',
  'stop-color',
  'stop-opacity',
  'gradientUnits',
  'gradientTransform',
  'spreadMethod',
  'marker-start',
  'marker-mid',
  'marker-end',
  'markerWidth',
  'markerHeight',
  'markerUnits',
  'refX',
  'refY',
  'orient',
  'role',
  'aria-label',
  'href',
]);
/** `url(...)` may point only inside the same SVG. */
const URL_REFERENCE = /url\s*\(/i;
const LOCAL_URL = /^url\(#[A-Za-z_][\w.-]*\)$/;
const LOCAL_HREF = /^#[A-Za-z_][\w.-]*$/;
// A backslash is refused outright: CSS escapes (`u\72l(`) would otherwise spell a reference the
// checks below cannot see.
const UNSAFE_VALUE = /(javascript|vbscript|data)\s*:|expression\s*\(|[<>\\]/i;

const escapeText = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttribute = (s: string) => escapeText(s).replace(/"/g, '&quot;');

/**
 * Rewrites an SVG keeping only an allowlist of elements and attributes, and fails on what cannot be
 * made safe: a document type (entities), a root that is not SVG, malformed XML, too many elements
 * or too deep nesting. Dropped: scripts, event attributes, styles, foreign HTML, images, links,
 * animation, any reference outside the SVG (`href` and `url()` other than `#id`), comments and
 * processing instructions. The output is serialized anew, never copied from the input.
 */
export function sanitizeSvg(
  input: string,
  limits: Pick<PreviewLimits, 'svgBytes' | 'svgElements' | 'svgDepth'> = PREVIEW_LIMITS,
):
  | { ok: true; svg: string; removed: number }
  | { ok: false; reason: 'unsafe-svg' | 'output-too-large' } {
  if (typeof input !== 'string') return { ok: false, reason: 'unsafe-svg' };
  if (new TextEncoder().encode(input).length > limits.svgBytes)
    return { ok: false, reason: 'output-too-large' };
  const parser = new SaxesParser({ xmlns: true, position: false });
  const out: string[] = [];
  const stack: boolean[] = []; // kept?
  let skipping = 0;
  let elements = 0;
  let removed = 0;
  let unsafe = false;
  let root = true;
  parser.on('doctype', () => {
    unsafe = true;
  });
  parser.on('opentag', (tag) => {
    elements++;
    if (elements > limits.svgElements || stack.length >= limits.svgDepth) unsafe = true;
    const keep =
      !skipping && tag.uri === SVG_NS && ELEMENTS.has(tag.local) && (!root || tag.local === 'svg');
    if (root && !keep) unsafe = true;
    root = false;
    stack.push(keep);
    if (!keep) {
      skipping++;
      removed++;
      return;
    }
    const attributes: string[] = stack.length === 1 ? [`xmlns="${SVG_NS}"`] : [];
    const seen = new Set<string>();
    // The unprefixed `href` wins over `xlink:href`: each name is written once.
    const ordered = Object.values(tag.attributes).sort((a, b) => Number(!!a.uri) - Number(!!b.uri));
    for (const attr of ordered) {
      const name =
        attr.uri === XLINK_NS && attr.local === 'href' ? 'href' : attr.uri ? '' : attr.local;
      const value = attr.value.trim();
      const ok =
        !!name &&
        ATTRIBUTES.has(name) &&
        (name === 'href'
          ? LOCAL_HREF.test(value)
          : !UNSAFE_VALUE.test(value) && (!URL_REFERENCE.test(value) || LOCAL_URL.test(value)));
      if (ok && !seen.has(name)) {
        seen.add(name);
        attributes.push(`${name}="${escapeAttribute(value)}"`);
      } else if (ok) removed++;
      else if (!ok && !(attr.prefix === 'xmlns' || attr.name === 'xmlns')) removed++;
    }
    out.push(`<${tag.local}${attributes.length ? ' ' + attributes.join(' ') : ''}>`);
  });
  parser.on('closetag', (tag) => {
    const kept = stack.pop();
    if (!kept) {
      skipping--;
      return;
    }
    out.push(`</${tag.local}>`);
  });
  parser.on('text', (text) => {
    if (!skipping && stack.length) out.push(escapeText(text));
  });
  parser.on('cdata', (text) => {
    if (!skipping && stack.length) out.push(escapeText(text));
  });
  parser.on('comment', () => {
    removed++;
  });
  parser.on('processinginstruction', () => {
    removed++;
  });
  try {
    parser.write(input).close();
  } catch {
    return { ok: false, reason: 'unsafe-svg' };
  }
  if (unsafe || root) return { ok: false, reason: 'unsafe-svg' };
  const svg = out.join('');
  if (new TextEncoder().encode(svg).length > limits.svgBytes)
    return { ok: false, reason: 'output-too-large' };
  return { ok: true, svg, removed };
}
