import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import { it, expect } from 'vitest';
import { stepTransfer } from './step-transfer';
import { stepStageSettings, stepSeriesGrid, type StepAnswer } from './step-series';
import { writeFileSync } from 'node:fs';
import type { LoadCase } from './load-cases';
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
    () => {
      const { report, bytes } = JSON.parse(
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
 print(json.dumps(dict(report=assess(*p,protected=[1,${tip}],tolerance_mm="1",accuracy_mm="0.001",budget=100),bytes=[base64.b64encode(q.read_bytes()).decode() for q in p])))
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
      const load = { id: 'tip', kind: 'cases' as const, faces: [tip], cases: loads };
      const plan = stepTransfer(report, policy, fixed, load);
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
          const request = {
            ...stepStageSettings(i),
            hash: stage.hash,
            actions: stage.actions,
            bytes: bytes[side === 'before' ? 0 : 1],
            material: { youngsModulus: 210000, poissonsRatio: 0, density: 7.85e-9 },
          };
          const answer: StepAnswer = JSON.parse(
            execFileSync('python3', ['study-step.py'], {
              cwd,
              input: JSON.stringify(request),
              encoding: 'utf8',
            }),
          );
          const rows = stage.check(answer, request.tolerance);
          const r = rows[0]!;
          expect(new Set(answer.mapping.flatMap((m) => m.faces)).size).toBe(
            name === 'prism' && side === 'after' ? 4 : 2,
          );
          if (process.env.STEP_PAIR_EVIDENCE)
            writeFileSync(
              process.env.STEP_PAIR_EVIDENCE + '/' + name + '-' + side + '-' + i + '.json',
              JSON.stringify({ policy, report, request, answer }),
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
