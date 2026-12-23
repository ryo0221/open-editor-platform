import {
  facetRegions,
  type FacetShell,
  topologyRefOf,
  type CadTopologyTable,
} from '@editor-platform/cad-core';
import {
  emptySimulation,
  freshSimulationId,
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
  context?: {
    shell: FacetShell;
    names?: string[];
    tables: Map<string, CadTopologyTable>;
    mesh: import('@editor-platform/geometry-fem').FemMesh;
  },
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
  const regions = context ? facetRegions(context.shell) : [];
  const targets = (regions.length ? regions : [[]]).map((region, k) => {
    const bodyId = k ? source.bodyId + '-' + k : source.bodyId;
    const topology = k ? context?.tables.get(bodyId) : table;
    if (!topology) throw Error('missing-body');
    const indices =
      regions.length > 1 ? region.flat().sort((a, b) => a - b) : origins.map((_, i) => i);
    const names = indices.map((i, j) => context?.names?.[i] ?? 'facet:' + j);
    return { bodyId, topology, names, indices, feature: k ? bodyId + '-placement' : featureId };
  });
  if (targets.length > 1) {
    doc.schemaVersion = 2;
    doc.bodies = targets.slice(1).map(({ bodyId }) => ({ bodyId, materialId: base.materialId }));
  }
  if (base.masses?.length || base.overrides?.length)
    throw Error('材料上書き・付加質量の再指定が必要です');
  for (const item of [...doc.loads, ...doc.constraints]) {
    if (!('targets' in item)) throw Error('missing-target');
    const rows = mapping.filter((m) => m.owner === item.id);
    if (!rows.length || rows.length !== item.targets.length) throw Error('missing-target');
    const measures = new Map<import('@editor-platform/simulation-core').SimulationTarget, number>();
    const transferred = new Map<
      string,
      import('@editor-platform/simulation-core').SimulationTarget
    >();
    const tags = new Set(rows.filter((r) => r.kind === 'face').flatMap((r) => r.analysis));
    for (const row of rows) {
      if (row.status !== 'resolved' || !row.analysis.length) throw Error('ambiguous-target');
      for (const tag of row.analysis) {
        let found = false;
        for (const [k, { bodyId, topology, names, indices, feature }] of targets.entries()) {
          const add = (kind: 'face' | 'edge', i: number) => {
            const entry = {
              kind,
              ref: topologyRefOf(topology, kind, i, feature),
              ...(k ? { body: bodyId } : {}),
            };
            measures.set(
              entry,
              kind === 'face' ? topology.faces[i].area : topology.edges[i].length,
            );
            transferred.set([bodyId, kind, i].join('/'), entry);
            found = true;
          };
          if (row.kind === 'face') {
            for (const [j, index] of indices.entries()) {
              if (origins[index] !== tag) continue;
              const name = names[j];
              if (names.some((n, r) => n === name && !tags.has(origins[indices[r]])))
                throw Error('partial-face');
              const matches = topology.faces.flatMap((f, i) =>
                f.name?.length === 1 && f.name[0] === name ? [i] : [],
              );
              if (matches.length !== 1) throw Error('ambiguous-facet');
              add('face', matches[0]);
            }
          } else if (context && row.kind === 'edge') {
            const { edges, nodes } = context.mesh;
            const chain = Array.from(
              edges.nodes.subarray(edges.offsets[tag], edges.offsets[tag + 1]),
            );
            const ids = chain.map((n) =>
              topology.vertices.flatMap((p, i) =>
                p.centroid.every((x, j) => Math.abs(x - nodes[3 * n + j]) < 1e-8) ? [i] : [],
              ),
            );
            if (ids.some((m) => m.length > 1)) throw Error('ambiguous-edge');
            if (!ids.some((m) => m.length)) continue;
            // Quadratic midpoint nodes are not CAD vertices.
            const stride = context.mesh.type === 'tet10' ? 2 : 1;
            if ((ids.length - 1) % stride !== 0) throw Error('missing-edge');
            for (let i = 0; i + stride < ids.length; i += stride) {
              const pair = topology.edges.flatMap((e, j) =>
                e.vertices.includes(ids[i][0]) && e.vertices.includes(ids[i + stride][0])
                  ? [j]
                  : [],
              );
              if (pair.length !== 1) throw Error('ambiguous-edge');
              add('edge', pair[0]);
            }
          }
        }
        if (!found) throw Error('missing-facet');
      }
    }
    item.targets = [...transferred.values()];
    if (item.kind === 'force') {
      const parts = targets
        .map(({ bodyId }) => item.targets.filter((t) => (t.body ?? source.bodyId) === bodyId))
        .filter((t) => t.length);
      if (parts.length > 1) {
        if (new Set(item.targets.map((t) => t.kind)).size !== 1) throw Error('mixed-load');
        const total = item.targets.reduce((a, t) => a + measures.get(t)!, 0);
        const force = item.force;
        parts.forEach((part, k) => {
          const share = part.reduce((a, t) => a + measures.get(t)!, 0) / total;
          const load = {
            ...item,
            targets: part,
            force: force.map((x) => x * share) as [number, number, number],
          };
          if (!k) Object.assign(item, load);
          else {
            load.id = freshSimulationId(doc, item.id + '-part');
            doc.loads.push(load);
            recheck.loadIds.push(load.id);
          }
        });
      }
    }
  }
  const errors = validateSimulation(doc);
  if (errors.length) throw Error(errors[0].code);
  return doc;
}
