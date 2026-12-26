import { createFilmLedger, type DataTemplateId } from '../app/film-ledger';
// The Playground's office kinds, in the order the Playground lists them. Each shared definition
// comes from its package's `./kind`; only Host data (templates, time zone) is supplied here.
import { registerKind, type KindDefinition } from '@editor-platform/artifact-kinds';
import { analysisKind } from '@editor-platform/analysis/kind';
import { animationKind } from '@editor-platform/animation/kind';
import { businessFinanceKind } from '@editor-platform/business-finance/kind';
import { businessProcessKind } from '@editor-platform/business-process/kind';
import { designKind } from '@editor-platform/design/kind';
import { documentKind } from '@editor-platform/document/kind';
import { estimateKind } from '@editor-platform/estimate/kind';
import { fictionMapKind } from '@editor-platform/fiction-map/kind';
import { geoKind } from '@editor-platform/geo-inspector/kind';
import { kpiTreeKind } from '@editor-platform/kpi-tree/kind';
import { mindmapKind } from '@editor-platform/mindmap/kind';
import { reactUiKind } from '@editor-platform/react-ui/kind';
import { researchKind } from '@editor-platform/research/kind';
import { fileKind, reviewKind } from '@editor-platform/review-surfaces/kind';
import { scheduleKind } from '@editor-platform/schedule/kind';
import { slideKind } from '@editor-platform/slide/kind';
import { dataKind } from '@editor-platform/structured-data/kind';
import { structuredGraphKind } from '@editor-platform/structured-graph/kind';
import { whiteboardKind } from '@editor-platform/whiteboard/kind';
import { createReferenceDocument } from '../../../react-ui-reference/src/catalog';
import { graphProfileFor, graphTemplates } from '../app/graph-templates';
import { createFmeaArtifact } from '../app/fmea-templates';

/** The kinds built from Host data; kinds/office/*.tsx pairs these same objects with Surfaces. */
export const graphDefinition = structuredGraphKind({
  create: (template = 'relations') => graphTemplates.find((t) => t.id === template)!.create(),
  profileFor: graphProfileFor,
  sectionTemplate: 'architecture',
});
/** Structured Data with the Host's prototype FMEA and film ledger presets (docs/prototypes/fmea.md). */
export const dataDefinition: typeof dataKind = {
  ...dataKind,
  create: (count, options) => {
    const template = (options as { template?: DataTemplateId } | undefined)?.template;
    if (template === 'shot-list' || template === 'take-list') return createFilmLedger(template);
    return template && template !== 'blank'
      ? createFmeaArtifact(template)
      : dataKind.create(count, options);
  },
};
export const reactUiDefinition = reactUiKind(() => createReferenceDocument());
export const scheduleDefinition = scheduleKind(
  () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC',
);

/** The typed definitions, in list order (kinds/surfaces.ts checks each has one Surface). */
export const officeDefinitions: readonly KindDefinition<unknown>[] = [
  estimateKind,
  analysisKind,
  businessProcessKind,
  businessFinanceKind,
  kpiTreeKind,
  researchKind,
  animationKind,
  fictionMapKind,
  geoKind,
  graphDefinition,
  reactUiDefinition,
  documentKind,
  dataDefinition,
  reviewKind,
  fileKind,
  whiteboardKind,
  mindmapKind,
  designKind,
  slideKind,
  scheduleDefinition,
];

export const officeKinds = officeDefinitions.map((definition) => registerKind(definition));
