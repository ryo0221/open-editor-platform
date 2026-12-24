import { replay } from './graded-check';
self.onmessage = async ({ data }: { data: { file: File; step: string } }) => {
  try {
    if (data.file.size > 100_000_000) throw Error('100 MBを超えています');
    self.postMessage({ result: replay(JSON.parse(await data.file.text()), data.step) });
  } catch (e) {
    self.postMessage({ error: e instanceof Error ? e.message : '読込失敗' });
  }
};
