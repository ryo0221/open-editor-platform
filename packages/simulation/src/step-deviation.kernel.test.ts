import { execFileSync } from 'node:child_process';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeAll } from 'vitest';
import {
  designDeviationEvidence,
  readStepDeviation,
  type StepDeviation,
} from '@editor-platform/simulation-core';
import { deviationOverlay, reanalysisDeviation } from './step-deviation';

describe.runIf(process.env.CAD_CONTROL_PYTHON)('STEP evidence across tracks B/C/D', () => {
  let reports: Record<string, StepDeviation>;
  beforeAll(() => {
    reports = JSON.parse(
      execFileSync(
        process.env.CAD_CONTROL_PYTHON!,
        [
          fileURLToPath(
            new URL('../../../scripts/fem-mesher/test_protected_faces.py', import.meta.url),
          ),
        ],
        { encoding: 'utf8' },
      ),
    );
  }, 60000);
  const read = (r: StepDeviation) =>
    readStepDeviation(r, {
      inputs: r.inputs,
      requestedProtection: r.requestedProtection,
      accuracyMm: '0.001',
      toleranceMm: '0.5',
      budgetPerDirection: r.budgetPerDirection,
    });
  it.each([
    'same',
    'split',
    'merge',
    'mixed',
    'missing',
    'ambiguous',
    'unknown',
    'allowed',
    'budget',
    'unsupported',
  ])('%s retains identities and holds', (name) => {
    const r = read(reports[name]);
    const b = designDeviationEvidence(r);
    const d = reanalysisDeviation(r, r.inputs.before, r.inputs.after);
    expect(d.status).toBe(
      ['same', 'split', 'merge'].includes(name)
        ? 'within'
        : name === 'allowed'
          ? 'exceeds'
          : 'held',
    );
    expect(b.reason).toBe(d.reason);
    for (const key of ['forward', 'reverse'] as const) {
      const c = deviationOverlay(r, key);
      if (name === 'unsupported') {
        expect(c).toBeUndefined();
        continue;
      }
      expect(c?.hash).toBe(r.inputs[d[key]!.source]);
      expect(c?.matches).toEqual(b.regions?.matches);
      expect(c?.reason).toBe(d.reason);
      expect(c?.face).toBe(b.changes.find((x) => x.direction === key)?.witness.face);
      expect(c?.unresolved.length).toBe(d[key]?.unresolved.length);
    }
  });
  it('rejects stale, contradictory or incomplete evidence', () => {
    const r = reports.split;
    expect(() => reanalysisDeviation(r, r.inputs.after, r.inputs.before)).toThrow();
    for (const change of [
      { status: 'within' as const },
      { reason: 'within tolerance' },
      { forward: undefined },
      { regions: r.regions },
    ]) {
      expect(() => read({ ...reports.mixed, ...change })).toThrow();
    }
    expect(() => read({ ...r, forward: r.reverse })).toThrow();
    expect(() => read({ ...r, forward: { ...r.forward!, resolved: [] } })).toThrow();
    expect(() => readStepDeviation(r, { ...r, inputs: reports.merge.inputs })).toThrow();
  });
});
