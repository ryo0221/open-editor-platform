import { expect, type Locator, type TestInfo } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';

export async function offsetStep(dir: string, info: TestInfo) {
  const raw = await readFile(dir + '/saddle0.step', 'utf8');
  const changed = raw.replace('#207 = ', "#207 = OFFSET_SURFACE('',#9000,0.,.F.);\n#9000 = ");
  expect(changed).not.toEqual(raw);
  await writeFile(info.outputPath('offset.step'), changed);
  return info.outputDir;
}

async function check(view: Locator, info: TestInfo, name: string) {
  await expect(view.getByText('肉厚検査JSON')).toHaveCount(0);
  await view.getByText('STEPを送信して肉厚を検査').click();
  await expect(view.getByText('肉厚検査完了')).toBeVisible();
  const url = await view.getByText('肉厚検査JSON').getAttribute('href');
  const data = JSON.parse(decodeURIComponent(url!.split(',')[1]!));
  await writeFile(info.outputPath(name + '.json'), JSON.stringify(data));
  return data;
}

export async function checkOffset(view: Locator, info: TestInfo) {
  const data = await check(view, info, 'unsupported');
  expect(data).toMatchObject({
    status: 'unresolved',
    conditionalLowerMm: null,
    unsupportedFace: { surface: 'Geom_OffsetSurface' },
  });
  const { face, surface, uv } = data.unsupportedFace;
  await expect(view).toContainText(data.unresolved[0]);
  const label = view.getByText(/面対の作成前に停止/);
  await expect(label).toContainText(
    '未対応面 ' + face + ' · ' + surface + ' · UV ' + uv.join(' / '),
  );
  await label.scrollIntoViewIfNeeded();
  await view.page().screenshot({ path: info.outputPath('unsupported.png') });
}

export async function checkRotation(view: Locator, dir: string, info: TestInfo) {
  const raw = await readFile(dir + '/saddle0.step', 'utf8');
  const changed = raw.replace(
    /(CLOSED_SHELL|EDGE_LOOP)\('',\(([^)]+)\)\)/g,
    (full: string, kind: string, seq: string) => {
      const ids = seq.split(',');
      return full.replace(
        seq,
        (kind === 'EDGE_LOOP' ? ids.slice(1).concat(ids[0]) : ids.reverse()).join(','),
      );
    },
  );
  const input = view.locator('input[type=file]');
  await input.setInputFiles({
    name: 'reordered.step',
    mimeType: 'application/step',
    buffer: Buffer.from(changed),
  });
  await view.getByLabel('必要肉厚 (mm)').fill('1.5999');
  const data = await check(view, info, 'reordered');
  expect(data.conditionalLowerMm).toBe(1.5999);
  expect(data.unresolved).toEqual([]);
  const faces = data.conversionCheck.faces;
  expect(
    faces.some((x: { sourceFace: number; stepFace: number }) => x.sourceFace !== x.stepFace),
  ).toBe(true);
  let shifted = 0;
  for (const face of faces)
    for (const wire of face.wires) {
      expect(wire.orderStatus).toBe('matched');
      if (wire.useShift) shifted++;
    }
  expect(shifted).toBeGreaterThan(0);
  await expect(view).toContainText('参照STEPとトリム付き面・有向辺・頂点の対応が一致');
  await view.getByText('肉厚検査JSON').scrollIntoViewIfNeeded();
  await view.page().screenshot({ path: info.outputPath('reordered.png') });
  await input.setInputFiles(dir + '/saddle0.step');
}
export async function checkSharedChord(view: Locator, info: TestInfo) {
  await view.getByLabel('端点Aの範囲 (mm)').fill('9 1 0 9 2 0');
  await view.getByLabel('端点Bの範囲 (mm)').fill('9 5 0 9 6 0');
  const data = await check(view, info, 'shared');
  const hit = data.chordCheck.attempts.find((w: { proven?: boolean }) => w.proven);
  expect(hit.method).toBe('shared-open-chord');
  expect(hit.uvRegions[0]).toHaveLength(4);
  const label = view.getByText(/全線分に共通する開区間で接触を確認/).first();
  await expect(label).toBeVisible();
  await label.scrollIntoViewIfNeeded();
  await view.page().screenshot({ path: info.outputPath('shared.png') });
}
