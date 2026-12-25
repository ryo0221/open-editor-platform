import { expect, it } from 'vitest';
import { interfaceEvents, contactPhase, pointSource, stateAt, states } from './history-geometry';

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
  expect(contactPhase([press, lost, press], 2)).toBe('対応復帰・圧縮再確認');
  const missed = [press, lost, press];
  expect(
    interfaceEvents(missed)
      .filter((e) => e.index === 2)
      .map((e) => e.label),
  ).toEqual([contactPhase(missed, 2)]);
  const separated = [press, gap, lost, press];
  expect(contactPhase(separated, 3)).toBe('再接触');
  expect(
    interfaceEvents(separated)
      .filter((e) => e.index === 3)
      .map((e) => e.label),
  ).toEqual(['対応復帰', '再接触']);
  for (const prior of [gap, lost, press])
    expect(contactPhase([prior, press], 1)).toBe('押付け・固着');
  expect(contactPhase([press, step(0, 0), press], 2)).toBe('押付け・固着');
});

it.each([
  ['引張', 5, 0.0005, 0, false, '接合'],
  ['無負荷', 0, 0, 0, false, '接合'],
  ['圧縮', -5, -0.0005, 0, false, '固着'],
  ['圧縮滑り', -5, -0.0005, 0, true, '滑り'],
  ['離間', 0, 0.0005, 0, false, '離間・圧力ゼロ'],
  ['部分損傷', 5, 0.0005, 0.4, false, '損傷進行'],
  ['完全損傷', 0, 0.0005, 1, false, '完全損傷'],
] as const)('classifies cohesive samples under %s', (_, p, gap, damage, slip, expected) => {
  const row = { normalMPa: [p], opening: [gap], damage: [damage], slip: [slip], growthArea: 0 };
  expect(states[stateAt(row, 0)].label).toBe(expected);
  expect(states[stateAt(row, 0, [true])].label).toBe('初期き裂');
});

it('does not count tensile opening as a traction-free interval before compression', () => {
  const step = (p: number) => ({
    normalMPa: [p],
    opening: [p < 0 ? -0.001 : 0.001],
    damage: [0],
    slip: [false],
    growthArea: 0,
  });
  expect(contactPhase([step(-2), step(5), step(-2)], 2)).toBe('押付け・固着');
  expect(contactPhase([step(-2), step(0), step(-2)], 2)).toBe('再接触');
});
