// Deliverable display for external Editors (docs/deliverable-display-design.md, "外部 Editor のプ
// レビューの隔離"). An external Editor's display code is untrusted: its review diff and preview run
// only in the isolated runtime, OEP checks what comes back, and OEP itself counts the change
// summary from the checked diff, so a module cannot report counts that its diff does not show.
// Node only (the runtime is a child process); browsers import the headless entry instead.
import type { DomainDiff, FallbackChange, SemanticChange } from '@editor-platform/editor-core';
import {
  runIsolatedDisplay,
  type DisplayIsolationLimits,
  type IsolatedDisplayFunction,
} from '@editor-platform/extension-runtime/display-isolation';
import { admittedDisplayModule } from '@editor-platform/extension-runtime/display-addon';
import type { VerifiedPackage } from '@editor-platform/extension-runtime/package';
import {
  displayProblems,
  summarizeChange,
  summarizeDiff,
  type ChangeSummary,
  type DisplayUnit,
  type KindDisplay,
} from './display';
import { PreviewFailed, type KindPreview, type PreviewFailure } from './preview';

/** An external Editor's display module: an ES module source and the functions it exports. */
export interface ExternalDisplayModule {
  source: string | Uint8Array;
  /** Which of `review(before, after)`, `outline(content, locale)`, `image(content, inputs)` it has. */
  exports: readonly IsolatedDisplayFunction[];
}
/** The display an external Editor declares as data (no functions: those run isolated). */
export interface ExternalDisplayDeclaration {
  family: KindDisplay['family'];
  iconName?: KindDisplay['iconName'];
  units?: readonly Omit<DisplayUnit, 'sampleMember'>[];
  preview?: { capability: KindPreview['capability']; inputs?: readonly string[] };
}

const CHANGE_KINDS = new Set<SemanticChange['kind']>([
  'text',
  'field',
  'period',
  'move',
  'resize',
  'added',
  'removed',
  'order',
  'property',
]);
const MAX_CHANGES = 10_000;
const MAX_TEXT = 1_000;

/** Problems in a declaration an external Editor passes (empty when it is usable). */
export function externalDisplayProblems(declaration: unknown): string[] {
  if (!declaration || typeof declaration !== 'object') return ['not an object'];
  const d = declaration as ExternalDisplayDeclaration;
  for (const unit of d.units ?? [])
    for (const value of Object.values(unit))
      if (typeof value === 'function') return ['an external declaration holds no functions'];
  if (d.preview && Object.values(d.preview).some((v) => typeof v === 'function'))
    return ['an external declaration holds no functions'];
  // An image capability is checked against the module's exports, not a function here.
  return displayProblems({
    ...d,
    preview: d.preview?.capability === 'image' ? { ...d.preview, image: () => '' } : d.preview,
  } as KindDisplay);
}

const REASONS = new Set<PreviewFailure>([
  'time-limit',
  'memory-limit',
  'threw',
  'invalid-output',
  'output-too-large',
  'crashed',
  'busy',
]);

async function call(
  module: ExternalDisplayModule,
  fn: IsolatedDisplayFunction,
  args: readonly unknown[],
  limits?: Partial<DisplayIsolationLimits>,
): Promise<unknown> {
  const result = await runIsolatedDisplay(module.source, fn, args, limits);
  if (result.ok) return result.value;
  throw new PreviewFailed(
    REASONS.has(result.reason as PreviewFailure) ? (result.reason as PreviewFailure) : 'threw',
  );
}

/**
 * The display of an external Editor's kind: its declared family, icon and units, and a preview
 * whose `outline` and `image` run in the isolated runtime. `renderPreview` treats it like any
 * other kind (validation, limits, SVG sanitizing, version pinning); a module that loops, runs out
 * of memory, crashes or returns too much comes back as `failed` with that reason.
 */
