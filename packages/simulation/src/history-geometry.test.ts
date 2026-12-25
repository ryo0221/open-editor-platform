import { expect, it } from 'vitest';
import { contactPhase, pointSource, stateAt, states } from './history-geometry';

it('keeps a missing projection distinct from zero pressure, sticking and sliding', () => {
  const row = {
    normalMPa: [0, 0, -1, -1],
    opening: [0, 0, 0, 0],
    slip: [false, false, false, true],
    damage: [0, 0, 0, 0],
    masterTriangles: [-1, 0, 1, 1],
    growthArea: 0,
  };
  expect(row.normalMPa.map((_, i) => stateAt(row, i))).toEqual([0, 1, 2, 3]);
  const source = pointSource(
    {
      points: [
        [0, 0, 0],
        [3, 0, 0],
      ],
      values: [NaN, 0],
    },
    0.2,
  );
  expect(source.nodes.length).toBe(18);
  expect(source.nodes[0]).toBeCloseTo(2.8);
  expect(Array.from(source.scalars[0].values)).toEqual(Array(6).fill(0));
});
it('does not join independent damage samples; only recorded fronts receive front markers', () => {
  const source = pointSource(
    {
      points: [
        [0, 0, 0],
        [4, 0, 0],
      ],
      values: [4, 5],
      classes: states,
      front: [
        [
          [0, 1, 0],
          [0, 1, 1],
        ],
      ],
    },
    0.25,
  );
  expect(source.scalars[0].values[12]).toBe(8);
  for (let i = 0; i < source.triangles.length; i += 3) {
    const ids = Array.from(source.triangles.slice(i, i + 3), (v) => Math.floor(v / 6));
    expect(new Set(ids).size).toBe(1);
  }
});

it('identifies recontact by pressure history even when the projected face does not change', () => {
  const step = (pressure: number, opening: number, id = 7) => ({
    normalMPa: [pressure],
    opening: [opening],
    slip: [false],
    damage: [0],
    masterTriangles: [id],
    growthArea: 0,
  });
  const press = step(-2, -0.001),
    gap = step(0, 0.01),
    lost = step(0, 0, -1);
  expect(contactPhase([press, gap], 1)).toBe('完全離間');
  expect(contactPhase([press, gap, gap, press], 3)).toBe('再接触');
  expect(contactPhase([press, lost], 1)).toContain('未評価');
  expect(contactPhase([press, lost, press], 2)).toBe('再接触（対応復帰）');
  for (const prior of [gap, lost, press])
    expect(contactPhase([prior, press], 1)).toBe('押付け・固着');
  expect(contactPhase([press, step(0, 0), press], 2)).toBe('押付け・固着');
});
