import type { FictionMapContent } from '@editor-platform/fiction-map/model';
import type { EstimateDocument } from '@editor-platform/estimate-core';
import type { AnalysisDocument } from '@editor-platform/analysis-core';
import type { FinanceContent } from '@editor-platform/business-finance-core';
import type { KpiContent } from '@editor-platform/kpi-tree-core';
import type { ResearchContent } from '@editor-platform/research-core';
import type { ProcessContent } from '@editor-platform/business-process-core';
import type { Artifact } from '@editor-platform/artifact-core';
import type { BimDocument } from '@editor-platform/bim-core';
import type { CadDocument } from '@editor-platform/cad-core';
import type { CharacterDocument } from '@editor-platform/character-core';
import type { SimulationDocument } from '@editor-platform/simulation-core';
import type { ConstructionDocument } from '@editor-platform/construction-core';
import type { PcbDocument } from '@editor-platform/pcb-core';
import type { SchematicDocument } from '@editor-platform/schematic-core';
import type { LadderDocument } from '@editor-platform/ladder-core';
import type { CosimDocument } from '@editor-platform/cosim-core';
import type { DrawingDocument } from '@editor-platform/drawing-core';
import type { FactoryDocument } from '@editor-platform/factory-core';
import type { MindmapContent } from '@editor-platform/mindmap-core';
import type { AnimationHostContent } from '@editor-platform/animation-core/v2';
import type { SharedEditorSession } from '@editor-platform/collaboration-adapters';
import type { GeoDocument } from '@editor-platform/geo-core';
import type { ReactUiDocument } from '@editor-platform/react-ui-core';
import { upgradeGraphDocument, type GraphDocument } from '@editor-platform/structured-graph';
import { isSchedule, type ScheduleDocument } from '@editor-platform/schedule/model';
import { TemplateCatalog, builtinCatalog, LocalCatalog } from '@editor-platform/templates';
import { validContent, type Content, type StoredArtifact } from '../model';

/** Content kinds that templates and native reusable definitions can adapt. */
export type NativeContent = Exclude<
  Content,
  | FictionMapContent
  | EstimateDocument
  | AnalysisDocument
  | FinanceContent
  | KpiContent
  | ResearchContent
  | ProcessContent
  | ReactUiDocument
  | GraphDocument
  | GeoDocument
  | AnimationHostContent
  | ScheduleDocument
  | CadDocument
  | BimDocument
  | CharacterDocument
  | SimulationDocument
  | ConstructionDocument
  | MindmapContent
  | PcbDocument
  | SchematicDocument
  | LadderDocument
  | CosimDocument
  | DrawingDocument
  | FactoryDocument
>;
export function nativeContent(content: Content): NativeContent {
  if (validContent('fiction-map', content))
    throw Error('Fiction Map has no template/reuse/shared adapter');
  if (validContent('estimate', content)) throw Error('Estimate has no template/reuse adapter');
  if (validContent('analysis', content)) throw Error('Analysis has no template/reuse adapter');
  if ('money' in content && ('variants' in content || 'drivers' in content))
    throw Error('Business Editors have no template/reuse adapter');
  if (validContent('kpi-tree', content)) throw Error('KPI has no template/reuse adapter');
  if (validContent('research', content)) throw Error('Research has no template/reuse adapter');
  if (validContent('animation', content))
    throw new Error('Animation has no template/reuse adapter');
  if (validContent('geo', content)) throw new Error('Geo has no template/reuse adapter');
  if (upgradeGraphDocument(content)) throw new Error('Graph has no template/reuse adapter');
  if (isSchedule(content)) throw new Error('Schedule has no template/reuse adapter');
  if (validContent('cad', content)) throw new Error('3D CAD has no template/reuse adapter');
  if (validContent('bim', content)) throw new Error('Building has no template/reuse adapter');
  if (validContent('character', content))
    throw new Error('Character has no template/reuse adapter');
  if (validContent('simulation', content))
    throw new Error('Structural analysis has no template/reuse adapter');
  if (validContent('construction', content))
    throw new Error('Construction schedule has no template/reuse adapter');
  if (validContent('pcb', content)) throw new Error('Circuit board has no template/reuse adapter');
  if (validContent('schematic', content))
    throw new Error('Schematic has no template/reuse adapter');
  if (validContent('ladder', content)) throw new Error('Ladder has no template/reuse adapter');
  if (validContent('cosim', content))
    throw new Error('Co-simulation has no template/reuse adapter');
  if (validContent('drawing', content)) throw new Error('Drawing has no template/reuse adapter');
  if (validContent('factory', content)) throw new Error('Factory has no template/reuse adapter');
  if (validContent('mindmap', content)) throw new Error('Mind Map has no template/reuse adapter');
  if (validContent('react-ui', content))
    throw new Error('React UI uses its Host registrations, not native reusable definitions');
  return content as NativeContent;
}
export function nativeShared(
  session: SharedEditorSession<Content> | undefined,
): SharedEditorSession<NativeContent> | undefined {
  if (session && String(session.codec.domain) === 'react-ui')
    throw new Error('React UI uses its own domain operations');
  return session as SharedEditorSession<NativeContent> | undefined;
}
export function nativeRecord(record: StoredArtifact): Artifact<NativeContent> {
  nativeContent(record.draft.content);
  return record as Artifact<NativeContent>;
}
export const personalTemplates = new LocalCatalog();
export const templateCatalog = new TemplateCatalog([builtinCatalog(), personalTemplates]);
