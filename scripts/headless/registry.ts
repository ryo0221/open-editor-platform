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
import { researchKind } from '@editor-platform/research/kind';
import { mindmapKind } from '@editor-platform/mindmap/kind';
import { reactUiKind } from '@editor-platform/react-ui/kind';
import { fileKind, reviewKind } from '@editor-platform/review-surfaces/kind';
import { scheduleKind } from '@editor-platform/schedule/kind';
import { slideKind } from '@editor-platform/slide/kind';
import { dataKind } from '@editor-platform/structured-data/kind';
import { structuredGraphKind } from '@editor-platform/structured-graph/kind';
import { whiteboardKind } from '@editor-platform/whiteboard/kind';
import { bimKind } from '@editor-platform/bim/kind';
import { cadKind } from '@editor-platform/cad/kind';
import { characterKind } from '@editor-platform/character/kind';
import { constructionKind } from '@editor-platform/construction/kind';
import { cosimKind } from '@editor-platform/cosim/kind';
import { drawingKind } from '@editor-platform/drawing/kind';
import { factoryKind } from '@editor-platform/factory/kind';
import { ladderKind } from '@editor-platform/ladder/kind';
import { pcbKind } from '@editor-platform/pcb/kind';
import { schematicKind } from '@editor-platform/schematic/kind';
import { simulationKind } from '@editor-platform/simulation/kind';
import { workflowDefinitionKind } from '@editor-platform/workflow-definition/kind';
import {
  createKindRegistry,
  registerKind,
  type KindDefinition,
} from '@editor-platform/artifact-kinds';
import { contentHash, deepFreeze } from '@editor-platform/artifact-core';
import { isReactUiDocument } from '@editor-platform/react-ui-core';
import { isGraphDocument, isGraphProfile } from '@editor-platform/structured-graph/model';
import type { HostInputs } from './api';

// Assemble from the domain packages. No Host templates or UI registrations are imported.
const builtins: readonly KindDefinition<unknown>[] = [
  estimateKind,
  analysisKind,
  businessProcessKind,
  businessFinanceKind,
  kpiTreeKind,
  researchKind,
  animationKind,
  fictionMapKind,
  geoKind,
  documentKind,
  dataKind,
  reviewKind,
  fileKind,
  whiteboardKind,
  mindmapKind,
  designKind,
  slideKind,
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
  workflowDefinitionKind,
];
export async function assemble(inputs: HostInputs) {
  const definitions = [...builtins];
  const unavailable: { kind: string; reason: string }[] = [];
  const pins = new Map<string, string>();
  // Snapshot the exact data the factories close over, before hashing or awaiting anything.
  const configured = new Map<string, unknown>();
  function add<K extends keyof HostInputs>(
    kind: string,
    input: K,
    factory: (data: NonNullable<HostInputs[K]>) => KindDefinition<unknown> | undefined,
  ) {
    let def;
    try {
      const data = deepFreeze(structuredClone(inputs[input]));
      if (data != null) def = factory(data);
      if (def && def.validate(def.create(1).content)) configured.set(kind, data);
      else def = undefined;
    } catch {
      // Invalid native templates, profiles and zones disable only the affected kind.
      def = undefined;
    }
    if (!def) {
      unavailable.push({
        kind,
        reason: inputs[input] === undefined ? 'missing ' + input : 'invalid ' + input,
      });
      return;
    }
    if (def.kind !== kind) throw Error('Unexpected factory for ' + kind);
    definitions.push(def);
  }
  add('cad', 'kernel', (kernel) => {
    const { id, buildHash } = kernel;
    if (
      typeof id !== 'string' ||
      !id.trim() ||
      id === 'unavailable' ||
      typeof buildHash !== 'string' ||
      !/^sha256:[a-f0-9]{64}$/.test(buildHash) ||
      /^sha256:0+$/.test(buildHash)
    )
      return;
    const cad = cadKind({ id, buildHash });
    return {
      ...cad,
      validate(value): value is unknown {
        return (
          cad.validate(value) &&
          value.kernelProfile.id === id &&
          value.kernelProfile.buildHash === buildHash
        );
      },
    };
  });
  add('schedule', 'timeZone', (timeZone) =>
    typeof timeZone === 'string' && timeZone.trim() ? scheduleKind(() => timeZone) : undefined,
  );
  add('react-ui', 'starter', (starter) =>
    isReactUiDocument(starter) ? reactUiKind(() => structuredClone(starter)) : undefined,
  );
  add('structured-graph', 'graph', (graph) => {
    const { template, profile } = graph;
    if (!isGraphDocument(template) || !isGraphProfile(profile)) return;
    return structuredGraphKind({
      create: () => structuredClone(template),
      profileFor: (g) =>
        g.profile.id === profile.id && g.profile.version === profile.version ? profile : undefined,
    });
  });
  for (const [kind, data] of configured) pins.set(kind, await contentHash(data));
  const registry = createKindRegistry(definitions.map((d) => registerKind(d)));
  return { registry, unavailable: deepFreeze(unavailable), pins };
}
