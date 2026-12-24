import { expect, it } from 'vitest';
import { f01Empty, type CadTopologyTable, applyCadOperation } from '@editor-platform/cad-core';
import { importedAnalysisFaces } from './import-faces';
import { validateCadRecord, encodeBytes, sha256Ref } from '../cad/resources';
import {
  simulationSourceChoices,
  validateSimulationSources,
  portableSimulationRecord,
} from './source';
import { makeArtifact } from '../model';

it('pins the retained BRep and refuses broken bytes and ambiguous faces', async () => {
  const file = new Uint8Array([1, 2]),
    shape = new Uint8Array([3, 4]);
  const empty = f01Empty();
  const cad = applyCadOperation(empty, {
    type: 'insertImportedBody',
    assets: [
      {
        id: 'src',
        kind: 'source-step',
        mediaType: 'model/step',
        sha256: await sha256Ref(file),
        byteLength: file.length,
      },
      {
        id: 'rep',
        kind: 'normalized-brep',
        mediaType: 'model/x-occt-brep',
        sha256: await sha256Ref(shape),
        byteLength: shape.length,
      },
    ],
    feature: {
      id: 'imp',
      name: 'rounded.step',
      type: 'imported',
      inputFeatureIds: [],
      args: {
        kind: 'solid',
        sourceAssetId: 'src',
        brepAssetId: 'rep',
        importer: { id: empty.kernelProfile.id, buildHash: empty.kernelProfile.buildHash },
        sourceUnit: 'mm',
        scaleToMm: 1,
      },
    },
    body: {
      id: 'bar',
      name: 'bar',
      sourceFeatureId: 'imp',
      placementFeatureId: 'placed',
      appearance: { color: '#8899aa', opacity: 1 },
    },
  });
  const table: CadTopologyTable = {
    faces: [0, 1, 1].map((x) => ({ name: null, centroid: [x, 0, 0], area: 10 })),
    edges: [],
    vertices: [],
  };
  const names = importedAnalysisFaces(cad, 'bar', table).faces.map((f) => f.name);
  expect(names[0]).toContain(cad.assets[1].sha256);
  expect(names.slice(1)).toEqual([null, null]);
  expect(table.faces[0].name).toBeNull();
  const resources = cad.assets.map(({ kind, mediaType, byteLength, sha256 }, i) => ({
    kind,
    mediaType,
    byteLength,
    sha256,
    encoding: 'base64' as const,
    bytes: encodeBytes(i ? shape : file),
  }));
  const record = makeArtifact('cad', 1);
  record.versions = [{ versionId: 'v1', content: cad } as (typeof record.versions)[number]];
  expect(simulationSourceChoices([record])).toEqual([]);
  record.cadResources = resources;
  const [choice] = simulationSourceChoices([record]);
  const sim = portableSimulationRecord(makeArtifact('simulation', 1, undefined, choice));
  validateSimulationSources(sim);
  await validateCadRecord(sim);
  sim.cadResources![0].bytes = encodeBytes(shape);
  await expect(validateCadRecord(sim)).rejects.toThrow('hash mismatch');
});
