import { replay } from './graded-check';

async function solve(step: string) {
  const sides = [[], []] as [Record<string, unknown>[], Record<string, unknown>[]];
  const boundary: number[] = [];
  let part: string | undefined;
  for (let index = 0; index < 6; index++) {
    self.postMessage({ progress: '独立メッシュでNGSolve再解析中 ' + (index + 1) + ' / 6' });
    const response = await fetch('/__graded-solve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ step, index }),
    });
    if (!response.headers.get('content-type')?.includes('application/json'))
      throw Error('解析サービスが未設定です');
    const data = await response.json();
    if (!response.ok) throw Error(data.error ?? '再解析に失敗しました');
    if (
      (part && part !== data.part) ||
      !Number.isFinite(data.boundary) ||
      data.boundary < 0 ||
      data.boundary >= 1e-6
    )
      throw Error('境界照合に失敗しました');
    part = data.part;
    boundary.push(data.boundary);
    sides[index < 3 ? 0 : 1].push(data.record);
  }
  self.postMessage({ progress: '全要素の品質と応力を検算中…' });
  const result = replay({ kind: 'free-wall-1', part, sides }, step);
  return { ...result, solver: 'NGSolve', boundary, meshing: 'independent' };
}

self.onmessage = async ({ data }: { data: { file?: File; step: string } }) => {
  try {
    if (!data.file) {
      self.postMessage({ result: await solve(data.step) });
      return;
    }
    if (data.file.size > 100_000_000) throw Error('100 MBを超えています');
    self.postMessage({ result: replay(JSON.parse(await data.file.text()), data.step) });
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : '読込失敗' });
  }
};
