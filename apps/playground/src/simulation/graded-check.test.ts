import { expect, it } from 'vitest';
import { replay } from './graded-check';

const base = 'a'.repeat(64);
const step = 'sha256:' + base;
function fixture() {
  const sides = [base, 'b'.repeat(64)].map((stepHash) =>
    [3, 2, 1].map((maxh) => ({
      stepHash,
      maxh,
      volume: 10500,
      area: 350,
      meshVolume: 1 / 6,
      reaction: -500,
      residual: 0,
      elements: 1,
      cells: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
      nodes: [
        0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0.5, 0, 0, 0, 0.5, 0.5, 0,
        0.5, 0, 0.5, 0.5,
      ],
      u: Array<number>(30).fill(0),
      vm: 1,
      principal: 1,
      displacement: 1,
    })),
  );
  return { kind: 'free-wall-1', part: 'multi0', sides };
}
it('refuses a different pin, duplicated boundary or missing refinement', () => {
  const input = fixture();
  expect(() => replay(input, 'sha256:' + 'c'.repeat(64))).toThrow(/一致/);
  expect(() => replay({ ...input, sides: [input.sides[0], input.sides[0]] }, step)).toThrow(/一致/);
  expect(() => replay({ ...input, sides: input.sides.map((s) => s.slice(0, 2)) }, step)).toThrow(
    /一致/,
  );
});
it('does not accept reported stresses when displacements are zero', () => {
  expect(() => replay(fixture(), step)).toThrow(/一致/);
});
