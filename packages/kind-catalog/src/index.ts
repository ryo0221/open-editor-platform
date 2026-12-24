// The built-in kinds' display catalog (docs/deliverable-display-design.md): what a Host needs to
// show and summarize a deliverable of any built-in kind without a DOM and without Host data. A Host
// that shows deliverables on a server (a list of changed deliverables, a card) reads this list
// instead of keeping its own table of kinds, so a kind added to the platform shows with no Host
// change. Creating and editing content still need the Host's own kinds (their Host inputs); this
// list validates content only for kinds that need no Host input to do so.
import {
  displayOf,
  registerKind,
  summarizeDiff,
  type ChangeSummary,
  type KindArea,
  type KindDefinition,
  type KindDisplay,
  type RegisteredKind,
} from '@editor-platform/artifact-kinds';
import { reviewDiffOf } from '@editor-platform/artifact-kinds/operations';
import { analysisKind } from '@editor-platform/analysis/kind';
import { animationKind } from '@editor-platform/animation/kind';
import { bimKind } from '@editor-platform/bim/kind';
import { businessFinanceKind } from '@editor-platform/business-finance/kind';
import { businessProcessKind } from '@editor-platform/business-process/kind';
import { cadKind } from '@editor-platform/cad/kind';
import { characterKind } from '@editor-platform/character/kind';
import { constructionKind } from '@editor-platform/construction/kind';
import { cosimKind } from '@editor-platform/cosim/kind';
import { designKind } from '@editor-platform/design/kind';
import { documentKind } from '@editor-platform/document/kind';
import { drawingKind } from '@editor-platform/drawing/kind';
import { estimateKind } from '@editor-platform/estimate/kind';
import { factoryKind } from '@editor-platform/factory/kind';
import { fictionMapKind } from '@editor-platform/fiction-map/kind';
import { geoKind } from '@editor-platform/geo-inspector/kind';
import { kpiTreeKind } from '@editor-platform/kpi-tree/kind';
import { researchKind } from '@editor-platform/research/kind';
import { ladderKind } from '@editor-platform/ladder/kind';
import { mindmapKind } from '@editor-platform/mindmap/kind';
import { pcbKind } from '@editor-platform/pcb/kind';
import { reactUiKind } from '@editor-platform/react-ui/kind';
import { fileKind, reviewKind } from '@editor-platform/review-surfaces/kind';
import { scheduleKind } from '@editor-platform/schedule/kind';
import { schematicKind } from '@editor-platform/schematic/kind';
import { simulationKind } from '@editor-platform/simulation/kind';
import { slideKind } from '@editor-platform/slide/kind';
import { dataKind } from '@editor-platform/structured-data/kind';
import { structuredGraphKind } from '@editor-platform/structured-graph/kind';
import { whiteboardKind } from '@editor-platform/whiteboard/kind';

/**
 * A Host input the catalog does not have. Kinds read their Host inputs only to create content,
 * validate it, apply operations or build conformance samples (KindHostInput.affects), never to
 * display or summarize, so reaching one here is a bug in the kind.
 */
function absent(name: string): never {
  throw new Error(`The display catalog has no Host input "${name}"`);
}

/** The built-in definitions, office first then engineering, each in the Playground's list order. */
const definitions: readonly KindDefinition<unknown>[] = [
  estimateKind,
  analysisKind,
  businessProcessKind,
  businessFinanceKind,
  kpiTreeKind,
  researchKind,
  animationKind,
  fictionMapKind,
  geoKind,
  structuredGraphKind({
    create: () => absent('create'),
    profileFor: () => absent('profileFor'),
  }),
  reactUiKind(() => absent('starter')),
  documentKind,
  dataKind,
  reviewKind,
  fileKind,
  whiteboardKind,
  mindmapKind,
  designKind,
  slideKind,
  scheduleKind(() => absent('timeZone')),
  cadKind({ id: 'display-catalog', buildHash: `sha256:${'0'.repeat(64)}` }),
  bimKind,
  characterKind,
  simulationKind,
  constructionKind,
  pcbKind,
  schematicKind,
  ladderKind,
  cosimKind,
  drawingKind,
  factoryKind,
] as readonly KindDefinition<unknown>[];

/** One built-in kind as a Host shows it. */
export interface CatalogKind {
  readonly kind: string;
  readonly area: KindArea;
  readonly label: string;
  readonly icon: string;
  readonly description: string;
  /** The kind's display declaration as registered (frozen), when it declares one. */
  readonly display?: KindDisplay;
  /**
   * Whether stored content is this kind's content, when the kind can tell without Host inputs.
   * Absent for a kind whose Host inputs decide validity (KindHostInput.affects has `validate`): the
   * Host checks such content with its own kind. A Host that stores content under a kind name of its
   * own checks here that the content really is this kind's before it shows a summary.
   */
  readonly validate?: (content: unknown) => boolean;
  /** The registered kind, for the shared display functions. Its create/validate are not usable. */
  readonly registered: Pick<RegisteredKind, 'kind' | 'display' | 'operations'>;
}

const catalog: readonly CatalogKind[] = Object.freeze(
  definitions.map((definition) => {
    const registered = registerKind(definition);
    const hostValidated = registered.hostInputs?.some((input) =>
      input.affects.includes('validate'),
    );
    return Object.freeze({
      kind: registered.kind,
      area: registered.area,
      label: registered.label,
      icon: registered.icon,
      description: registered.description,
      ...(registered.display ? { display: registered.display } : {}),
      ...(hostValidated ? {} : { validate: (content: unknown) => registered.validate(content) }),
      registered: Object.freeze({
        kind: registered.kind,
        ...(registered.display ? { display: registered.display } : {}),
        ...(registered.operations ? { operations: registered.operations } : {}),
      }),
    });
  }),
);
const byKind = new Map(catalog.map((entry) => [entry.kind, entry]));

/** Every built-in kind, office first then engineering. */
export function catalogKinds(): readonly CatalogKind[] {
  return catalog;
}

/** The built-in kind stored under `kind`, or undefined (an external or unknown kind). */
export function catalogKindOf(kind: string): CatalogKind | undefined {
  return byKind.get(kind);
}

/** The display with its defaults filled in (family, icon name, units, preview capability). */
export function catalogDisplayOf(entry: CatalogKind): ReturnType<typeof displayOf> {
  return displayOf(entry.registered);
}

/**
 * The change summary from `before` to `after`, counted exactly as `summarizeChange` counts it in
 * a Host that registered the kind: the kind's own review diff, otherwise the shared structural
 * diff. Synchronous and proportional to the contents' size: a Host runs it off its UI or request
 * thread for large contents (docs/deliverable-display-design.md).
 */
export function summarizeCatalogChange(
  entry: CatalogKind,
  before: unknown,
  after: unknown,
): ChangeSummary {
  // The review diff reads only the kind's operations; nothing here validates content.
  const diff = reviewDiffOf({ ...entry.registered, validate: () => false });
  return summarizeDiff(entry.registered, diff.domain, diff.diff(before, after), { before, after });
}
