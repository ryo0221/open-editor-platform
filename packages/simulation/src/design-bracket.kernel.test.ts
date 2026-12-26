import { stepTransfer } from './step-transfer';
import { stepStageSettings, type StepAnswer } from './step-series';
import { execFileSync } from 'node:child_process';
import { Buffer } from 'node:buffer';
import { reanalysisDeviation, deviationOverlay } from './step-deviation';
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
  addDesignGeneration,
  designCandidate,
  confirmDesignRequirement,
  designDeviationEvidence,
  readStepDeviation,
  stepShapeHash,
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
  it.runIf(process.env.CAD_CONTROL_PYTHON).each([
    [6, 4, 2.5],
    [4, 4, 2],
  ])(
    'keeps unsupported real bracket generations on hold across B/C/D (#463) t=%d',
    async (t, rib, radius) => {
      let history = confirmDesignRequirement(record, 'test', '2026-12-24T12:00:00Z');
      const steps: Uint8Array[] = [];
      for (const [i, values] of [
        record.variables.map((v) => v.initial),
        [t, rib, radius],
      ].entries()) {
        const id = 'G' + i;
        const candidate = optimizationCandidate(designPlan(history), base, values);
        const geometry = await inspect(candidate.cad);
        expect(geometry.status).toBe('ok');
        history = addDesignGeneration(history, base, {
          id,
          parent: i ? 'G0' : null,
          origin: i ? 'manual' : 'initial',
          values,
          geometry,
        });
        const made = designCandidate(history, base, id);
        if (!made.ok) throw Error(made.reason);
        const { step } = await evaluateCad(oc, made.request.cad, made.request.contentHash, {
          step: true,
        });
        if (!step?.length) throw Error('missing STEP');
        steps.push(step);
      }
      const inputs = { before: stepShapeHash(steps[0]!), after: stepShapeHash(steps[1]!) };
      expect(inputs.before).not.toBe(inputs.after);
      const request = {
        inputs,
        requestedProtection: [],
        toleranceMm: '1',
        accuracyMm: '0.01',
        budgetPerDirection: 300,
      };
      const assess = (requestedProtection: number[]) =>
        execFileSync(
          process.env.CAD_CONTROL_PYTHON!,
          [path.join(root, 'scripts/fem-mesher/deviation_study.py')],
          {
            encoding: 'utf8',
            input: JSON.stringify({
              ...request,
              requestedProtection,
              before: Buffer.from(steps[0]!).toString('base64'),
              after: Buffer.from(steps[1]!).toString('base64'),
            }),
          },
        );
      const evidence = readStepDeviation(JSON.parse(assess([])), request);
      if (t === 4) {
        expect(evidence.sectionBound).toMatchObject({ axis: 1, upperExactMm: '1/2', upperMm: 0.5 });
        expect(evidence.sectionBound!.pairs).toHaveLength(15);
        expect(reanalysisDeviation(evidence, inputs.before, inputs.after).sectionBound).toEqual(
          evidence.sectionBound,
        );
        expect(() =>
          readStepDeviation(
            {
              ...evidence,
              sectionBound: { ...evidence.sectionBound, upperExactMm: '1/4', upperMm: 0.25 },
            },
            request,
          ),
        ).toThrow();
        const requestedProtection = [8, 14];
        const editable = [1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12, 13, 15];
        const policy = {
          ...request,
          requestedProtection,
          edits: [{ id: 'rib', before: editable, after: editable }],
        };
        const report = JSON.parse(assess(requestedProtection));
        const plan = stepTransfer(
          report,
          policy,
          { kind: 'fixed', id: 'mount', dofs: 'xyz', faces: [14] },
          {
            kind: 'cases',
            id: 'tip',
            faces: [8],
            cases: [{ id: 'pull', label: 'pull', force: [500, 0, 0], moment: [0, 0, 0] }],
          },
        );
        expect(plan.review.evidence.forward?.intervalExactMm).toEqual(['1/2', '1/2']);
        expect(plan.review.evidence.reverse?.intervalExactMm).toEqual(['1/2', '1/2']);
        if (process.env.FEM_STEP_SERVICE) {
          const solve = (data: unknown): StepAnswer =>
            JSON.parse(
              execFileSync('python3', ['study-step.py'], {
                cwd: path.join(root, 'scripts/fem-mesher'),
                input: JSON.stringify(data),
                encoding: 'utf8',
              }),
            );
          for (const side of ['before', 'after'] as const) {
            const stage = plan.stage(side);
            const { hash, actions, placement } = stage;
            const args = {
              ...stepStageSettings(0),
              size: 4,
              minSize: 2.4,
              hash,
              actions,
              placement,
              material: {
                model: 'linear-elastic-isotropic',
                youngsModulus: 68900,
                poissonsRatio: 0.33,
                density: 2.7e-9,
              },
              bytes: Buffer.from(steps[side === 'before' ? 0 : 1]!).toString('base64'),
            };
            const answer = solve(args);
            const row = stage.check(answer, args.tolerance)[0]!;
            expect(row.reaction[0]).toBeCloseTo(-500, 5);
            expect(row.peakRadiusMm).toBeGreaterThan(0);
            expect(row.trace[3]).toBeGreaterThan(0);
            const wrong = JSON.parse(JSON.stringify(args));
            wrong.actions[0].boundaries[0].circles[0][3] += 0.01;
            expect(() => solve(wrong)).toThrow(/STEP circle mismatch/);
          }
        }
        // Unchanged seven-edge side profiles, both bores and the two-hole base.
        expect(evidence.localPairs).toEqual(
          expect.arrayContaining([
            [6, 6],
            [7, 7],
            [12, 12],
            [13, 13],
            [14, 14],
          ]),
        );
        expect(evidence.localPairs?.some(([face]) => face === 5)).toBe(false);
      }
      if (t !== 4) {
        expect(evidence.sectionBound).toBeUndefined();
        expect(evidence.trimCover?.pairs).toHaveLength(15);
        expect(evidence.trimCover?.upperMm).toBeCloseTo(4.070714214271425, 10);
        for (const k of ['forward', 'reverse'] as const)
          expect(evidence.trimCover?.[k].lowerExactMm).toBe('2');
        expect(() =>
          readStepDeviation(
            { ...evidence, trimCover: { ...evidence.trimCover, upperExactMm: '1', upperMm: 1 } },
            request,
          ),
        ).toThrow();
      }
      const design = designDeviationEvidence(evidence);
      expect(design.sectionBound).toEqual(evidence.sectionBound);
      expect(design.status).toBe('held');
      expect(design.reason).toMatch(/face .*unsupported|face .*perimeter|face .*axial/);
      expect(deviationOverlay(evidence, 'forward')).toBeUndefined();
      expect(reanalysisDeviation(evidence, inputs.before, inputs.after)).toMatchObject({
        status: 'held',
        reason: design.reason,
      });
      expect(() => reanalysisDeviation(evidence, inputs.after, inputs.before)).toThrow();
    },
    240000,
  );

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
