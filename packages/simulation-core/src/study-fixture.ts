import {
  applyCadOperation,
  cadContentHash,
  f01Empty,
  faceRef,
  position,
  mm,
  identityQuaternion,
} from '@editor-platform/cad-core';
import { simulationFixture } from './fixtures';

/** A single parameter bar in axial tension. The end resultants stay at 500 N. */
export function optimizationFixture() {
  const { doc } = simulationFixture();
  const cad = applyCadOperation(f01Empty(), {
    type: 'insertFeatures',
    parameters: [{ id: 'L', name: 'Length', type: 'length', value: 60 }],
    features: [
      {
        id: 'block',
        name: 'Block',
        type: 'box',
        inputFeatureIds: [],
        args: {
          origin: position(0, 0, 0),
          orientation: identityQuaternion(),
          size: [{ parameterId: 'L' }, mm(20), mm(20)],
        },
      },
    ],
    bodies: [
      {
        id: 'bar',
        sourceFeatureId: 'block',
        placementFeatureId: 'placed',
        appearance: { color: '#94a3b8', opacity: 1 },
        name: 'Bar',
      },
    ],
  });
  doc.source = {
    artifactId: 'cad-bar',
    bodyId: 'bar',
    contentHash: cadContentHash(cad),
    versionId: 'v1',
  };
  doc.constraints = [
    {
      id: 'fix-left',
      kind: 'fixed',
      name: 'Fixed',
      targets: [{ kind: 'face', ref: faceRef('placed', ['-x'], [0, 10, 10], 400) }],
    },
  ];
  doc.loads = [
    {
      id: 'tip-load',
      kind: 'force',
      name: 'Pull',
      targets: [{ kind: 'face', ref: faceRef('placed', ['+x'], [60, 10, 10], 400) }],
      force: [500, 0, 0],
    },
  ];
  doc.mesh = { ...doc.mesh, size: 14, minSize: 3, grading: 1.5 };
  doc.studies[0].convergence = { levels: 2, metrics: ['max-displacement'], tolerance: 0.02 };
  return { doc, cad };
}
