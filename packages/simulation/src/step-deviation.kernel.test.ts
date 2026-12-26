import { execFileSync } from 'node:child_process';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { describe, it, expect, beforeAll } from 'vitest';
import {
  designDeviationEvidence,
  readStepDeviation,
  reviewStepChange,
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
  it.each(['mixedSpline', 'duplicateSource', 'duplicateTarget', 'duplicateBoth'])(
    'holds %s despite zero geometric deviation',
    (name) => {
      const r = read(reports[name]);
      expect(r.geometryStatus).toBe('within');
      expect(r.status).toBe('held');
      expect(r.regions?.matches[0].kind).toBe('ambiguous');
      expect(r.regions?.allowedAfter).toBeNull();
    },
  );
  it('reads nonuniform degree 10 spline boxes beyond binary64 integer range', () => {
    const d = reports.degree10.forward!;
    expect(d.resolved).toHaveLength(4);
    expect(
      d.resolved
        .flatMap((c) => c.boxExactMm.flat())
        .some((x) => x.split('/').every((k) => k.length >= 400)),
    ).toBe(true);
    expect(read(reports.degree10).status).toBe('within');
  });
  it('distinguishes an exact decimal endpoint from a straddling interval with identical display bounds', () => {
    const r = structuredClone(reports.tenth);
    const request = { ...r, toleranceMm: '0.1', accuracyMm: '0.001' };
    for (const v of [r.forward!, r.reverse!]) {
      v.lowerMm = 0.09999999999999999;
      v.intervalExactMm = ['1/10', '1/10'];
    }
    r.status = r.geometryStatus = 'within';
    r.reason = 'within tolerance';
    expect(readStepDeviation(r, request).status).toBe('within');
    r.reverse!.intervalExactMm[1] = reports.tenth.reverse!.intervalExactMm[1];
    expect(() => readStepDeviation(r, request)).toThrow();
    r.status = r.geometryStatus = 'held';
    r.reason = 'tolerance inside interval';
    expect(readStepDeviation(r, request).status).toBe('held');
  });
  it.each([
    ['below', '0.12500000000000001', 'within'],
    ['equal', '0.125', 'within'],
    ['above', '0.124999999999999999', 'exceeds'],
    ['tenth', '0.1', 'exceeds'],
  ])(
    '%s compares rational bounds even when display numbers coincide',
    (key, toleranceMm, status) => {
      const r = reports[key];
      expect(r.forward!.lowerMm).toBe(Number(toleranceMm));
      const request = { ...r, accuracyMm: '0.001', toleranceMm };
      expect(readStepDeviation(r, request).status).toBe(status);
      expect(() => readStepDeviation(r, { ...request, toleranceMm: toleranceMm + '1' })).toThrow();
      expect(() =>
        readStepDeviation(r, { ...request, accuracyMm: '0.00100000000000000001' }),
      ).toThrow();
      const corrupt = structuredClone(r);
      corrupt.forward!.intervalExactMm = ['0', '0'];
      expect(() => readStepDeviation(corrupt, request)).toThrow();
      if (status === 'exceeds')
        expect(() =>
          readStepDeviation(
            { ...r, status: 'within', geometryStatus: 'within', reason: 'within tolerance' },
            request,
          ),
        ).toThrow();
    },
  );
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
  function check(name: string, before: number[], after: number[], toleranceMm = '0.5') {
    const r = reports[name];
    return reviewStepChange(r, {
      inputs: r.inputs,
      requestedProtection: r.requestedProtection,
      accuracyMm: '0.001',
      toleranceMm,
      budgetPerDirection: r.budgetPerDirection,
      edits: before.length || after.length ? [{ id: 'edit', before, after }] : [],
    });
  }
  it('requires explicit permission for every changed face, even within tolerance', () => {
    expect(check('shoulder', [], [], '1').reason).toBe('unspecified-before');
    expect(check('same', [1, 2], [2]).reason).toBe('overlap-or-unknown-before');
    expect(check('same', [2], [1, 2]).reason).toBe('overlap-or-unknown-after');
    const boss = reports.bossWithin.regions!.allowedAfter!;
    const partial = check(
      'bossWithin',
      [1],
      boss.filter((face) => face !== 5),
      '1',
    );
    expect(partial.evidence.geometryStatus).toBe('within');
    expect(partial.reason).toBe('unspecified-after');
    expect(check('allowed', [1], boss).status).toBe('exceeds');
  });
  it.each(['ambiguous', 'mixed', 'missing', 'duplicateTarget', 'duplicateSource'])(
    'blocks unverified protection for %s',
    (name) => {
      expect(check(name, [], [])).toMatchObject({
        status: 'held',
        reason: 'unverified-protection',
      });
    },
  );
  it('accepts proven splits, merges and explicit whole-face grants', () => {
    for (const name of ['split', 'merge']) expect(check(name, [], []).status).toBe('within');
    const sides = [2, 3, 4, 5, 6, 7, 8, 9, 11];
    for (const r of [
      check('prism', [2, 3, 4, 5], [2, 5, 6, 8, 9, 10]),
      check('shoulder', sides, sides, '1'),
    ]) {
      expect(r.status).toBe('within');
      const e = r.evidence;
      const d = reanalysisDeviation(e, e.inputs.before, e.inputs.after);
      for (const key of ['forward', 'reverse'] as const)
        expect(deviationOverlay(e, key)?.face).toBe(d[key]?.lowerWitness.face);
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
