import { topologyRefOf, type CadTopologyTable } from '@editor-platform/cad-core';
import {
  emptySimulation,
  validateSimulation,
  type SimulationDocument,
  type MappingRow,
} from '@editor-platform/simulation-core';

/** Transfer only a verified single-body static load case. Origin tags refer to
 * the exact final mesh used to extract this shell. Never match by distance. */
export function reanalysis(
  source: SimulationDocument['source'],
  base: SimulationDocument,
  studyId: string,
  mapping: MappingRow[],
  origins: number[],
  table: CadTopologyTable,
  featureId: string,
) {
  const study = base.studies.find((s) => s.id === studyId);
  if (study?.kind !== 'linear-static' || study.test || base.bodies?.length || base.sheets?.length)
    throw Error('unsupported-study');
  const doc = emptySimulation(source, '再解析 ' + source.bodyId);
  doc.schemaVersion = base.schemaVersion;
  doc.materialId = base.materialId;
  doc.materials = structuredClone(base.materials);
  doc.mesh = {
    ...structuredClone(base.mesh),
    local: [],
    facetToleranceMm: Math.min(0.3, base.mesh.minSize / 10),
  };
  const recheck = structuredClone(study);
  for (const metric of ['max-displacement', 'max-von-mises'] as const)
    if (!recheck.convergence.metrics.includes(metric)) recheck.convergence.metrics.push(metric);
  doc.studies = [recheck];
  doc.loads = structuredClone(base.loads.filter((l) => study.loadIds.includes(l.id)));
  doc.constraints = structuredClone(
    base.constraints.filter((l) => study.constraintIds.includes(l.id)),
  );
  const names = new Map<string, number>();
  table.faces.forEach((f, i) => {
    if (f.name?.length === 1) {
      const key = f.name[0];
      names.set(key, names.has(key) ? -1 : i);
    }
  });
  for (const item of [...doc.loads, ...doc.constraints]) {
    if (!('targets' in item)) throw Error('missing-target');
    const rows = mapping.filter((m) => m.owner === item.id);
    if (rows.length !== item.targets.length || !rows.length) throw Error('missing-target');
    const faces = new Set<number>();
    for (const row of rows) {
      if (row.kind !== 'face' || row.status !== 'resolved' || !row.analysis.length)
        throw Error('ambiguous-target');
      for (const tag of row.analysis) {
        let found = false;
        origins.forEach((origin, i) => {
          if (origin !== tag) return;
          const index = names.get('facet:' + i);
          if (index === undefined || index < 0 || faces.has(index)) throw Error('ambiguous-facet');
          faces.add(index);
          found = true;
        });
        if (!found) throw Error('missing-facet');
      }
    }
    item.targets = [...faces].map((i) => ({
      kind: 'face',
      ref: topologyRefOf(table, 'face', i, featureId),
    }));
  }
  const errors = validateSimulation(doc);
  if (errors.length) throw Error(errors[0].code);
  return doc;
}