export function isolatedKindDisplay(
  declaration: ExternalDisplayDeclaration,
  module: ExternalDisplayModule,
  limits?: Partial<DisplayIsolationLimits>,
): KindDisplay {
  const problems = externalDisplayProblems(declaration);
  if (problems.length) throw new Error(`External display: ${problems[0]}`);
  const has = (fn: IsolatedDisplayFunction) => module.exports.includes(fn);
  const capability = declaration.preview?.capability;
  if (capability === 'image' && !has('image'))
    throw new Error('External display: an image preview needs image()');
  const preview: KindPreview | undefined = declaration.preview
    ? {
        capability: declaration.preview.capability,
        ...(declaration.preview.inputs ? { inputs: [...declaration.preview.inputs] } : {}),
        ...(has('outline')
          ? { outline: (content, locale) => call(module, 'outline', [content, locale], limits) }
          : {}),
        ...(has('image')
          ? { image: (content, inputs) => call(module, 'image', [content, inputs], limits) }
          : {}),
      }
    : has('outline')
      ? {
          capability: 'outline',
          outline: (content, locale) => call(module, 'outline', [content, locale], limits),
        }
      : undefined;
  return Object.freeze({
    family: declaration.family,
    ...(declaration.iconName ? { iconName: declaration.iconName } : {}),
    units: Object.freeze((declaration.units ?? []).map((u) => Object.freeze({ ...u }))),
    ...(preview ? { preview: Object.freeze(preview) } : {}),
  });
}

const text = (value: unknown, optional = false) =>
  (optional && value === undefined) || (typeof value === 'string' && value.length <= MAX_TEXT);

function change(value: unknown): value is SemanticChange {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const c = value as SemanticChange;
  return (
    text(c.domain) &&
    CHANGE_KINDS.has(c.kind) &&
    text(c.elementId) &&
    text(c.property) &&
    text(c.elementLabel, true) &&
    text(c.propertyLabel, true)
  );
}
function fallback(value: unknown): value is FallbackChange {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const f = value as FallbackChange;
  return text(f.path) && text(f.reason);
}

/** A review diff from an external module, checked; undefined when its shape is wrong. */
export function checkedExternalDiff(value: unknown): DomainDiff | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const d = value as Partial<DomainDiff>;
  const view = d.view ?? [];
  const fallbacks = d.fallback ?? [];
  if (
    !Array.isArray(d.changes) ||
    !Array.isArray(view) ||
    !Array.isArray(fallbacks) ||
    d.changes.length + view.length + fallbacks.length > MAX_CHANGES ||
    !d.changes.every(change) ||
    !view.every(change) ||
    !fallbacks.every(fallback)
  )
    return undefined;
  return { changes: d.changes, view, fallback: fallbacks };
}

export type ExternalSummary =
  | Readonly<{ ok: true; summary: ChangeSummary }>
  | Readonly<{ ok: false; reason: PreviewFailure }>;

/**
 * The change summary of an external Editor's kind. With a `review` export, its diff runs isolated,
 * is checked, and OEP counts the summary from it; without one, OEP's shared structural diff is
 * used. Never throws.
 */
export async function summarizeExternal(
  kind: { kind: string; display?: KindDisplay },
  module: ExternalDisplayModule | undefined,
  before: unknown,
  after: unknown,
  limits?: Partial<DisplayIsolationLimits>,
): Promise<ExternalSummary> {
  try {
    if (!module?.exports.includes('review'))
      return Object.freeze({
        ok: true,
        summary: summarizeChange({ ...kind, validate: () => true }, before, after),
      });
    const raw = await call(module, 'review', [before, after], limits);
    const diff = checkedExternalDiff(raw);
    if (!diff) return Object.freeze({ ok: false, reason: 'invalid-output' });
    return Object.freeze({
      ok: true,
      summary: summarizeDiff(kind, `ext:${kind.kind}`, diff, { before, after }),
    });
  } catch (error) {
    return Object.freeze({
      ok: false,
      reason: error instanceof PreviewFailed ? error.reason : 'threw',
    });
  }
}

/**
 * The display of a verified external package that declares `display@0-draft`: its declaration,
 * checked with the same rules as a built-in kind, and its display module (pinned by the package and
 * by its own hash) running only in the isolated runtime. Undefined when the package declares no
 * display; a Host then shows the kind as `other` with structural counts.
 */
export async function externalKindDisplay(
  verified: VerifiedPackage,
  limits?: Partial<DisplayIsolationLimits>,
): Promise<{ display: KindDisplay; module?: ExternalDisplayModule } | undefined> {
  const addon = verified.manifest.addons?.display;
  if (!addon) return undefined;
  const module = await admittedDisplayModule(verified);
  const { version: _version, module: _module, ...declaration } = addon;
  const display = isolatedKindDisplay(
    declaration as ExternalDisplayDeclaration,
    module ?? { source: '', exports: [] },
    limits,
  );
  return Object.freeze(module ? { display, module } : { display });
}
