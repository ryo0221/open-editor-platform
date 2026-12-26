import { rotateVector } from '@editor-platform/cad-core';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import { it, expect } from 'vitest';
import { editorTransfer, stepTransfer } from './step-transfer';
import { stepStageSettings, stepSeriesGrid } from './step-series';
import { writeFileSync } from 'node:fs';
import type { LoadCase } from './load-cases';
import { pairStage } from './pair-stage';
import { resultStore } from './result-archive';
import { fakeCache } from './result-cache.fixture';
import { stepSeriesStoreOptions } from './step-series-store';
const loads: LoadCase[] = [
  { id: 'axial', label: '引張', force: [480, 0, 0], moment: [0, 0, 0] },
  { id: 'bend', label: '曲げ', force: [0, 0, 0], moment: [0, 2400, 0] },
  { id: 'shear', label: 'せん断', force: [0, 120, 0], moment: [0, 0, 0] },
];

const cwd = fileURLToPath(new URL('../../../scripts/fem-mesher/', import.meta.url));
for (const [name, tip, before, after] of [
  ['prism', 2, [3, 4, 5, 6], [2, 3, 5, 7, 8, 9]],
  ['shoulder', 10, [2, 3, 4, 5, 6, 7, 8, 9, 11], [2, 3, 4, 5, 6, 7, 8, 9, 11]],
] as const) {
  it.runIf(process.env.CAD_CONTROL_PYTHON && process.env.FEM_STEP_SERVICE)(
    'independent meshes ' + name,
    async () => {
      const environment = JSON.parse(
        execFileSync(
          process.execPath,
          [
            '--input-type=module',
            '-e',
            "import {solverVersions} from '../dev/round-host.mjs';console.log(JSON.stringify(await solverVersions(undefined,false)))",
          ],
          { cwd, encoding: 'utf8' },
        ),
      );
      const cache = fakeCache();
      const storage = () => resultStore(stepSeriesStoreOptions, cache.open);
      const { report, bytes, merge } = JSON.parse(
        execFileSync(
          process.env.CAD_CONTROL_PYTHON!,
          [
            '-c',
            `
from test_pair_study import fixtures,Path,tempfile,base64
from step_deviation import assess
import json
with tempfile.TemporaryDirectory() as folder:
 d=Path(folder)
 fixtures(d)
 p=[d/("${name}"+s+".step") for s in ("","After")]
 print(json.dumps(dict(merge=assess(*p[::-1],protected=[1,4,6,10],tolerance_mm="1",accuracy_mm="0.001",budget=100) if "${name}"=="prism" else None,report=assess(*p,protected=[1,${tip}],tolerance_mm="1",accuracy_mm="0.001",budget=100),bytes=[base64.b64encode(q.read_bytes()).decode() for q in p])))
`,
          ],
          { cwd, encoding: 'utf8' },
        ),
      );
      const policy = {
        inputs: report.inputs,
        requestedProtection: [1, tip],
        accuracyMm: '0.001',
        toleranceMm: '1',
        budgetPerDirection: 100,
        edits: [{ id: 'body', before: [...before], after: [...after] }],
      };
      const fixed = { kind: 'fixed', dofs: 'xyz', id: 'base', faces: [1] } as const;
      const pose = { rotation: [0.2, -0.4, 0.4, 0.8] as const, translation: [4, -6, 3] };
      const load = {
        id: 'tip',
        kind: 'cases' as const,
        faces: [tip],
        cases: loads.map((c) => ({
          ...c,
          force: rotateVector([...pose.rotation], [...c.force]),
          moment: rotateVector([...pose.rotation], [...c.moment]),
        })),
      };
      const plan = stepTransfer(report, policy, fixed, load, pose);
      if (merge) {
        const merged = {
          ...policy,
          inputs: merge.inputs,
          requestedProtection: [1, 4, 6, 10],
          edits: [{ id: 'reverse', before: [...after], after: [...before] }],
        };
        const parts = (second: number) =>
          editorTransfer(merge, merged, {
            placement: { rotation: [0, 0, 0, 1], translation: [0, 0, 0] },
            material: {
              id: 'm',
              name: 'm',
              model: 'linear-elastic-isotropic',
              youngsModulus: 210000,
              poissonsRatio: 0,
              density: 7.85e-9,
            },
            actions: [1, 4, 6, 10].map((i) => {
              const faces = [merge.boundaries.before[i].signature];
              const id = 'face-' + i;
              return i < 6
                ? { id, kind: 'fixed' as const, value: null, faces }
                : { id, kind: 'pressure' as const, value: i === 6 ? 2 : second, faces };
            }),
          });
        expect(parts(2).cases[0]!.force[0]).toBe(-96);
        expect(() => parts(3)).toThrow('異なる条件');
        const support = { ...fixed, faces: [1, 4] };
        const flip = { rotation: [1, 0, 0, 0], translation: [0, 8, 6] };
        const full = { id: 'pressure', kind: 'pressure' as const, pressure: 2, faces: [6, 10] };
        const rotated = stepTransfer(merge, merged, support, full, undefined, flip);
        expect(() =>
          stepTransfer(merge, merged, support, full, undefined, {
            ...flip,
            translation: [0, 8, 7],
          }),
        ).toThrow('placement');
        const patch = { ...full, faces: [6] };
        const partial = stepTransfer(merge, merged, support, patch);
        const turned = stepTransfer(merge, merged, support, patch, undefined, flip);
        const signal = new AbortController().signal;
        const steel = {
          model: 'linear-elastic-isotropic' as const,
          youngsModulus: 210000,
          poissonsRatio: 0,
          density: 7.85e-9,
        };
        // Same destination STEP and level. Changing only the placement or
        // pressure footprint must invalidate the previous solve.
        for (const [candidate, side, area] of [
          [partial, 'before', 24],
          [partial, 'after', 24],
          [turned, 'after', 24],
          [rotated, 'after', 48],
        ] as const) {
          const { rows, reused } = await pairStage(
            candidate,
            side,
            0,
            steel,
            environment,
            async (request) =>
              JSON.parse(
                execFileSync('python3', ['study-step.py'], {
                  cwd,
                  input: JSON.stringify({ ...request, bytes: bytes[side === 'before' ? 1 : 0] }),
                  encoding: 'utf8',
                }),
              ),
            signal,
            storage(),
          );
          expect(reused).toBe(false);
          const row = rows[0]!;
          expect(row.appliedMoment[1]).toBeCloseTo(-6 * area, 5);
          const y = area === 24 ? merge.boundaries.before[6].signature[1] : 4;
          expect(row.appliedMoment[2]).toBeCloseTo(2 * area * y, 5);
          expect(row.applied[0]).toBeCloseTo(-2 * area, 6);
          expect(row.reaction[0]).toBeCloseTo(2 * area, 6);
          expect(row.mapping[1]!.area).toBeCloseTo(area, 6);
        }
        expect(
          stepTransfer(merge, merged, support, { ...load, faces: [6, 10] }).stage('after')
            .actions[1]!.faces,
        ).toEqual([[32, 4, 3, 48]]);
        expect(() => stepTransfer(merge, merged, support, { ...load, faces: [6] })).toThrow(
          'partial',
        );
        expect(() =>
          stepTransfer(merge, merged, { ...fixed, faces: [1, 4, 6] }, { ...load, faces: [10] }),
        ).toThrow('partial');
      }
      expect(() => stepTransfer(report, policy, fixed, { ...load, faces: [1] })).toThrow();
      const pressure = stepTransfer(report, policy, fixed, {
        kind: 'pressure',
        pressure: 2,
        id: 'pressure',
        faces: [tip],
      });
      expect(pressure.cases[0]!.force[0]).toBe(name === 'prism' ? -96 : -120);
      const reversed = structuredClone(report);
      reversed.boundaries.after[
        report.regions.matches.find((m: { before: number[] }) => m.before.includes(tip)).after[0]
      ].normal = [-1, 0, 0];
      expect(() => stepTransfer(reversed, policy, fixed, load)).toThrow();
      for (const side of ['before', 'after'] as const) {
        const stage = plan.stage(side);
        for (const [i, mesh] of stepSeriesGrid.slice(0, 3).entries()) {
          const material = {
            model: 'linear-elastic-isotropic' as const,
            youngsModulus: 210000,
            poissonsRatio: 0,
            density: 7.85e-9,
          };
          const signal = new AbortController().signal;
          const { answer, rows, reused, context } = await pairStage(
            plan,
            side,
            i,
            material,
            environment,
            async (request) =>
              JSON.parse(
                execFileSync('python3', ['study-step.py'], {
                  cwd,
                  input: JSON.stringify({ ...request, bytes: bytes[side === 'before' ? 0 : 1] }),
                  encoding: 'utf8',
                }),
              ),
            signal,
            storage(),
          );
          expect(reused).toBe(false);
          const miss = async () => {
            throw Error('cache miss');
          };
          expect(
            (await pairStage(plan, side, i, material, environment, miss, signal, storage())).reused,
          ).toBe(true);
          if (i === 0) {
            await expect(
              pairStage(
                plan,
                side,
                i,
                { ...material, youngsModulus: 200000 },
                environment,
                miss,
                signal,
                storage(),
              ),
            ).rejects.toThrow('cache miss');
            await expect(
              pairStage(
                plan,
                side,
                i,
                material,
                { ...environment, programs: 'changed' },
                miss,
                signal,
                storage(),
              ),
            ).rejects.toThrow('cache miss');
            // Recheck the new policy even if the mechanical fields can be reused.
            const revised = stepTransfer(
              report,
              { ...policy, edits: [{ ...policy.edits[0]!, id: 'new-approval' }] },
              fixed,
              load,
              pose,
            );
            expect(
              (await pairStage(revised, side, i, material, environment, miss, signal, storage()))
                .reused,
            ).toBe(true);
            expect(() =>
              stepTransfer(report, { ...policy, edits: [] }, fixed, load, pose),
            ).toThrow();
            const changedLoad = stepTransfer(
              report,
              policy,
              fixed,
              {
                ...load,
                cases: load.cases.slice(1),
              },
              pose,
            );
            const changedRoles = stepTransfer(
              report,
              policy,
              { ...fixed, faces: [tip] },
              { ...load, faces: [1] },
              pose,
            );
            for (const changed of [
              changedLoad,
              changedRoles,
              stepTransfer(report, policy, fixed, load),
            ]) {
              await expect(
                pairStage(changed, side, i, material, environment, miss, signal, storage()),
              ).rejects.toThrow('cache miss');
            }
            const interrupt = new AbortController();
            const different = { ...material, youngsModulus: 190000 };
            await expect(
              pairStage(
                plan,
                side,
                i,
                different,
                environment,
                async () => {
                  interrupt.abort();
                  return answer;
                },
                interrupt.signal,
                storage(),
              ),
            ).rejects.toThrow();
            await expect(
              pairStage(plan, side, i, different, environment, miss, signal, storage()),
            ).rejects.toThrow('cache miss');
            expect(
              (await pairStage(plan, side, i, material, environment, miss, signal, storage()))
                .reused,
            ).toBe(true);
            const unavailable = resultStore(stepSeriesStoreOptions, async () => {
              throw Error('no Cache API');
            });
            const unsaved = await pairStage(
              plan,
              side,
              i,
              material,
              environment,
              async () => answer,
              signal,
              unavailable,
            );
            expect(unsaved.saveError).toBe('no Cache API');
            expect(unsaved.rows).toEqual(rows);
            const stopped = new AbortController();
            stopped.abort();
            await expect(
              pairStage(plan, side, i, material, environment, miss, stopped.signal, storage()),
            ).rejects.toThrow();
          }
          const request = {
            ...stepStageSettings(i),
            hash: stage.hash,
            actions: stage.actions,
            placement: stage.placement,
            material,
            bytes: bytes[side === 'before' ? 0 : 1],
          };
          expect(rows.map((row) => row.asked)).toEqual(loads.map(() => true));
          const r = rows[0]!;
          expect(new Set(answer.mapping.flatMap((m) => m.faces)).size).toBe(
            name === 'prism' && side === 'after' ? 4 : 2,
          );
          if (process.env.STEP_PAIR_EVIDENCE)
            writeFileSync(
              process.env.STEP_PAIR_EVIDENCE + '/' + name + '-' + side + '-' + i + '.json',
              JSON.stringify({ policy, report, request, answer, context }),
            );
          const bad = structuredClone(answer);
          bad.cases[0]!.reactionMoment![0] = 10000;
          expect(() => stage.check(bad, request.tolerance)).toThrow();
          console.log(
            name,
            side,
            mesh.size,
            answer.mesh,
            answer.nodes,
            answer.quality,
            r.vm,
            r.disp,
            r.residual,
          );
          if (name === 'prism') {
            expect(r.vm).toBeCloseTo(480 / 48, 5);
            expect(r.disp).toBeCloseTo((480 * 32) / (48 * 210000), 8);
          }
          expect(() => stage.check({ ...answer, mapping: [] }, request.tolerance)).toThrow();
        }
      }
    },
    300000,
  );
}
