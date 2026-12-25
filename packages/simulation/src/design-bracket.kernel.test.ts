import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { cadContentHash, type CadDocument } from '@editor-platform/cad-core';
import { evaluateCad } from '@editor-platform/cad-kernel-occt';
import {
  bracketDesignFixture,
  lBracket,
  lBracketCad,
  type LBracketOptions,
  designMassKg,
  designPlan,
  inspectDesignGeometry,
  optimizationCandidate,
} from '@editor-platform/simulation-core';
import { beforeAll, describe, expect, it } from 'vitest';
import { cadKernelBuild } from '../../../scripts/cad-kernel/build.mjs';

/**
 * #305 (execution-design.md §4): the bracket example on the real kernel. Candidates across the
 * variables' ranges regenerate as one closed solid whose volume is the hand calculation's and
 * whose protected faces come back after a save and reload; a rib over a hole, a fillet through
 * the holes and a split mount face are rejected with their reason, so they are never analysed.
 */
const root = path.resolve(__dirname, '../../..');
const kernel = process.env.CAD_OCCT_DIST ?? path.join(root, 'work/cad-kernel');
const available = existsSync(path.join(kernel, cadKernelBuild.wasm));

describe.skipIf(!available)('the bracket example on the kernel (#305)', () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let oc: any;
  beforeAll(async () => {
    const wasm = readFileSync(path.join(kernel, cadKernelBuild.wasm));
    expect(createHash('sha256').update(wasm).digest('hex')).toBe(cadKernelBuild.wasmSha256);
    globalThis.require ??= createRequire(import.meta.url);
    const { default: factory } = await import(
      pathToFileURL(path.join(kernel, cadKernelBuild.js)).href
    );
    oc = await factory({ wasmBinary: wasm });
  }, 120_000);

  const { record, base } = bracketDesignFixture();
  const evaluate = async (cad: CadDocument) => {
    const { evaluation, meshes } = await evaluateCad(oc, cad, cadContentHash(cad));
    return { evaluation, topology: meshes.find((m) => m.bodyId === 'bracket')?.topology };
  };
  /** The candidate's shape, and the shape of what a save wrote and a reload read back. */
  const inspect = async (cad: CadDocument) => {
    const first = await evaluate(cad);
    const saved = JSON.parse(JSON.stringify(cad)) as CadDocument;
    expect(cadContentHash(saved)).toBe(cadContentHash(cad));
    return inspectDesignGeometry(record, {
      evaluation: first.evaluation,
      bodyId: 'bracket',
      topology: first.topology,
      reloaded: (await evaluate(saved)).topology,
    });
  };
  /**
   * The volume by hand: base and wall, the rib triangle, the corner fillet's fill along the
   * width less the rib (which already covers it there), less the two holes.
   */
  const volume = (t: number, rib: number, r: number) => {
    const { length, width, height, ribLeg, holeDiameter } = lBracket;
    const fill = (1 - Math.PI / 4) * r * r;
    return (
      length * width * t +
      t * width * (height - t) +
      (ribLeg * ribLeg * rib) / 2 +
      fill * (width - rib) -
      2 * Math.PI * (holeDiameter / 2) ** 2 * t
    );
  };

  it('regenerates candidates across the ranges as one closed solid with its mass', async () => {
    const plan = designPlan(record);
    for (const values of [
      [4, 3, 2],
      [3, 2, 1],
      [6.5, 6, 4.5],
      [10, 10, 8],
      [3, 10, 8],
      [10, 2, 1],
    ] as [number, number, number][]) {
      const candidate = optimizationCandidate(plan, base, values);
      const geometry = await inspect(candidate.cad);
      expect(geometry, values.join()).toMatchObject({ status: 'ok', reasons: [] });
      expect(geometry.faces.every((f) => f.resolved)).toBe(true);
      expect(geometry.kernelBuild).toBeTruthy();
      expect(geometry.volumeMm3! / volume(...values)).toBeCloseTo(1, 6);
      // 2,700 kg/m³: the mass is the kernel's volume times the requirement's density.
      expect(
        designMassKg(geometry.volumeMm3!, record.requirement.material.densityKgM3),
      ).toBeCloseTo(geometry.volumeMm3! * 2.7e-6, 12);
    }
    expect(designMassKg(volume(4, 3, 2), lBracket.densityKgM3) * 1000).toBeCloseTo(47.58, 2);
  }, 600_000);

  it('rejects the counter-examples with their reason', async () => {
    const reasons = async (options: LBracketOptions) => {
      const geometry = await inspect(lBracketCad(options));
      expect(geometry.status).toBe('rejected');
      expect(geometry.volumeMm3).toBeNull();
      return {
        reasons: geometry.reasons,
        lost: geometry.faces.filter((f) => !f.resolved).map((f) => f.role),
      };
    };
    // The holes moved under the rib: the rib fills part of the first one.
    expect(await reasons({ holeX: 20, holeY: [17, 30] })).toEqual({
      reasons: ['protected-changed', 'hole-moved'],
      lost: ['hole-1', 'hole-2'],
    });
    // A slot across the mount face leaves two faces of its name.
    expect(await reasons({ slot: true })).toEqual({
      reasons: ['face-ambiguous'],
      lost: ['mount-face'],
    });
    // A corner radius far past its range runs through the holes.
    expect((await reasons({ r: 45 })).lost).toContain('hole-1');
  }, 600_000);
});
