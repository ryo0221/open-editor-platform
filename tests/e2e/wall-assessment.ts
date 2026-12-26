import { parseRatio } from '@editor-platform/simulation-core';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';
import { viewportPixels } from './viewport-pixels';
import { checkOffset, checkRotation, checkSharedChord } from './wall-phase';
import { writeFile } from 'node:fs/promises';

export async function verifyWallAssessment(
  page: Page,
  surface: Locator,
  dir: string,
  name: string,
  lower: number,
  upper: number,
) {
  const affine = name === 'affine293' || name === 'curved293';
  await surface.getByText('現在の条件で独立再メッシュ・安全率', { exact: true }).click();
  const summary = surface.getByText('STEPの最小肉厚', { exact: true });
  await summary.click();
  const view = summary.locator('..');
  if (name === 'offset') return checkOffset(view, test.info());
  if (name.endsWith('293')) {
    await view.getByLabel('数値誤差 (mm)').fill('0');
  }
  await view.locator('input[type=file]').setInputFiles(dir + '/' + name + '.step');
  if (name === 'saddle0') {
    await view.getByText('検査の分割上限').click();
    const cap = view.getByLabel('比較するパッチ対の上限');
    await cap.fill('1');
    await view.getByText('STEPを送信して肉厚を検査').click();
    await expect(view.getByText('肉厚検査完了')).toBeVisible();
    const link = await view.getByText('肉厚検査JSON').getAttribute('href');
    const held = JSON.parse(decodeURIComponent(link!.split(',')[1]!));
    expect(held).toMatchObject({
      maxPairs: 1,
      conditionalLowerMm: null,
      status: 'unresolved',
      proof: { complete: false, reason: 'pair budget', pairs: 1 },
    });
    await expect(view).toContainText('パッチ対の比較上限で停止');
    expect(held.proof.stoppedAt).toHaveLength(2);
    for (const region of held.proof.stoppedAt) {
      await expect(view).toContainText(
        '検査停止位置 面 ' + region.face + '、分割深さ ' + region.depth,
      );
      await expect(view).toContainText('UV ' + region.uv.join(' / '));
    }
    await writeFile(test.info().outputPath('saddle0-budget.json'), JSON.stringify(held));
    await view.screenshot({ path: test.info().outputPath('saddle0-budget.png') });
    await cap.fill('50000');
    await checkRotation(view, dir, test.info());
    await view.getByText('検査の分割上限').click();
    await view.getByText('線分群と曲面の接触を調べる（任意）').click();
    await view.getByLabel('端点Aの範囲 (mm)').fill('-3 3 2 -1 3 2');
    await view.getByLabel('端点Bの範囲 (mm)').fill('1 3 2 3 3 2');
  } else if (name === 'high293' || name === 'warp293') {
    await view.getByText('線分群と曲面の接触を調べる（任意）').click();
    if (name === 'high293') await checkSharedChord(view, test.info());
    await view.getByLabel('端点Aの範囲 (mm)').fill('1 2 0 5 3 0');
    await view.getByLabel('端点Bの範囲 (mm)').fill('13 5 0 17 6 0');
  } else if (name === 'splitB293') {
    await view.getByText('線分群と曲面の接触を調べる（任意）').click();
    await view.getByLabel('端点Aの範囲 (mm)').fill('-0.05 0 0.1 0.05 0 0.1');
    await view.getByLabel('端点Bの範囲 (mm)').fill('-0.05 0 0.12 0.05 0 0.12');
  } else if (name === 'maxDegree293') {
    await view.getByText('線分群と曲面の接触を調べる（任意）').click();
    await view.getByLabel('端点Aの範囲 (mm)').fill('1 11 0 2 13 0');
    await view.getByLabel('端点Bの範囲 (mm)').fill('23 11 0 24 13 0');
  } else if (name === 'diagonal293' || name === 'parabola293') {
    await view.getByText('線分群と曲面の接触を調べる（任意）').click();
    await view.getByLabel('端点Aの範囲 (mm)').fill('0.25 4.5 0 0.75 5.5 0');
    await view.getByLabel('端点Bの範囲 (mm)').fill('9 4.5 0 9.75 5.5 0');
  } else if (name === 'shift293') {
    await view.getByText('線分群と曲面の接触を調べる（任意）').click();
    await view.getByLabel('端点Aの範囲 (mm)').fill('1 2 0 2 3 0');
    await view.getByLabel('端点Bの範囲 (mm)').fill('7 5 0 9 6 0');
  } else if (name === 'curved293') {
    await view.getByText('線分群と曲面の接触を調べる（任意）').click();
  }
  const levels =
    name === 'saddle0'
      ? [lower, upper, 1.59]
      : name === 'curved293'
        ? [0.24997, 0.24998, 0.24999, lower, upper]
        : affine
          ? [0.24999, lower, upper]
          : name === 'split293'
            ? [lower, 0.625, upper]
            : name === 'placement293'
              ? [0.19999, lower, upper]
              : name === 'maxDegree293'
                ? [lower, upper, 1.98, 1.97, 1.96, 1.95, 1.94]
                : name === 'diagonal293'
                  ? [lower, upper, 1.98, 1.97]
                  : name === 'parabola293'
                    ? [lower, upper, 1.97]
                    : [lower, upper];
  for (const value of levels) {
    const strip = (name === 'diagonal293' || name === 'parabola293') && value === 1.97;
    const directSaddle = name === 'saddle0' && value === 1.59;
    if (directSaddle) await view.locator('input[type=file]').setInputFiles([]);
    const shiftedGraph = name === 'maxDegree293' && value === 1.94;
    const obliqueGraph =
      name === 'maxDegree293' && (value === 1.96 || value === 1.95 || shiftedGraph);
    const projected = name === 'maxDegree293' && value === 1.97;
    const spatial =
      projected ||
      ((name === 'diagonal293' || name === 'maxDegree293' || name === 'parabola293') &&
        value === 1.98);
    if (strip) {
      await view.getByLabel('端点Aの範囲 (mm)').fill('0.25 9 0 0.75 9.75 1e-12');
      await view.getByLabel('端点Bの範囲 (mm)').fill('9 0.25 0 9.75 0.75 1e-12');
    } else if (obliqueGraph) {
      const height = value === 1.96 ? '0' : '1e-12';
      await view
        .getByLabel('端点Aの範囲 (mm)')
        .fill((shiftedGraph ? '1 7 0 2 7.5 ' : '1 23 0 2 24 ') + height);
      await view.getByLabel('端点Bの範囲 (mm)').fill('23 1 0 24 2 ' + height);
    } else if (spatial) {
      await view.locator('input[type=file]').setInputFiles([]);
      await view
        .getByLabel('端点Aの範囲 (mm)')
        .fill(
          projected
            ? '1 4.5 0 2 5.5 1e-12'
            : name !== 'maxDegree293'
              ? '0.25 4.5 0 0.75 5.5 1e-10'
              : '1 11 0 2 13 1e-12',
        );
      await view
        .getByLabel('端点Bの範囲 (mm)')
        .fill(
          projected
            ? '23 4.5 0 24 5.5 1e-12'
            : name !== 'maxDegree293'
              ? '9 4.5 0 9.75 5.5 1e-10'
              : '23 11 0 24 13 1e-12',
        );
    }
    const conflictingCap = name === 'splitB293' && value > lower;
    const binaryShortfall =
      (name === 'split293' && value === 0.625) || (name === 'placement293' && value === upper);
    const gap = name === 'curved293' && value < 0.24999;
    if (gap) {
      const [y, z] = value === 0.24997 ? [1, 1] : [-2, -3.5];
      const end = (x: number) => [x, y, z, x, y, z].join(' ');
      await view.getByLabel('端点Aの範囲 (mm)').fill(end(-8));
      await view.getByLabel('端点Bの範囲 (mm)').fill(end(8));
    } else if (name === 'curved293') {
      const [a, b] = value < lower ? [-3.96, -3.8] : value === lower ? [-3.75, -3.25] : [-4, -3.75];
      const span = (z: number) => [-2.55, -4.5, z, -2.45, -4.5, z].join(' ');
      await view.getByLabel('端点Aの範囲 (mm)').fill(span(a));
      await view.getByLabel('端点Bの範囲 (mm)').fill(span(b));
    }
    await view.getByLabel('必要肉厚 (mm)').fill(String(value));
    await expect(view.getByText('肉厚検査JSON')).toHaveCount(0);
    await view.getByText('STEPを送信して肉厚を検査').click();
    await expect(view.getByText('肉厚検査完了')).toBeVisible();
    const url = await view.getByText('肉厚検査JSON').getAttribute('href');
    const data = JSON.parse(decodeURIComponent(url!.split(',')[1]!));
    if (gap) {
      const parameter = value === 0.24997 ? '27/128' : '11/32';
      expect(data.chordCheck.side).toMatchObject({ status: 'exterior', parameter });
      await expect(view).toContainText('指定線分群は全て材料外を通過 · t = ' + parameter);
    } else if (name === 'curved293') {
      const expected = value === lower ? 'exterior' : 'material';
      if (value > lower) expect(data.chordCheck.side.scope).toBe('open-segments');
      expect(data.chordCheck.side.status).toBe(expected);
      await expect(view).toContainText(
        {
          material:
            value > lower ? '指定線分群は端点を除く全区間が材料内' : '指定線分群の全区間が材料内',
          exterior: '指定線分群は全て材料外を通過 · t = 1/2',
        }[expected],
      );
    }
    if (name === 'saddle0' && value === upper) {
      expect(data.proof.familyChecks.length).toBeGreaterThan(0);
      for (const check of data.proof.familyChecks)
        expect(check.attempts).toContainEqual(
          expect.objectContaining({ method: 'graph-separation', face: 7 }),
        );
      await expect(view).toContainText('端点を除いて曲面と交わらない線分あり');
    }
    await writeFile(test.info().outputPath(name + '-' + value + '.json'), JSON.stringify(data));
    await view.screenshot({ path: test.info().outputPath(name + '-' + value + '.png') });
    await view.getByText('肉厚保証域を3Dで確認').click();
    const wall = page.getByRole('dialog', { name: '肉厚検査' });
    await expect(wall).toContainText(
      conflictingCap
        ? '× 読込トリムで必要厚さ未達'
        : binaryShortfall
          ? '× 読込後の形状で肉厚不足'
          : value <= lower
            ? '○ 条件付き保証域'
            : '× 肉厚不足の標本',
    );
    if (conflictingCap) {
      const thickness = data.trimThickness;
      expect(thickness).toMatchObject({
        closedSolidVerified: false,
        scope: 'imported-pcurves',
        adjacentFloats: true,
        proof: { complete: true, rootPairs: 210, conditionalOnOcctSide: false },
      });
      expect(thickness.boundsMm).toEqual([
        thickness.proof.lowerMm,
        data.trimWitness.lengthBoundsMm[1],
      ]);
      expect(thickness.boundsMm[1]).toBeLessThan(value);
      expect(
        thickness.proof.pairs + data.rimCheck.recheckPairs + data.proof.pairs,
      ).toBeLessThanOrEqual(data.maxPairs);
      await expect(wall).toContainText('読込トリムの最小肉厚');
      await expect(wall).toContainText('下限は全210組を再検査');
      await expect(wall).toContainText('元の閉じた立体には適用できません');
      const { capFace, sideFace, displayArcMm } = data.boundaryConflict;
      expect(displayArcMm).toHaveLength(9);
      await expect(wall).toContainText('円弧を共有する面 ' + capFace + ' / ' + sideFace);
      await expect(wall).toContainText('不整合のある円弧');
      await expect(wall).not.toContainText('最短標本の両端');
      await expect(wall).toContainText('トリム間の線分の両端');
      await expect(wall).toContainText('側面 ' + data.trimWitness.sideFace + ' の材料側');
      await expect(wall).toContainText('[' + data.trimWitness.lengthBoundsMm.join(', ') + '] mm');
    }
    await expect(wall.locator('canvas')).toBeVisible();
    await expect
      .poll(async () => (await viewportPixels(wall.locator('canvas'))).count)
      .toBeGreaterThan(50);
    await page.screenshot({
      path: test
        .info()
        .outputPath(
          conflictingCap
            ? 'conflicting-cap.png'
            : binaryShortfall
              ? 'binaryShortfall.png'
              : value <= lower
                ? 'certified.png'
                : 'thin.png',
        ),
    });
    await page.keyboard.press('Escape');
    await expect(wall).toHaveCount(0);
    if (conflictingCap) {
      expect(data.rimCheck.planeSpanMm[1]).toBeLessThan(value);
      expect(data.proof.familyChecks.length).toBeGreaterThan(0);
      for (const family of data.proof.familyChecks) {
        expect(family.proven).toBe(false);
        for (const face of data.rimCheck.faces)
          expect(family.attempts).toContainEqual(
            expect.objectContaining({ face, method: 'plane-separation' }),
          );
      }
      await expect(view).toContainText('端点を除いて平面と交わらない線分あり');
      expect(data.rimCheck.oppositeArcs).toHaveLength(6);
      for (const arc of data.rimCheck.oppositeArcs) expect(arc.spanMm[0]).toBeGreaterThan(value);
      expect(data.rimCheck.verifiedStepLowerMm).toBeGreaterThan(0.19999999999);
      expect(data.rimCheck.verifiedStepLowerMm).toBeLessThan(value);
      expect(data.rimCheck.rootPairs).toBe(data.proof.rootPairs);
      expect(data.rimCheck.recheckPairs + data.proof.pairs).toBeLessThanOrEqual(data.maxPairs);
      await expect(view).toContainText(
        '別途確認したSTEP上の下限 ' + data.rimCheck.verifiedStepLowerMm + ' mm',
      );
      await view.getByText('平面と3D境界の間隔').click();
      await expect(view).toContainText('平面 [' + data.rimCheck.planeSpanMm.join(', ') + '] mm');
      for (const arc of data.rimCheck.oppositeArcs)
        await expect(view).toContainText(
          '側面 ' + arc.sideFace + ' の円弧 [' + arc.spanMm.join(', ') + '] mm',
        );
      await view.screenshot({ path: test.info().outputPath('rim-intervals.png') });
      expect(data.status).toBe('trim-shortfall');
      const evidence = data.boundaryConflict;
      expect(evidence.thicknessStatus).toBe('trim-shortfall');
      const src = evidence.inputSupports;
      expect(src).toMatchObject({
        scope: 'step-decimal-supports',
        fileUncertaintyMm: 1e-7,
        coincidentAtZeroError: false,
      });
      expect(src.planesMm[1]).toBeLessThan(value);
      expect(src.circlesMm[0]).toBeGreaterThan(value);
      await expect(view).toContainText('端面と円弧のずれは ' + src.offsetMm[0] + ' mm');
      await expect(view).toContainText('STEP記載の不確かさ ' + src.fileUncertaintyMm + ' mm');
      expect(evidence.inputDecision).toBe('infeasible-at-declared-error');
      expect(data.exactWitness).toBeUndefined();
      const trace = data.trimWitness;
      expect(trace).toMatchObject({
        method: 'planar-trim-traces',
        scope: 'imported-pcurves',
        closedSolidVerified: false,
        faces: [8, 11],
        sideFace: 7,
      });
      expect(trace.occt.samples.map((s: { state: string }) => s.state)).toEqual([
        'TopAbs_ON',
        'TopAbs_ON',
        'TopAbs_ON',
      ]);
      await expect(view).toContainText('OCCT（許容差 ' + trace.occt.toleranceMm + ' mm）');
      await expect(view).toContainText('1/4 境界上、1/2 境界上、3/4 境界上');
      expect(trace.lengthBoundsMm[1]).toBeLessThan(value);
      expect(trace.lengthBoundsMm[0]).toBeGreaterThan(data.rimCheck.verifiedStepLowerMm);
      await expect(view).toContainText('保証要求を棄却');
      await expect(view).toContainText('元STEPの面 8 / 11 のトリム間で必要厚さ未達');
      await expect(view).toContainText(
        '材料側を通る線分は [' + trace.lengthBoundsMm.join(', ') + '] mm',
      );
      expect(evidence.offsetMm[0]).toBeGreaterThan(1e-12);
      expect(evidence.allowedPerSideMm).toBe('0');
      await expect(view).toContainText('少なくとも ' + evidence.necessaryPerSideMm[0] + ' mm');
      await expect(view).toContainText('肉厚不足は未確定');
      expect(data.conditionalLowerMm).toBeNull();
      expect(data.proof.complete).toBe(false);
      expect(data.proof.stoppedAt).toHaveLength(2);
      await expect(view).toContainText(data.proof.reason);
      for (const r of data.proof.stoppedAt) {
        expect(r.uvScope).toBe('patch');
        await expect(view).toContainText('UV ' + r.uv.join(' / '));
      }
    } else if (binaryShortfall) {
      expect(data.status).toBe('thin-sample');
      expect(data.exactWitness.scope).toBe('imported-binary');
      if (name === 'placement293') {
        expect(data.exactWitness.method).toBe('reentrant-rim');
        const bounds = data.exactWitness.lengthBoundsMm;
        expect(bounds[0]).toBeGreaterThan(lower);
        expect(bounds[1]).toBeLessThan(upper);
        await expect(view).toContainText('材料内の線分 [' + bounds.join(', ') + '] mm');
      } else {
        const { n, d } = parseRatio(data.exactWitness.lengthMm);
        expect(n * 8n).toBeLessThan(d * 5n);
      }
      expect(data.exactWitness.displayShortfallMm).toBeGreaterThan(0);
      await expect(view).toContainText('読込後の二進座標での不足量');
      expect(data.conditionalLowerMm).toBeNull();
      expect(data.proof.complete).toBe(false);
      expect(data.proof.stoppedAt).toHaveLength(2);
      for (const region of data.proof.stoppedAt) {
        await expect(view).toContainText(
          '検査停止位置 面 ' + region.face + '、分割深さ ' + region.depth,
        );
      }
    } else if (value <= lower) {
      expect(data.status).toBe('conditional');
      expect(data.proof.complete).toBe(true);
      expect(data.proof.rootPairs).toBe((data.proof.patches * (data.proof.patches + 1)) / 2);
      if (directSaddle) {
        expect(data.conversionCheck.mode).toBe('assumed');
        expect(data.proof.trimWires).toContainEqual(
          expect.objectContaining({
            face: 7,
            wire: 2,
            method: 'input-loop',
            adjacency: { edgeCount: 2, splineCount: 2, recoveredVertices: 0, recoveredEdges: 0 },
          }),
        );
        const toggle = view.getByText(/トリムの接続根拠/);
        if (!(await toggle.locator('..').evaluate((el) => (el as HTMLDetailsElement).open)))
          await toggle.click();
        const info = view.getByText(/Bスプライン 2 本の制御点と節点が一致/).last();
        await info.scrollIntoViewIfNeeded();
        await expect(info).toBeVisible();
        await page.screenshot({ path: test.info().outputPath('edge-incidence.png') });
      } else if (name === 'saddle0') {
        const confirmed = data.proof.trimWires.filter(
          (w: { method: string }) => w.method === 'source-loop',
        );
        expect(confirmed.length).toBeGreaterThan(0);
        await view.getByText(/トリムの接続根拠/).click();
        for (const w of confirmed) {
          const face = data.conversionCheck.faces.find(
            (f: { stepFace: number }) => f.stepFace === w.face,
          );
          const wire = face.wires.find((r: { stepWire: number }) => r.stepWire === w.wire);
          expect(wire).toMatchObject({
            sourceOrder: w.sourceOrder,
            stepOrder: w.sourceOrder,
            orderStatus: 'matched',
          });
          await expect(view).toContainText(
            '参照STEPと検査STEPの有向閉路が一致 · 辺の順序 ' + w.sourceOrder.join(' → '),
          );
        }
        await view.screenshot({ path: test.info().outputPath('source-loops.png') });
      }
      if (directSaddle) {
        await expect(view).toContainText('検査STEP内の接続情報のみ');
      } else if (strip) {
        const hit = data.chordCheck.attempts.find(
          (x: { searchRegion?: string }) => x.searchRegion === 'oblique-strip',
        );
        const multiplicity = name === 'diagonal293' ? 4 : 2;
        expect(hit).toMatchObject({
          proven: true,
          method: 'spatial-chords',
          factorMultiplicity: multiplicity,
          rectangleIndex: 1,
          supportSide: 'lower',
        });
        expect(hit.factorIntervals).toHaveLength(2);
        await expect(view).toContainText('斜めのUV領域で両側の符号を確認');
        for (const i of [0, 1]) {
          const { n, d } = parseRatio(hit.contactRange[i]);
          const diff = BigInt(hit.displayRange[i].replace('.', '')) * d - n * 1000000n;
          const offset = i === 0 ? -diff : diff;
          expect(offset).toBeGreaterThanOrEqual(0n);
          expect(offset).toBeLessThan(d);
        }
        await expect(view).toContainText('交点の包含区間 [' + hit.displayRange.join(', ') + ']');
        await expect(view).toContainText('曲面と平面の共通因子の重複度 ' + multiplicity);
        const line = view.getByText(/斜めのUV領域で両側の符号を確認/);
        await line.scrollIntoViewIfNeeded();
        await page.screenshot({ path: test.info().outputPath('oblique-strip.png') });
      } else if (obliqueGraph) {
        const contactRange = shiftedGraph ? ['1/8', '7/8'] : ['1/4', '3/4'];
        expect(data.chordCheck.proven).toBe(true);
        expect(data.chordCheck.attempts).toContainEqual(
          expect.objectContaining({
            method: 'graph-crossing',
            contactRange,
            rectangleIndex: shiftedGraph ? 2 : 1,
            factorMultiplicity: 10,
            uvRegions: [
              shiftedGraph
                ? ['3/20', '17/20', '7/100', '109/400']
                : ['13/50', '37/50', '13/50', '37/50'],
            ],
            levelMm: '0',
          }),
        );
        expect(data.proof.trimWires).toContainEqual(
          expect.objectContaining({ boundOrder: true, method: 'spatial-interior' }),
        );
        const contact = view.getByText(/投影線分上の2断面で接触を確認/);
        await expect(contact).toContainText('交点の包含区間 [' + contactRange.join(', ') + ']');
        await expect(view).toContainText('STEP面の境界と照合');
        await contact.scrollIntoViewIfNeeded();
        await page.screenshot({ path: test.info().outputPath('oblique-' + value + '.png') });
      } else if (spatial) {
        expect(data.conversionCheck.mode).toBe('assumed');
        const hit = data.chordCheck.attempts.find(
          (a: { method: string }) => a.method === 'spatial-chords',
        );
        expect(hit.proven).toBe(true);
        expect(hit.uvCorners).toHaveLength(4);
        if (name === 'parabola293') {
          expect(hit.edgeGraph).toEqual({
            dependent: 'u',
            interval: ['3/8', '5/8'],
            homogeneous: [
              ['25/64', '1'],
              ['31/64', '1'],
              ['41/64', '1'],
            ],
          });
          await expect(view).toContainText('曲線境界（正規化したv ∈ [3/8, 5/8]）');
        }
        expect(data.proof.trimWires).toContainEqual(
          expect.objectContaining({
            orderEvidence: 'inspected-step',
            method: name === 'maxDegree293' ? 'spatial-interior' : 'input-loop',
          }),
        );
        await expect(view).toContainText('非共面の線分群で接触');
        await expect(view).toContainText('交点の包含区間 [' + hit.contactRange.join(', ') + ']');
        const info = view.getByText(/トリムの接続根拠/).locator('..');
        if (!(await info.evaluate((el) => (el as HTMLDetailsElement).open)))
          await view.getByText(/トリムの接続根拠/).click();
        await expect(view).toContainText('検査STEP内の接続情報のみ');
        if (projected) {
          expect(data.proof.trimWires).toContainEqual(
            expect.objectContaining({
              method: 'spatial-interior',
              adjacency: { edgeCount: 4, recoveredVertices: 0, recoveredEdges: 0 },
            }),
          );
          await expect(view).toContainText('隣接面の共有辺 4 本を照合');
          expect(hit.searchRegion).toBe('endpoint-projection');
          expect(hit.rectangleIndex).toBe(1);
          expect(hit.contactRange).toEqual(['21/704', '683/704']);
          await expect(view).toContainText('端点の投影から探索');
          await expect(view).toContainText('3D頂点から確定した順序');
        }
        await view.screenshot({
          path: test.info().outputPath(projected ? 'projected.png' : 'spatial-chords.png'),
        });
      } else if (affine) {
        expect(data.proof.affineCavities).toBe(2);
        expect(data.proof.nonconvexExclusions).toBeGreaterThan(0);
        expect(data.conversionCheck.mode).toBe(
          name === 'curved293' ? 'exact-trimmed-brep' : 'translated-polygons',
        );
        await expect(view).toContainText('斜交空洞 2 件');
      } else if (name === 'placement293') {
        expect(data.proof.rootPairs).toBe(210);
        expect(data.boundaryConflict).toBeUndefined();
        await expect(view).toContainText('条件付き保証下限 ' + value + ' mm');
      } else if (name === 'splitB293') {
        expect(data.chordCheck.side).toMatchObject({
          status: 'material',
          scope: 'open-segments',
        });
        await expect(view).toContainText(
          '境界を横切らない経路の基準点 (mm) ' + data.chordCheck.side.anchorMm.join(' / '),
        );
      } else if (name === 'split293') {
        const wires = data.conversionCheck.faces.flatMap(
          (f: { wires: { orderStatus: string }[] }) => f.wires,
        );
        expect(wires).toHaveLength(70);
        expect(wires.every((w: { orderStatus: string }) => w.orderStatus === 'matched')).toBe(true);
        expect(data.proof.trimWires).toContainEqual(
          expect.objectContaining({ method: 'source-loop', degenerateUses: 1 }),
        );
        await view.getByText(/トリムの接続根拠/).click();
        await expect(view).toContainText('縮退辺 1 本');
        expect(data.proof.exteriorSections).toContainEqual(['3/8', '1/2', '5/8']);
        await expect(view).toContainText('t=3/8、t=1/2、t=5/8');
      } else if (name === 'maxDegree293') {
        expect(data.chordCheck.proven).toBe(true);
        expect(data.chordCheck.attempts).toContainEqual(
          expect.objectContaining({ method: 'bivariate-factor', factorMultiplicity: 10 }),
        );
        await expect(view).toContainText('曲面と平面の共通因子の重複度 10');
        const record = data.proof.trimWires.find(
          (w: { method: string }) => w.method === 'spatial-interior',
        );
        expect(record.sourceConflict).toBe(true);
        await view.getByText(/トリムの接続根拠/).click();
        await expect(view).toContainText('3Dの四辺と曲面を照合し、内側だけを確認');
        await expect(view).toContainText(
          '内側のUV範囲（境界を除く） ' + record.interiorUv.join(' / '),
        );
        await view.screenshot({ path: test.info().outputPath('spatial-interior.png') });
      } else if (name === 'diagonal293') {
        expect(data.chordCheck.proven).toBe(true);
        expect(data.chordCheck.attempts).toContainEqual(
          expect.objectContaining({
            method: 'bivariate-factor',
            factorMultiplicity: 4,
            uvRegions: [['1/4', '3/4', '3/8', '5/8']],
          }),
        );
        await expect(view).toContainText(
          '曲面と平面の共通因子の重複度 4 · UV 1/4 / 3/4 / 3/8 / 5/8',
        );
      } else if (name === 'shift293') {
        expect(data.chordCheck.proven).toBe(true);
        expect(data.chordCheck.attempts).toContainEqual(
          expect.objectContaining({ sectionMultiplicity: 8, sectionInterval: ['1/3', '1/3'] }),
        );
        await expect(view).toContainText('曲面断面の共通因子 8重根 [1/3, 1/3]');
      } else if (name === 'warp293') {
        expect(data.chordCheck.proven).toBe(true);
        expect(data.chordCheck.attempts).toContainEqual(
          expect.objectContaining({ method: 'retained-isocurve' }),
        );
        await expect(view).toContainText('トリム内の等パラメータ曲線で交差');
      } else if (name === 'high293') {
        expect(data.conversionCheck.mode).toBe('exact-trimmed-brep');
        expect(data.chordCheck.proven).toBe(true);
        expect(data.chordCheck.attempts).toContainEqual(
          expect.objectContaining({
            method: 'swept-graph',
            levelInterval: ['1/2', '1/2'],
            roots: [{ interval: ['1/3', '2/3'], multiplicity: 16 }],
          }),
        );
        await expect(view).toContainText('曲面上の共通断面で接触');
        await expect(view).toContainText('16重根 [1/3, 2/3]');
      } else {
        expect(data.conversionCheck.mode).toBe('exact-trimmed-brep');
        await expect(view).toContainText('トリム付き面・有向辺・頂点の対応が一致');
        expect(data.proof.guardedTrimJoins).toBeGreaterThan(0);
        expect(data.proof.trimJoinGuardUv).toBe(1e-10);
        await expect(view).toContainText('トリム端点の接続 ' + data.proof.guardedTrimJoins + ' 件');
      }
      expect(data.proof.exteriorCovers).toBeInstanceOf(Array);
      await expect(view).toContainText('空隙通過を確認');
      if (name === 'curved293') {
        expect(data.chordCheck.proven).toBe(false);
        await expect(view).toContainText('指定線分群 · 接触未確定');
      }
      if (name === 'saddle0') {
        expect(data.chordCheck.proven).toBe(true);
        expect(
          data.chordCheck.attempts.some(
            (a: { method: string }) => a.method === 'quantified-rational',
          ),
        ).toBe(true);
        await expect(view).toContainText('指定線分群 · 全線分で内部接触を確認');
        await expect(view).toContainText('トリムの接続根拠');
      }
      expect(data.proof.status).toBe('certified');
      expect(data.proof.conditionalOnOcctSide).toBe(false);
      expect(data.unresolved).toEqual([]);
      expect(data.conditionalLowerMm).toBe(value);
    } else {
      expect(data.status).toBe('thin-sample');
      expect(data.measuredUpperMm).toBeLessThan(upper);
      expect(data.conditionalLowerMm).toBeNull();
    }
    // Re-run the same STEP and chord family with the wider set of opposing normals.
    if (conflictingCap || directSaddle || (strip && name === 'diagonal293')) {
      expect(data.normalDotMax).toBe(-0.5);
      const checkbox = view.getByRole('checkbox', { name: /斜交も含む/ });
      await checkbox.check();
      await expect(view).toContainText('法線の内積 ≤ −0.25');
      await expect(view.getByText('肉厚検査JSON')).toHaveCount(0);
      await view.getByText('STEPを送信して肉厚を検査').click();
      await expect(view.getByText('肉厚検査完了')).toBeVisible();
      const encoded = await view.getByText('肉厚検査JSON').getAttribute('href');
      const expanded = JSON.parse(decodeURIComponent(encoded!.split(',')[1]!));
      expect(expanded).toMatchObject({
        stepHash: data.stepHash,
        minimumMm: value,
        normalDotMax: -0.25,
        status: data.status,
        conditionalLowerMm: data.conditionalLowerMm,
        proof: { complete: data.proof.complete, rootPairs: data.proof.rootPairs },
      });
      expect(expanded.chordCheck).toEqual(data.chordCheck);
      if (conflictingCap) {
        expect(expanded.trimThickness).toMatchObject({
          closedSolidVerified: false,
          boundsMm: data.trimThickness.boundsMm,
          proof: { complete: true, rootPairs: 210, conditionalOnOcctSide: false },
        });
        expect(expanded.unresolved.length).toBeGreaterThan(0);
        await expect(view).toContainText('元の閉じた立体には適用できません');
      } else {
        expect(expanded.unresolved).toEqual([]);
        expect(expanded.proof.conditionalOnOcctSide).toBe(false);
      }
      await writeFile(test.info().outputPath('oblique-normals.json'), JSON.stringify(expanded));
      await view.getByText('肉厚保証域を3Dで確認').click();
      await expect(wall).toContainText('斜交も含む（法線の内積 ≤ −0.25）');
      await expect(wall).toContainText(
        conflictingCap ? '× 読込トリムで必要厚さ未達' : '○ 条件付き保証域',
      );
      await expect
        .poll(async () => (await viewportPixels(wall.locator('canvas'))).count)
        .toBeGreaterThan(50);
      await page.screenshot({ path: test.info().outputPath('oblique-normals.png') });
      await page.keyboard.press('Escape');
      await expect(wall).toHaveCount(0);
    }
  }
}
