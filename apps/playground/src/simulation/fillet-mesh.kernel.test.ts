import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { applyCadOperation, cadContentHash, mm } from '@editor-platform/cad-core';
import { evaluateCad } from '@editor-platform/cad-kernel-occt';
import { meshSurfaceReport, type FemMesherModule } from '@editor-platform/fem-mesher';
import {
  meshPassesShapeLimits,
  meshRetrySettings,
  meshWithinShapeLimits,
  runDeflectionMm,
} from '@editor-platform/simulation';
import { bracketDesignFixture, lBracketCad } from '@editor-platform/simulation-core';
import { beforeAll, describe, expect, it } from 'vitest';
import { cadKernelBuild } from '../../../../scripts/cad-kernel/build.mjs';

/**
 * #420: a bracket whose rib meets the wall and the base in fillets (the eight concave edges at
 * the rib's root, radius 2). The kernel returns each blend strip, about 3 mm wide and up to
 * 50 mm long, as slivers as long as the strip, and the surface the run asks for first cannot be
 * meshed within the shape limits whatever the volume mesher's retries. The surface with the
 * narrow faces meshed in rows across (`CadAnalysisSurfaceRequest.narrowFaces`, the run's last
 * retry) can. The limits are the run's own.
 */
const root = path.resolve(__dirname, '../../../..');
const kernel = process.env.CAD_OCCT_DIST ?? path.join(root, 'work/cad-kernel');
const mesher = process.env.FEM_MESHER_DIST ?? path.join(root, 'work/fem-mesher');
const available =
  existsSync(path.join(kernel, cadKernelBuild.wasm)) &&
  existsSync(path.join(mesher, 'fem-mesher.wasm'));

describe.skipIf(!available)(
  'a bracket with filleted rib roots on the kernel and Netgen (#420)',
  () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let oc: any;
    let fem: FemMesherModule;
    beforeAll(async () => {
      const wasm = readFileSync(path.join(kernel, cadKernelBuild.wasm));
      expect(createHash('sha256').update(wasm).digest('hex')).toBe(cadKernelBuild.wasmSha256);
      globalThis.require ??= createRequire(import.meta.url);
      const { default: factory } = await import(
        pathToFileURL(path.join(kernel, cadKernelBuild.js)).href
      );
      oc = await factory({ wasmBinary: wasm });
      const create = (await import(pathToFileURL(path.join(mesher, 'fem-mesher.mjs')).href)) as {
        default: () => Promise<FemMesherModule>;
      };
      fem = await create.default();
    }, 300_000);

    it('meshes within the shape limits only with its blend strips meshed in rows across', async () => {
      const [t, rib] = [7, 4];
      let cad = lBracketCad({ t, rib, r: 3 });
      const before = cad.bodies.find((b) => b.id === 'bracket')!.resultFeatureId;
      const first = await evaluateCad(oc, cad, cadContentHash(cad));
      const tp = first.meshes.find((m) => m.bodyId === 'bracket')!.topology!;
      // The concave edges where the rib meets the wall and the base.
      const edges = tp.edges.filter((e) => {
        const [x, y, z] = e.centroid;
        const names = e.faces.map((f) => JSON.stringify(tp.faces[f]!.name));
        return (
          names.filter((n) => n.includes('rib-body')).length === 1 &&
          x >= t - 0.1 &&
          z >= t - 0.1 &&
          Math.abs(y - 20) <= rib / 2 + 0.1
        );
      });
      expect(edges).toHaveLength(8);
      cad = applyCadOperation(cad, {
        type: 'detailBody',
        bodyId: 'bracket',
        placementFeatureId: 'root-placement',
        feature: {
          id: 'root',
          name: 'Rib root',
          type: 'fillet',
          inputFeatureIds: [before],
          args: {
            radius: mm(2),
            edges: edges.map((e) => ({
              kind: 'edge' as const,
              featureId: before,
              name: e.faces
                .map((f) => tp.faces[f]!.name!)
                .sort((p, q) => (JSON.stringify(p) < JSON.stringify(q) ? -1 : 1)) as never,
              hint: { centroid: e.centroid, size: e.length },
            })),
          },
        },
      } as never);
      const settings = bracketDesignFixture('demo').base.analysis.mesh;
      const sizing = {
        type: 'tet10' as const,
        size: settings.size,
        minSize: settings.minSize,
        grading: settings.grading,
      };
      const request = {
        bodyId: 'bracket',
        deflectionMm: runDeflectionMm(settings.minSize),
        clampDeflection: true,
        maxEdgeMm: settings.size,
        minEdgeMm: settings.minSize,
        faceSizes: [],
        preparation: { removeHolesBelow: null, removeFilletsBelow: null, removeFaces: [] },
      };
      const meshOf = async (extra: object) => {
        const out = await evaluateCad(oc, cad, cadContentHash(cad), {
          analysisSurface: { ...request, ...extra },
        });
        const result = out.analysisSurface!;
        if (!('surface' in result)) throw new Error(result.code);
        const { surface } = result;
        return meshWithinShapeLimits(meshSurfaceReport(fem, surface, sizing), (retry) =>
          meshSurfaceReport(fem, surface, meshRetrySettings(sizing, retry)),
        );
      };
      // As the run asks first, and with its earlier retry (#343): neither passes.
      expect(meshPassesShapeLimits(await meshOf({}))).toBe(false);
      expect(meshPassesShapeLimits(await meshOf({ gradedSlack: 0.05 }))).toBe(false);
      // With the narrow faces in rows (the run's last retry, with its angular deflection).
      const rows = await meshOf({ narrowFaces: true, angularDeflectionRad: 1.3 });
      expect(meshPassesShapeLimits(rows)).toBe(true);
    }, 900_000);
  },
);
