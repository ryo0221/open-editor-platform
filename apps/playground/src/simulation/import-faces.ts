import type { CadDocument, CadTopologyTable } from '@editor-platform/cad-core';

// Only the pinned analysis receives these names. CAD recipe references stay unchanged.
// A repeated signature is deliberately unpickable, never disambiguated by face order.
export function importedAnalysisFaces(cad: CadDocument, bodyId: string, table: CadTopologyTable) {
  const body = cad.bodies.find((b) => b.id === bodyId);
  const placement = cad.features.find((f) => f.id === body?.resultFeatureId);
  const feature = cad.features.find((f) => f.id === placement?.inputFeatureIds[0]);
  if (feature?.type !== 'imported') return table;
  const brep = cad.assets.find((a) => a.id === feature.args.brepAssetId);
  if (!brep) return table;
  const names = table.faces.map((f) =>
    [...f.centroid, f.area].map((x) => Number(x.toFixed(7)).toFixed(7)).join(','),
  );
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return {
    ...table,
    faces: table.faces.map((f, i) =>
      f.name || counts.get(names[i]) !== 1 ? f : { ...f, name: ['brep', brep.sha256, names[i]] },
    ),
  };
}
