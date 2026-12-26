import { checkOffset, checkRotation, checkSharedChord, offsetStep } from './wall-phase';
import { verifyStepSeries } from './step-series';
import { viewportPixels } from './viewport-pixels';
import { inspectWorkspace } from './analysis-workspace';
import {
  applyCadOperation,
  f01Empty,
  faceRef,
  f02Plate,
  f22Split,
  f29Biw,
  identityQuaternion,
  mm,
  position,
  sportsCarBody,
  sportsCarBonnet,
  type CadDocument,
  type CadTopologyRef,
} from '@editor-platform/cad-core';
import {
  bracketDesignFixture,
  optimizationFixture,
  applySimulationOperation,
  readDesignRecordFile,
  writeDesignRecordFile,
  f98SealSimulation,
  showerStudy,
  simulationMaterialPresets,
  type DesignRecord,
  type SimulationDocument,
} from '@editor-platform/simulation-core';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import type { Locator, Page } from '@playwright/test';
import { create, expect, nativeArtifact, save, test } from './fixtures';

// Needs the development kernel (CAD_OCCT_DIST); without it the Playground offers neither CAD nor
// structural analysis.
test.skip(!process.env.CAD_OCCT_DIST, 'CAD_OCCT_DIST is not set');

const cadReady = (page: Page) =>
  expect(page.getByTestId('cad-geometry-state')).toHaveText('Shape up to date', {
    timeout: 90_000,
  });
async function importJson(page: Page, name: string, value: unknown) {
  const input = page.getByLabel('Import artifact', { exact: true });
  if (!(await input.isVisible()))
    await page.getByRole('button', { name: 'Toggle library', exact: true }).click();
  await input.setInputFiles({
    name,
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(value)),
  });
}

// R3e-4a (docs/cad/r3-analysis.md, 代表操作1): a saved version of a 3D CAD part is analysed —
// created from the library, its material and mesh edited through the Host's history, saved,
// reloaded and exported with the analysed version kept beside it.
test('create an analysis of a saved CAD version, edit, Undo, reload and export (FE50, R3e-4a)', async ({
  page,
}) => {
  test.skip(test.info().project.name !== 'desktop', 'desktop flow');
  await page.goto('/');
  // Without a saved CAD version there is nothing to analyse.
  if (!(await page.getByLabel('Artifact type', { exact: true }).isVisible()))
    await page.getByRole('button', { name: 'Toggle library', exact: true }).click();
  await page.getByLabel('Artifact type', { exact: true }).selectOption('simulation');
  await expect(
    page.getByText('Save a version of a 3D CAD part with a solid body first.'),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: '＋ New artifact' })).toBeDisabled();

  await create(page, 'cad');
  await cadReady(page);
  const empty = await nativeArtifact(page);
  const kernelProfile = (empty.draft.content as CadDocument).kernelProfile;
  await importJson(page, 'plate.json', {
    ...empty,
    name: 'Plate',
    draft: { ...empty.draft, content: { ...f02Plate(), kernelProfile } },
  });
  await expect(page.getByLabel('Artifact name')).toHaveValue('Plate');
  await cadReady(page);
  await save(page, 1);

  if (!(await page.getByLabel('Artifact type', { exact: true }).isVisible()))
    await page.getByRole('button', { name: 'Toggle library', exact: true }).click();
  await page.getByLabel('Artifact type', { exact: true }).selectOption('simulation');
  const part = page.getByLabel('Part to analyse', { exact: true });
  // The tool body the hole consumed is not offered.
  await expect(part.locator('option')).toHaveText(['Plate · v1 · plate']);
  await page.getByRole('button', { name: '＋ New artifact' }).click();
  const surface = page.getByRole('region', { name: 'Structural analysis' });
  await expect(surface.getByText('Analyses Plate · v1 · plate')).toBeVisible();
  const modulus = surface.getByLabel("Young's modulus (MPa)", { exact: true });
  await expect(modulus).toHaveValue('210000');

  await surface.getByLabel('Material preset', { exact: true }).selectOption('Aluminium 6061-T6');
  await expect(modulus).toHaveValue('68900');
  // A cleared field goes back to its value: it never becomes 0.
  const poisson = surface.getByLabel("Poisson's ratio", { exact: true });
  const ratio = await poisson.inputValue();
  await poisson.fill('');
  await poisson.press('Enter');
  await expect(poisson).toHaveValue(ratio);
  const size = surface.getByLabel('Element size (mm)', { exact: true });
  await size.fill('4');
  await size.press('Enter');
  await expect(size).toHaveValue('4');
  await expect(
    surface.getByText(/^A study is made once there is a load and a constraint;/),
  ).toBeVisible();
  // The Host's history drives the session.
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(size).toHaveValue('5');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(modulus).toHaveValue('210000');
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(modulus).toHaveValue('68900');
  await expect(size).toHaveValue('4');
  // A value outside the model is refused with its reason, and nothing changes.
  await size.fill('-1');
  await size.press('Enter');
  await expect(surface.getByRole('alert')).toContainText('Not applied');
  await expect(size).toHaveValue('4');
  // A value still being typed is committed by the save boundary before the version is read.
  await size.fill('3');
  await page.keyboard.press('Control+s');
  await expect
    .poll(async () => {
      const r = await nativeArtifact(page);
      return (r.versions.at(-1)?.content as SimulationDocument | undefined)?.mesh.size;
    })
    .toBe(3);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(size).toHaveValue('4');

  await page.reload();
  await expect(modulus).toHaveValue('68900');
  await expect(size).toHaveValue('4');
  const record = await nativeArtifact(page);
  expect(record.kind).toBe('simulation');
  const doc = record.draft.content as SimulationDocument;
  expect(doc.source.bodyId).toBe('plate');
  expect(doc.materials.find((m) => m.id === doc.materialId)!.youngsModulus).toBe(68_900);
  expect(record.simulationSources).toHaveLength(1);
  expect(record.simulationSources![0]!.contentHash).toBe(doc.source.contentHash);
});

/** R3i-5: the F02 plate without its hole, an extrude alone (its midsurface is at half its height). */
const slab = (): CadDocument =>
  applyCadOperation(f01Empty(), {
    type: 'insertFeatures',
    profiles: [
      {
        id: 'plate-profile',
        name: 'Plate outline',
        plane: { origin: position(0, 0, 0), orientation: identityQuaternion() },
        shape: { type: 'rectangle', width: mm(80), height: mm(50) },
      },
    ],
    features: [
      {
        id: 'plate-extrude',
        name: 'Plate',
        type: 'extrude',
        inputFeatureIds: [],
        args: { profileId: 'plate-profile', distance: mm(5), direction: 1 },
      },
    ],
    bodies: [
      {
        id: 'plate',
        name: 'plate',
        sourceFeatureId: 'plate-extrude',
        placementFeatureId: 'plate-placement',
        appearance: { color: '#9aa4b1', opacity: 1 },
      },
    ],
  });

async function analysePlate(
  page: Page,
  content: CadDocument = f02Plate(),
  /** A STEP file inserted beside the content as one more body, and the body to analyse then. */
  beside?: { step: string; part: RegExp },
) {
  await page.goto('/');
  await create(page, 'cad');
  await cadReady(page);
  const empty = await nativeArtifact(page);
  const kernelProfile = (empty.draft.content as CadDocument).kernelProfile;
  await importJson(page, 'plate.json', {
    ...empty,
    name: 'Plate',
    draft: { ...empty.draft, content: { ...content, kernelProfile } },
  });
  await expect(page.getByLabel('Artifact name')).toHaveValue('Plate');
  await cadReady(page);
  if (beside) {
    await page.getByLabel('STEP file', { exact: true }).setInputFiles(beside.step);
    await page.getByRole('button', { name: 'Insert body', exact: true }).click();
    await cadReady(page);
  }
  await save(page, 1);
  if (!(await page.getByLabel('Artifact type', { exact: true }).isVisible()))
    await page.getByRole('button', { name: 'Toggle library', exact: true }).click();
  await page.getByLabel('Artifact type', { exact: true }).selectOption('simulation');
  if (beside) {
    const part = page.getByLabel('Part to analyse', { exact: true });
    const choice = part.locator('option').filter({ hasText: beside.part });
    await part.selectOption((await choice.first().getAttribute('value'))!);
  }
  await page.getByRole('button', { name: '＋ New artifact' }).click();
  return page.getByRole('region', { name: 'Structural analysis' });
}

// R3e-4b (docs/cad/r3-analysis.md, 代表操作1): the analysed body is shown; faces picked in the
// view become a fixed support and a force, which make the study; values are edited, an item is
// retargeted and removed through the Host's history.
test('pick faces for a fixed support and a force, which make the study (FE50, R3e-4b)', async ({
  page,
}) => {
  test.skip(test.info().project.name !== 'desktop', 'desktop flow');
  const surface = await analysePlate(page);
  const canvas = surface.locator('.simulation-viewport canvas');
  await expect(surface.getByText('Click faces in the view to select them.')).toBeVisible({
    timeout: 90_000,
  });
  const box = (await canvas.boundingBox())!;
  const at = (fx: number, fy: number) =>
    canvas.click({ position: { x: box.width * fx, y: box.height * fy } });
  const add = (name: string) => surface.getByRole('button', { name, exact: true });
  await expect(add('Add fixed support')).toBeDisabled();
  // A click selects the face under it and a second click on it clears it.
  await at(0.4, 0.45);
  await expect(surface.getByText('1 face selected.')).toBeVisible();
  await at(0.4, 0.45);
  await expect(surface.getByText('Click faces in the view to select them.')).toBeVisible();
  await at(0.4, 0.45);
  await add('Add fixed support').click();
  await expect(surface.getByRole('listitem', { name: 'Fixed 1' })).toContainText('1 face');
  await expect(
    surface.getByText(/^A study is made once there is a load and a constraint;/),
  ).toBeVisible();
  await at(0.455, 0.63);
  await add('Add force').click();
  const force = surface.getByRole('listitem', { name: 'Force 1' });
  await expect(force).toContainText('1 face');
  await expect(surface.getByText(/Static.*1 load, 1 constraint/)).toBeVisible();
  const fz = surface.getByLabel('Force 1 Fz (N)', { exact: true });
  await fz.fill('-500');
  await fz.press('Enter');
  await expect(fz).toHaveValue('-500');
  // A pressure joins the study; removing it takes it out again.
  await at(0.4, 0.45);
  await add('Add pressure').click();
  await expect(surface.getByText(/Static.*2 loads, 1 constraint/)).toBeVisible();
  await surface
    .getByRole('listitem', { name: 'Pressure 1' })
    .getByRole('button', { name: 'Remove', exact: true })
    .click();
  await expect(surface.getByText(/Static.*1 load, 1 constraint/)).toBeVisible();
  // Undo brings the pressure back (the Host's history).
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(surface.getByText(/Static.*2 loads, 1 constraint/)).toBeVisible();
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(surface.getByRole('listitem', { name: 'Pressure 1' })).toHaveCount(0);
  // The fixed support moves to two picked faces.
  await at(0.4, 0.45);
  await at(0.455, 0.63);
  await expect(surface.getByText('2 faces selected.')).toBeVisible();
  await surface
    .getByRole('listitem', { name: 'Fixed 1' })
    .getByRole('button', { name: 'Use selected faces', exact: true })
    .click();
  await expect(surface.getByRole('listitem', { name: 'Fixed 1' })).toContainText('2 faces');

  await page.reload();
  await expect(surface.getByText(/Static.*1 load, 1 constraint/)).toBeVisible();
  await expect(surface.getByLabel('Force 1 Fz (N)', { exact: true })).toHaveValue('-500');
  const doc = (await nativeArtifact(page)).draft.content as SimulationDocument;
  expect(doc.constraints).toMatchObject([{ kind: 'fixed', name: 'Fixed 1' }]);
  expect(doc.constraints[0]!.targets).toHaveLength(2);
  for (const t of doc.constraints[0]!.targets)
    expect(t).toMatchObject({ kind: 'face', ref: { kind: 'face', featureId: expect.any(String) } });
  expect(doc.loads).toMatchObject([{ kind: 'force', force: [0, 0, -500] }]);
  expect(doc.studies).toMatchObject([
    { loadIds: [doc.loads[0]!.id], constraintIds: [doc.constraints[0]!.id] },
  ]);
  // The faces the items were given are drawn on the shown body.
  await expect(surface.getByText('Click faces in the view to select them.')).toBeVisible({
    timeout: 90_000,
  });
  await canvas.screenshot({ path: test.info().outputPath('marks.png') });
});

// CR0b (docs/cad/car-design.md, S2a): the body's own weight and a part's weight carried by a
// picked face, as an equivalent static load (a force of m g); both enter the static study only.
// Edited through the Host's history, kept by a reload, and solved with the other checks.
test('add gravity and a part’s weight as an equivalent static load, then run (FE50, CR0b)', async ({
  page,
}) => {
  test.skip(test.info().project.name !== 'desktop', 'desktop flow');
  test.skip(!process.env.FEM_MESHER_DIST, 'FEM_MESHER_DIST is not set');
  test.setTimeout(600_000);
  const surface = await analysePlate(page);
  const canvas = surface.locator('.simulation-viewport canvas');
  await expect(surface.getByText('Click faces in the view to select them.')).toBeVisible({
    timeout: 90_000,
  });
  const box = (await canvas.boundingBox())!;
  const at = (fx: number, fy: number) =>
    canvas.click({ position: { x: box.width * fx, y: box.height * fy } });
  const button = (name: string) => surface.getByRole('button', { name, exact: true });
  const set = async (label: string, value: string) => {
    const input = surface.getByLabel(label, { exact: true });
    await input.fill(value);
    await input.press('Enter');
    await expect(input).toHaveValue(value);
  };
  await at(0.4, 0.45);
  await button('Add fixed support').click();
  // Gravity needs no face; it makes the static study with the support.
  await button('Add gravity').click();
  const gravity = surface.getByRole('listitem', { name: 'Gravity 1' });
  await expect(gravity).toContainText('every body, static studies');
  await expect(surface.getByLabel('Gravity 1 gz (mm/s²)', { exact: true })).toHaveValue('-9806.65');
  await expect(button('Add gravity')).toBeDisabled();
  await expect(surface.getByText(/Static.*1 load, 1 constraint/)).toBeVisible();
  // A 50 kg part on the other face: a force of 50 kg × 9.80665 m/s² down.
  await expect(button('Add weight')).toBeDisabled();
  await set('Weight (kg)', '50');
  await at(0.455, 0.63);
  await button('Add weight').click();
  await expect(surface.getByRole('listitem', { name: 'Weight 50 kg' })).toContainText('1 face');
  await expect(surface.getByLabel('Weight 50 kg Fz (N)', { exact: true })).toHaveValue('-490.3325');
  await expect(surface.getByText(/Static.*2 loads, 1 constraint/)).toBeVisible();
  // Undo and Redo through the Host's history.
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(surface.getByRole('listitem', { name: 'Weight 50 kg' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(surface.getByRole('listitem', { name: 'Weight 50 kg' })).toBeVisible();
  await page.reload();
  await expect(surface.getByText(/Static.*2 loads, 1 constraint/)).toBeVisible();
  const doc = (await nativeArtifact(page)).draft.content as SimulationDocument;
  expect(doc.loads).toMatchObject([
    { kind: 'gravity', name: 'Gravity 1', acceleration: [0, 0, -9806.65] },
    { kind: 'force', name: 'Weight 50 kg', force: [0, 0, -490.3325] },
  ]);
  // The modal study takes neither.
  await button('Add modal study').click();
  expect(
    ((await nativeArtifact(page)).draft.content as SimulationDocument).studies.map((s) => [
      s.kind,
      s.loadIds.length,
    ]),
  ).toEqual([
    ['linear-static', 2],
    ['modal', 0],
  ]);
  await surface.getByLabel('Study', { exact: true }).selectOption({ label: 'Static' });

  await expect(surface.getByText('Click faces in the view to select them.')).toBeVisible({
    timeout: 90_000,
  });
  await set('Element size (mm)', '20');
  await set('Smallest element size (mm)', '4');
  await set('Convergence mesh levels', '2');
  await set('Solver iteration limit', '200000');
  await button('Run study').click();
  const state = surface
    .getByRole('status')
    .filter({ hasText: /Level|Starting|Verified|Reference|Failed/ });
  await expect(state).toHaveText(/^(Verified|Reference only|Failed)/, { timeout: 480_000 });
  const run = await surface.getByRole('group', { name: 'Run', exact: true }).innerText();
  expect(run).not.toMatch(/^Failed/m);
  await canvas.screenshot({ path: test.info().outputPath('gravity-weight.png') });
});

// CR5a (docs/cad/car-design.md, S2b): a part's mass carried by a picked face, in every study: it
// takes no place in the study lists, counts in the modal `mass` check and lowers the frequencies.
test('add a part’s mass on a face, edit it, and run the modal study with it (FE50, CR5a)', async ({
  page,
}) => {
  test.skip(test.info().project.name !== 'desktop', 'desktop flow');
  test.skip(!process.env.FEM_MESHER_DIST, 'FEM_MESHER_DIST is not set');
  test.setTimeout(600_000);
  const surface = await analysePlate(page);
  const canvas = surface.locator('.simulation-viewport canvas');
  await expect(surface.getByText('Click faces in the view to select them.')).toBeVisible({
    timeout: 90_000,
  });
  const box = (await canvas.boundingBox())!;
  const at = (fx: number, fy: number) =>
    canvas.click({ position: { x: box.width * fx, y: box.height * fy } });
  const button = (name: string) => surface.getByRole('button', { name, exact: true });
  const set = async (label: string, value: string) => {
    const input = surface.getByLabel(label, { exact: true });
    await input.fill(value);
    await input.press('Enter');
    await expect(input).toHaveValue(value);
  };
  await at(0.4, 0.45);
  await button('Add fixed support').click();
  await button('Add modal study').click();
  await expect(button('Add mass')).toBeDisabled();
  await set('Weight (kg)', '0.2');
  await at(0.455, 0.63);
  await button('Add mass').click();
  const item = surface.getByRole('listitem', { name: 'Mass 0.2 kg' });
  await expect(item).toContainText('1 face, every study');
  await set('Mass 0.2 kg mass (kg)', '0.15');
  // Undo the edit and Redo it through the Host's history, then reload.
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(surface.getByLabel('Mass 0.2 kg mass (kg)', { exact: true })).toHaveValue('0.2');
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(surface.getByLabel('Mass 0.2 kg mass (kg)', { exact: true })).toHaveValue('0.15');
  await page.reload();
  await expect(surface.getByLabel('Mass 0.2 kg mass (kg)', { exact: true })).toHaveValue('0.15');
  const doc = (await nativeArtifact(page)).draft.content as SimulationDocument;
  expect(doc.masses).toMatchObject([{ name: 'Mass 0.2 kg', mass: 0.00015 }]);
  expect(doc.masses![0]!.targets).toHaveLength(1);
  // The modal study lists no load: the mass is not one.
  expect(doc.studies.map((s) => [s.kind, s.loadIds.length])).toEqual([['modal', 0]]);

  await expect(surface.getByText('Click faces in the view to select them.')).toBeVisible({
    timeout: 90_000,
  });
  await set('Element size (mm)', '20');
  await set('Smallest element size (mm)', '4');
  await set('Convergence mesh levels', '1');
  await button('Run study').click();
  const state = surface
    .getByRole('status')
    .filter({ hasText: /Level|Starting|Verified|Reference|Failed/ });
  await expect(state).toHaveText(/^(Verified|Reference only|Failed)/, { timeout: 480_000 });
  const run = await surface.getByRole('group', { name: 'Run', exact: true }).innerText();
  expect(run).not.toMatch(/^Failed/m);
  await button('Record result').click();
  await expect
    .poll(
      async () =>
        ((await nativeArtifact(page)).draft.content as SimulationDocument).runs?.length ?? 0,
    )
    .toBe(1);
  const record = (await nativeArtifact(page)).draft.content as SimulationDocument;
  const mass = record.runs![0]!.checks.find((c) => c.name === 'mass')!;
  expect(mass.pass).toBe(true);
  expect(mass.detail).toContain('0.00015 t added');
  // Removing it leaves no `masses` behind.
  await surface
    .getByRole('listitem', { name: 'Mass 0.2 kg' })
    .getByRole('button', { name: 'Remove' })
    .click();
  await expect(surface.getByRole('listitem', { name: 'Mass 0.2 kg' })).toHaveCount(0);
  expect(((await nativeArtifact(page)).draft.content as SimulationDocument).masses).toBeUndefined();
});

// R3e-4c (docs/cad/r3-analysis.md, 代表操作3・4): the study runs in a Worker with the kernel and
// Netgen, shows its progress, its state and levels, the colour map on the deformed shape, exports
// a VTU and can be cancelled. Needs the Netgen build (FEM_MESHER_DIST) as well.
test('run the study, look at the colour map and export a VTU (FE50, R3e-4c)', async ({ page }) => {
  test.skip(test.info().project.name !== 'desktop', 'desktop flow');
  test.skip(!process.env.FEM_MESHER_DIST, 'FEM_MESHER_DIST is not set');
  test.setTimeout(600_000);
  const surface = await analysePlate(page);
  const canvas = surface.locator('.simulation-viewport canvas');
  await expect(surface.getByText('Click faces in the view to select them.')).toBeVisible({
    timeout: 90_000,
  });
  const box = (await canvas.boundingBox())!;
  const at = (fx: number, fy: number) =>
    canvas.click({ position: { x: box.width * fx, y: box.height * fy } });
  const button = (name: string) => surface.getByRole('button', { name, exact: true });
  const set = async (label: string, value: string) => {
    const input = surface.getByLabel(label, { exact: true });
    await input.fill(value);
    await input.press('Enter');
    await expect(input).toHaveValue(value);
  };
  await at(0.4, 0.45);
  await button('Add fixed support').click();
  await at(0.455, 0.63);
  await button('Add force').click();
  // Two coarse levels (20 and 14.1 mm): a finer F02 level can leave one sliver the shape check
  // refuses (#806). The thin plate needs more PCG iterations.
  await set('Element size (mm)', '20');
  await set('Smallest element size (mm)', '4');
  await set('Convergence mesh levels', '2');
  await set('Solver iteration limit', '200000');

  // A run can be cancelled; nothing is kept.
  await button('Run study').click();
  await button('Cancel run').click();
  await expect(button('Run study')).toBeEnabled();

  await button('Run study').click();
  const state = surface
    .getByRole('status')
    .filter({ hasText: /Level|Starting|Verified|Reference|Failed/ });
  await expect(state).toHaveText(/^(Verified|Reference only|Failed)/, { timeout: 480_000 });
  // The reason is on the panel when it failed.
  expect(await surface.getByRole('group', { name: 'Run', exact: true }).innerText()).not.toMatch(
    /^Failed$/m,
  );
  const rows = surface.locator('.simulation-levels tbody tr');
  await expect(rows).toHaveCount(2);
  await expect(surface.getByLabel('Shown view', { exact: true })).toHaveValue('result');
  await expect(surface.getByLabel('von Mises stress legend', { exact: true })).toBeVisible();
  await canvas.screenshot({ path: test.info().outputPath('von-mises.png') });
  await surface.getByLabel('Result field', { exact: true }).selectOption('displacement');
  await expect(surface.getByLabel('Displacement legend', { exact: true })).toBeVisible();
  await canvas.screenshot({ path: test.info().outputPath('displacement.png') });
  // R3e-5d: the principal stresses (FE50 operation 3).
  await surface.getByLabel('Result field', { exact: true }).selectOption('max-principal');
  await expect(surface.getByLabel('Max principal stress legend', { exact: true })).toBeVisible();
  await canvas.screenshot({ path: test.info().outputPath('max-principal.png') });
  await surface.getByLabel('Result field', { exact: true }).selectOption('min-principal');
  await expect(surface.getByLabel('Min principal stress legend', { exact: true })).toBeVisible();
  await surface.getByLabel('Result field', { exact: true }).selectOption('displacement');

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    button('Export VTU').click(),
  ]);
  const text = await (await download.createReadStream()).toArray();
  const vtu = Buffer.concat(text).toString('utf8');
  expect(vtu).toContain('<VTKFile type="UnstructuredGrid"');
  expect(vtu).toContain('von Mises (MPa)');
  expect(vtu).toContain('Max principal stress (MPa)');

  // R3e-4d: a section along Z through the middle, and a value read on its cut.
  await surface.getByLabel('Section axis', { exact: true }).selectOption('2');
  await surface.getByLabel('Section place', { exact: true }).fill('0.5');
  await expect(surface.getByText(/Section place\s*2\.5\d* mm/)).toBeVisible();
  await canvas.screenshot({ path: test.info().outputPath('section.png') });
  const value = surface.getByLabel('Point value', { exact: true });
  await expect(value).toHaveText('Click the result to read a value.');
  await at(0.4, 0.45);
  await expect(value).toHaveText(/^Displacement: \S+ mm at \(/);
  await surface.getByLabel('Section axis', { exact: true }).selectOption('none');

  // The exported VTU opens again for display; a malformed one is refused with its reason.
  const open = surface.getByLabel('Open VTU', { exact: true });
  await open.setInputFiles({
    name: 'plate.vtu',
    mimeType: 'application/xml',
    buffer: Buffer.from(vtu),
  });
  await expect(surface.getByText('Opened plate.vtu (display only).')).toBeVisible();
  await expect(surface.getByLabel('Result field', { exact: true }).locator('option')).toHaveText([
    'Displacement (mm)',
    'von Mises (MPa)',
    'Max principal stress (MPa)',
    'Min principal stress (MPa)',
    'Reaction (N)',
  ]);
  await expect(button('Export VTU')).toHaveCount(0);
  await canvas.screenshot({ path: test.info().outputPath('opened-vtu.png') });
  await button('Close VTU').click();
  await expect(surface.getByText('The finest level of the run.')).toBeVisible();
  await open.setInputFiles({
    name: 'bad.vtu',
    mimeType: 'application/xml',
    buffer: Buffer.from('<x/>'),
  });
  await expect(
    surface.getByRole('group', { name: 'Result', exact: true }).getByRole('alert'),
  ).toContainText('Not opened: result-invalid');

  // Editing the analysis marks the shown run as out of date.
  await set('Element size (mm)', '15');
  await expect(state).toContainText('out of date');
  // The setup view comes back for editing.
  await surface.getByLabel('Shown view', { exact: true }).selectOption('setup');
  await expect(surface.getByText('Click faces in the view to select them.')).toBeVisible();
});

test('prepare the shape and mesh a picked face finer, then run (FE50 operation 2, R3e-5a)', async ({
  page,
}) => {
  test.skip(test.info().project.name !== 'desktop', 'desktop flow');
  test.skip(!process.env.FEM_MESHER_DIST, 'FEM_MESHER_DIST is not set');
  test.setTimeout(600_000);
  const surface = await analysePlate(page);
  const canvas = surface.locator('.simulation-viewport canvas');
  await expect(surface.getByText('Click faces in the view to select them.')).toBeVisible({
    timeout: 90_000,
  });
  const box = (await canvas.boundingBox())!;
  const at = (fx: number, fy: number) =>
    canvas.click({ position: { x: box.width * fx, y: box.height * fy } });
  const button = (name: string) => surface.getByRole('button', { name, exact: true });
  const set = async (label: string, value: string) => {
    const input = surface.getByLabel(label, { exact: true });
    await input.fill(value);
    await input.press('Enter');
    await expect(input).toHaveValue(value);
  };
  await at(0.4, 0.45);
  await button('Add fixed support').click();
  await at(0.455, 0.63);
  await button('Add force').click();
  await set('Element size (mm)', '20');
  await set('Smallest element size (mm)', '4');
  await set('Convergence mesh levels', '1');
  await set('Solver iteration limit', '200000');

  // Small holes and fillets are removed from the analysed shape only.
  await surface.getByLabel(/Remove holes below/).check();
  await expect(surface.getByLabel('Hole diameter (mm)', { exact: true })).toHaveValue('3');
  await surface.getByLabel(/Remove fillets below/).check();
  await set('Fillet radius (mm)', '0.5');

  // The loaded face gets a finer size, starting at half the element size.
  await at(0.455, 0.63);
  await button('Finer size on selected faces').click();
  const sizes = surface.getByRole('list', { name: 'Finer mesh sizes' });
  await expect(sizes.getByRole('listitem')).toHaveCount(1);
  await expect(surface.getByLabel('Finer size 1 (mm)', { exact: true })).toHaveValue('10');
  // The same face again adds nothing, and a size below the smallest is refused with the reason.
  await at(0.455, 0.63);
  await button('Finer size on selected faces').click();
  await expect(surface.getByRole('alert').first()).toContainText('already have a finer size');
  const finer = surface.getByLabel('Finer size 1 (mm)', { exact: true });
  await finer.fill('1');
  await finer.press('Enter');
  await expect(surface.getByRole('alert').first()).toContainText('mesh-size-order');
  await set('Finer size 1 (mm)', '8');
  await canvas.screenshot({ path: test.info().outputPath('finer-face.png') });

  await button('Run study').click();
  const state = surface
    .getByRole('status')
    .filter({ hasText: /Level|Starting|Verified|Reference|Failed/ });
  await expect(state).toHaveText(/^(Verified|Reference only)/, { timeout: 480_000 });
  await expect(surface.locator('.simulation-levels tbody tr')).toHaveCount(1);

  // Removing the finer size is one Undo step.
  await sizes.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(sizes).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(sizes.getByRole('listitem')).toHaveCount(1);
});

// R3e-5b (docs/cad/r3-analysis.md, 代表操作5): a thicker plate saved as v2 replaces the analysed
// version; the loads and constraints are resolved again on it (by name, never by nearness), the
// study runs, and Undo returns to v1.
test('switch the analysis to a newer CAD version and run it again (FE50 operation 5, R3e-5b)', async ({
  page,
}) => {
  test.skip(test.info().project.name !== 'desktop', 'desktop flow');
  test.skip(!process.env.FEM_MESHER_DIST, 'FEM_MESHER_DIST is not set');
  test.setTimeout(600_000);
  let surface = await analysePlate(page);
  const shown = () =>
    expect(surface.getByText('Click faces in the view to select them.')).toBeVisible({
      timeout: 90_000,
    });
  await shown();
  const canvas = () => surface.locator('.simulation-viewport canvas');
  const box = (await canvas().boundingBox())!;
  const at = (fx: number, fy: number) =>
    canvas().click({ position: { x: box.width * fx, y: box.height * fy } });
  const button = (name: string) => surface.getByRole('button', { name, exact: true });
  const set = async (label: string, value: string) => {
    const input = surface.getByLabel(label, { exact: true });
    await input.fill(value);
    await input.press('Enter');
    await expect(input).toHaveValue(value);
  };
  await at(0.4, 0.45);
  await button('Add fixed support').click();
  await at(0.455, 0.63);
  await button('Add force').click();
  await set('Element size (mm)', '20');
  await set('Smallest element size (mm)', '4');
  await set('Convergence mesh levels', '1');
  await set('Solver iteration limit', '200000');
  // With only v1 saved there is nothing to switch to.
  await expect(surface.getByLabel('CAD version', { exact: true })).toHaveCount(0);

  // The plate gets thicker and is saved as v2.
  const nav = page.getByRole('navigation', { name: 'Artifacts', exact: true });
  if (!(await nav.isVisible()))
    await page.getByRole('button', { name: 'Toggle library', exact: true }).click();
  await nav.getByRole('button', { name: /Plate/ }).click();
  await cadReady(page);
  await page
    .getByRole('list', { name: 'Parameters' })
    .getByRole('button', { name: /Thickness/ })
    .click();
  const value = page.locator('.cad-inspector').getByLabel('Value (mm)');
  await value.fill('8');
  await value.press('Enter');
  await cadReady(page);
  await save(page, 2);
  if (!(await nav.isVisible()))
    await page.getByRole('button', { name: 'Toggle library', exact: true }).click();
  await nav.getByRole('button', { name: /Structural analysis/ }).click();
  surface = page.getByRole('region', { name: 'Structural analysis' });
  await shown();

  const version = surface.getByLabel('CAD version', { exact: true });
  await expect(version.locator('option')).toHaveText(['v1', 'v2']);
  await version.selectOption({ label: 'v2' });
  await expect(surface.getByText('Analyses Plate · v2 · plate')).toBeVisible();
  await shown();
  // Both items resolve on v2: no face is missing on the shown shape.
  const items = surface.getByRole('list', { name: 'Loads and constraints' });
  await expect(items.getByRole('listitem')).toHaveCount(2);
  await expect(items).not.toContainText('not found');
  await canvas().screenshot({ path: test.info().outputPath('v2.png') });

  await button('Run study').click();
  const state = surface
    .getByRole('status')
    .filter({ hasText: /Level|Starting|Verified|Reference|Failed/ });
  await expect(state).toHaveText(/^(Verified|Reference only)/, { timeout: 480_000 });

  // The switch is one Undo step.
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(surface.getByText('Analyses Plate · v1 · plate')).toBeVisible();
  await expect(state).toContainText('out of date');
});

// R3e-5c (docs/cad/r3-analysis.md, 評価記録 and 代表操作4): the shown run is recorded with the
// analysis as one Undo step and kept through a reload; an edit makes the record out of date.
test('record the run with the analysis and see it go out of date (FE50 operation 4, R3e-5c)', async ({
  page,
}) => {
  test.skip(test.info().project.name !== 'desktop', 'desktop flow');
  test.skip(!process.env.FEM_MESHER_DIST, 'FEM_MESHER_DIST is not set');
  test.setTimeout(600_000);
  const surface = await analysePlate(page);
  await expect(surface.getByText('Click faces in the view to select them.')).toBeVisible({
    timeout: 90_000,
  });
  const canvas = surface.locator('.simulation-viewport canvas');
  const box = (await canvas.boundingBox())!;
  const at = (fx: number, fy: number) =>
    canvas.click({ position: { x: box.width * fx, y: box.height * fy } });
  const button = (name: string) => surface.getByRole('button', { name, exact: true });
  const set = async (label: string, value: string) => {
    const input = surface.getByLabel(label, { exact: true });
    await input.fill(value);
    await input.press('Enter');
    await expect(input).toHaveValue(value);
  };
  await at(0.4, 0.45);
  await button('Add fixed support').click();
  await at(0.455, 0.63);
  await button('Add force').click();
  await set('Element size (mm)', '20');
  await set('Smallest element size (mm)', '4');
  await set('Convergence mesh levels', '1');
  await set('Solver iteration limit', '200000');
  // Nothing to record before a run.
  await expect(surface.getByRole('group', { name: 'Recorded result' })).toHaveCount(0);

  await button('Run study').click();
  const state = surface
    .getByRole('status')
    .filter({ hasText: /Level|Starting|Verified|Reference|Failed/ });
  await expect(state).toHaveText(/^(Verified|Reference only)/, { timeout: 480_000 });
  const note = surface.getByLabel('Recorded run', { exact: true });
  await expect(note).toHaveText('No run is recorded for this study.');
  await button('Record result').click();
  await expect(note).toHaveText(/^(Verified|Reference only), 1 level: max \|u\| /);
  await expect(note).not.toContainText('out of date');
  // Recording leaves the shown run current.
  await expect(state).not.toContainText('out of date');
  await expect
    .poll(async () => {
      const r = await nativeArtifact(page);
      return (r.draft.content as SimulationDocument).runs?.length ?? 0;
    })
    .toBe(1);
  const stored = ((await nativeArtifact(page)).draft.content as SimulationDocument).runs![0]!;
  expect(stored.levels).toHaveLength(1);
  expect(stored.inputs.mesherBuild).toBeTruthy();

  // An edit makes the record out of date; Undo makes it current again.
  await set('Element size (mm)', '18');
  await expect(note).toContainText('out of date');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(note).not.toContainText('out of date');

  await page.reload();
  await expect(surface.getByLabel('Recorded run', { exact: true })).toHaveText(
    /^(Verified|Reference only), 1 level: /,
    { timeout: 90_000 },
  );
});

// R3f-3 (docs/cad/r3-analysis.md A2, FE60): the dev server's reference Host runs CalculiX. The
// Surface says what is sent where before the run; a run on the Host can be cancelled; a mesh the
// browser refuses as too large is solved there, with the same checks.
test('solve a study on the reference Host, cancel one, and solve one too large for the browser (FE60, R3f-3)', async ({
  page,
}) => {
  test.skip(test.info().project.name !== 'desktop', 'desktop flow');
  test.skip(!process.env.FEM_MESHER_DIST, 'FEM_MESHER_DIST is not set');
  test.skip(
    !/Version \d/.test(`${spawnSync('ccx', ['-v'], { encoding: 'utf8' }).stdout ?? ''}`),
    'CalculiX (ccx) is not installed on this server',
  );
  test.setTimeout(900_000);
  const surface = await analysePlate(page);
  const canvas = surface.locator('.simulation-viewport canvas');
  await expect(surface.getByText('Click faces in the view to select them.')).toBeVisible({
    timeout: 90_000,
  });
  const box = (await canvas.boundingBox())!;
  const at = (fx: number, fy: number) =>
    canvas.click({ position: { x: box.width * fx, y: box.height * fy } });
  const button = (name: string) => surface.getByRole('button', { name, exact: true });
  const set = async (label: string, value: string) => {
    const input = surface.getByLabel(label, { exact: true });
    await input.fill(value);
    await input.press('Enter');
    await expect(input).toHaveValue(value);
  };
  await at(0.4, 0.45);
  await button('Add fixed support').click();
  await at(0.455, 0.63);
  await button('Add force').click();
  await set('Element size (mm)', '20');
  await set('Smallest element size (mm)', '4');
  await set('Convergence mesh levels', '1');
  await set('Solver iteration limit', '200000');

  const onHost = 'Run on Reference Host (CalculiX)';
  await expect(surface.getByLabel('What a Host run sends', { exact: true })).toHaveText(
    /sends this development server the mesh \(node coordinates and elements\), E and ν, the held nodes and the nodal forces, nothing else: no CAD document, names or sign-in\. It takes up to 1,500,000 nodes and 1,000,000 elements\./,
  );
  const state = surface
    .getByRole('status')
    .filter({ hasText: /Level|Starting|Verified|Reference|Failed/ });
  // Cancelled while it is on the Host: the Host job stops too (its folder is removed).
  await button(onHost).click();
  await expect(state).toHaveText(/solving on Reference Host \(CalculiX\)/, { timeout: 120_000 });
  await button('Cancel run').click();
  await expect(button(onHost)).toBeEnabled();

  await button(onHost).click();
  await expect(state).toHaveText(/^(Verified|Reference only|Failed)/, { timeout: 300_000 });
  const panel = surface.getByRole('group', { name: 'Run', exact: true });
  expect(await panel.innerText()).not.toMatch(/^Failed$/m);
  await expect(surface.locator('.simulation-levels tbody tr')).toHaveCount(1);
  await expect(surface.getByLabel('von Mises stress legend', { exact: true })).toBeVisible();
  await canvas.screenshot({ path: test.info().outputPath('host-von-mises.png') });

  // Too fine for the browser (30 000 nodes), not for the Host.
  await set('Element size (mm)', '4');
  await set('Smallest element size (mm)', '1.5');
  await button('Run study').click();
  await expect(panel.locator('.simulation-error')).toContainText('mesh-too-large', {
    timeout: 300_000,
  });
  await expect(panel.locator('.simulation-error')).toContainText(
    'Reference Host (CalculiX) takes larger meshes.',
  );
  await button(onHost).click();
  await expect(state).toHaveText(/^(Verified|Reference only|Failed)/, { timeout: 600_000 });
  expect(await panel.innerText()).not.toMatch(/^Failed$/m);
  const nodes = Number(
    (await surface.locator('.simulation-levels tbody tr td').nth(2).innerText()).replace(/,/g, ''),
  );
  expect(nodes).toBeGreaterThan(30_000);
  await canvas.screenshot({ path: test.info().outputPath('host-large.png') });
});

// R3g-2 (docs/cad/r3-analysis.md A2, FE70): a modal study beside the static one, its natural
// frequencies, each mode's shape on the view, and a VTU of the shapes.
test('add a modal study, read its natural frequencies and look at each mode (FE70, R3g-2)', async ({
  page,
}) => {
  test.skip(test.info().project.name !== 'desktop', 'desktop flow');
  test.skip(!process.env.FEM_MESHER_DIST, 'FEM_MESHER_DIST is not set');
  test.setTimeout(600_000);
  const surface = await analysePlate(page);
  const canvas = surface.locator('.simulation-viewport canvas');
  await expect(surface.getByText('Click faces in the view to select them.')).toBeVisible({
    timeout: 90_000,
  });
  const box = (await canvas.boundingBox())!;
  const at = (fx: number, fy: number) =>
    canvas.click({ position: { x: box.width * fx, y: box.height * fy } });
  const button = (name: string) => surface.getByRole('button', { name, exact: true });
  const set = async (label: string, value: string) => {
    const input = surface.getByLabel(label, { exact: true });
    await input.fill(value);
    await input.press('Enter');
    await expect(input).toHaveValue(value);
  };
  // Without a constraint there is nothing to hold the body: no modal study yet.
  await expect(button('Add modal study')).toBeDisabled();
  await at(0.4, 0.45);
  await button('Add fixed support').click();
  await at(0.455, 0.63);
  await button('Add force').click();
  await set('Element size (mm)', '20');
  await set('Smallest element size (mm)', '4');

  await button('Add modal study').click();
  const study = surface.getByLabel('Study', { exact: true });
  await expect(study.locator('option')).toHaveText(['Static', 'Modal 1']);
  await expect(study).toHaveValue(/modal/);
  await expect(surface.getByText(/\(modal\): the 6 lowest natural frequencies/)).toBeVisible();
  await set('Number of modes', '4');
  // R3j-5c: a modal study is offered to the Host too (its Host run is FE60's and TS-1463's).
  await expect(surface.getByRole('button', { name: /^Run on / })).toHaveCount(1);

  await button('Run study').click();
  const state = surface
    .getByRole('status')
    .filter({ hasText: /Level|Starting|Verified|Reference|Failed/ });
  await expect(state).toHaveText(/^(Verified|Reference only)/, { timeout: 480_000 });
  await expect(surface.locator('.simulation-levels').first().locator('th')).toContainText([
    'First frequency Hz',
  ]);
  const modes = surface.getByRole('table', { name: 'Natural frequencies' }).locator('tbody tr');
  await expect(modes).toHaveCount(4);
  // The support is one of the plate's 80 × 50 faces: the first modes shear the 5 mm thickness, a
  // quarter shear wave through it, √(G/ρ) / 4t = 160 kHz (the free edges lower it a little).
  const first = Number(await modes.first().locator('td').nth(1).innerText());
  expect(first).toBeGreaterThan(140_000);
  expect(first).toBeLessThan(170_000);
  const field = surface.getByLabel('Result field', { exact: true });
  await expect(field.locator('option')).toHaveCount(4);
  await expect(field.locator('option').first()).toHaveText(/^Mode 1 at \d/);
  await canvas.screenshot({ path: test.info().outputPath('mode-1.png') });
  await field.selectOption('mode-2');
  await canvas.screenshot({ path: test.info().outputPath('mode-2.png') });
  await set('Deformation scale', '20');
  await canvas.screenshot({ path: test.info().outputPath('mode-2-scale-20.png') });

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    button('Export VTU').click(),
  ]);
  const vtu = Buffer.concat(await (await download.createReadStream()).toArray()).toString('utf8');
  expect(vtu).toContain('Name="Mode 1 (');
  expect(vtu).toContain('Name="Mode 4 (');

  // The static study is still there and shows no modal result; the modal study can be removed.
  await study.selectOption({ label: 'Static' });
  await expect(surface.getByRole('table', { name: 'Natural frequencies' })).toHaveCount(0);
  await study.selectOption({ label: 'Modal 1' });
  await button('Remove study').click();
  await expect(study).toHaveCount(0);
  await expect(surface.getByText(/\(linear static\)/)).toBeVisible();
});

// VS9b (docs/cad/vehicle-simulation.md V3, TS-2253): F98 (the gap box) with its lid seal: the seal
// study runs in the browser and reads 37.5 % all round with no leak; the lid opened 2° on its
// hinge leaves the front edge gapping.
test('measure the lid seal of the gap box shut and opened (VS9b)', async ({ page }) => {
  test.skip(test.info().project.name !== 'desktop', 'desktop flow');
  test.setTimeout(300_000);
  const fixture = f98SealSimulation();
  await analysePlate(page, fixture.cad);
  const empty = await nativeArtifact(page);
  const made = empty.draft.content as SimulationDocument;
  const doc: SimulationDocument = {
    ...fixture.doc,
    source: { ...made.source, bodyId: 'box' },
  };
  await importJson(page, 'seal.json', { ...empty, draft: { ...empty.draft, content: doc } });
  const surface = page.getByRole('region', { name: 'Structural analysis' });
  await expect(surface.getByText(/\(seals\): 1 seal measured/)).toBeVisible({ timeout: 90_000 });
  const button = (name: string) => surface.getByRole('button', { name, exact: true });
  const state = surface.getByRole('status').filter({ hasText: /Level|Starting|Reference|Failed/ });
  const seals = surface.getByRole('table', { name: 'Seals' });
  await button('Run study').click();
  await expect(state).toHaveText(/^Reference only/, { timeout: 180_000 });
  await expect(seals.getByRole('row').nth(1)).toContainText('37.50–37.50');
  await expect(seals.getByRole('row').nth(1)).toContainText('none');

  // Opened 2° on its hinge: the front (away from the hinge) gaps and leaks.
  const opened = surface.getByLabel('Lid seal opened', { exact: true });
  await opened.fill('2');
  await opened.press('Enter');
  await expect(state).toContainText('out of date');
  await button('Run study').click();
  await expect(state).toHaveText(/^Reference only(?! \(out)/, { timeout: 180_000 });
  await expect(seals.getByRole('row').nth(1)).toContainText('(opened 2°)');
  await expect(seals.getByRole('row').nth(1)).toContainText(/gap \d/);
  await surface
    .locator('.simulation-viewport canvas')
    .screenshot({ path: test.info().outputPath('f98-seal-opened.png') });
});

// VS10b (docs/cad/vehicle-simulation.md V3, TS-2259): a shower on F98 in the browser: a nozzle into
// the slot in front of the lid on a 5° roll. Shut, nothing goes in; with the lid's seal left
// short (a 12 mm bulb under the 10 mm lid) the water goes in. The time slider steps the water.
test('spray the gap box and see where the water goes in (VS10b)', async ({ page }) => {
  test.skip(test.info().project.name !== 'desktop', 'desktop flow');
  test.setTimeout(300_000);
  const fixture = f98SealSimulation();
  const shower = showerStudy('shower');
  shower.shower = {
    ...shower.shower,
    rain: null,
    nozzles: [
      {
        id: 'front',
        name: 'Front slot',
        origin: [0, -121, 400],
        direction: [0, 0, -1],
        coneDeg: 0,
        speedMmPerS: 3000,
        flowLPerMin: 0.1,
      },
    ],
    slopeDeg: [0, -5],
    particlesPerS: 100,
    durationS: 3,
    stepS: 0.002,
    emitUntilS: 0.5,
  };
  await analysePlate(page, fixture.cad);
  const empty = await nativeArtifact(page);
  const made = empty.draft.content as SimulationDocument;
  const doc: SimulationDocument = {
    ...fixture.doc,
    source: { ...made.source, bodyId: 'box' },
    studies: [shower],
  };
  await importJson(page, 'shower.json', { ...empty, draft: { ...empty.draft, content: doc } });
  const surface = page.getByRole('region', { name: 'Structural analysis' });
  await expect(surface.getByText(/\(shower\): no rain and 1 nozzle/)).toBeVisible({
    timeout: 90_000,
  });
  const button = (name: string) => surface.getByRole('button', { name, exact: true });
  const state = surface.getByRole('status').filter({ hasText: /Level|Starting|Reference|Failed/ });
  const water = surface.getByLabel('Water', { exact: true });
  await button('Run study').click();
  await expect(state).toHaveText(/^Reference only/, { timeout: 180_000 });
  await expect(water).toContainText('50 particles: 0 went in');
  await expect(water).toContainText('Nothing went in.');
  const time = surface.getByLabel('Water frame', { exact: true });
  await time.fill('20');
  await expect(time.locator('xpath=..')).toContainText(/Water at 0\.\d+ s of 3\.00 s/);
  // Each kind of water named with its own colour, and no colour range to set (TS-2260).
  const legend = surface.getByLabel(/^Water \(.*\) legend$/);
  await expect(legend.getByRole('listitem')).toHaveCount(7);
  await expect(legend).toContainText('6 went in');
  await expect(surface.getByLabel('Colour range low', { exact: true })).toHaveCount(0);

  // A 12 mm bulb under the 10 mm lid is pressed 17 %, under its 30 % least: the seal leaks.
  const height = surface.getByLabel('Lid seal free height', { exact: true });
  await height.fill('12');
  await height.press('Enter');
  await button('Run study').click();
  await expect(state).toHaveText(/^Reference only(?! \(out)/, { timeout: 180_000 });
  await expect(water).toContainText('50 particles: 50 went in');
  await expect(water).toContainText('In through Lid seal.');
  await surface
    .locator('.simulation-viewport canvas')
    .screenshot({ path: test.info().outputPath('f98-shower.png') });
});

// VS4b (docs/cad/vehicle-simulation.md VS4, TS-2211): a wind tunnel past the plate in the
// browser: added without any load or constraint, its wind and cell set, run, and its drag, lift
// and side force read per level as a reference result.
test('add a wind tunnel past the part and read its coefficients (VS4b)', async ({ page }) => {
  test.skip(test.info().project.name !== 'desktop', 'desktop flow');
  test.skip(!process.env.FEM_MESHER_DIST, 'FEM_MESHER_DIST is not set');
  test.setTimeout(300_000);
  const surface = await analysePlate(page);
  const button = (name: string) => surface.getByRole('button', { name, exact: true });
  const set = async (label: string, value: string) => {
    const input = surface.getByLabel(label, { exact: true });
    await input.fill(value);
    await input.press('Enter');
    await expect(input).toHaveValue(value);
  };
  await button('Add wind tunnel').click();
  await expect(
    surface.getByText(/\(wind tunnel\): the air past the analysed bodies at 30/),
  ).toBeVisible();
  await set('Wind speed', '40');
  await set('Browser cell', '5');
  await set('Solver iteration limit', '400');
  await surface.getByLabel('Ground', { exact: true }).selectOption('fixed');
  await button('Run study').click();
  const state = surface
    .getByRole('status')
    .filter({ hasText: /Level|Starting|Verified|Reference|Failed/ });
  await expect(state).toHaveText(/^Reference only/, { timeout: 240_000 });
  const table = surface.locator('.simulation-levels').first();
  await expect(table.locator('th')).toContainText(['Cell mm', 'Cells', 'Cd', 'Cl', 'Cs']);
  const cd = Number(await table.locator('tbody tr').first().locator('td').nth(3).innerText());
  // The plate lies on the ground one cell thick: a drag pushing it downstream, not a value to
  // compare (the tunnel's numbers are checked on the sphere and the Ahmed body).
  expect(cd).toBeGreaterThan(0.3);
  await expect(surface.getByText('aero: wind-tunnel results are for reference')).toBeVisible();
  // VS4c (TS-2212): Cp on the plate, streamlines and the flow speed on a section.
  const field = surface.getByLabel('Result field', { exact: true });
  await expect(field.locator('option')).toHaveText(['Pressure coefficient Cp']);
  await expect(surface.getByLabel('Deformation scale', { exact: true })).toHaveCount(0);
  await expect(surface.getByLabel('Streamlines', { exact: true })).toBeChecked();
  await expect(surface.getByLabel('Flow colours')).toContainText(/\d+ streamlines/);
  await surface.getByLabel('Flow section axis', { exact: true }).selectOption('2');
  await surface.getByLabel('Flow section place', { exact: true }).fill('0.5');
  const canvas = surface.locator('.simulation-viewport canvas');
  await canvas.screenshot({ path: test.info().outputPath('wind-tunnel.png') });
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    surface.getByRole('button', { name: 'Export VTU', exact: true }).click(),
  ]);
  const vtu = Buffer.concat(await (await download.createReadStream()).toArray()).toString('utf8');
  expect(vtu).toContain('Name="Cp"');
  // VS4d (TS-2213): a sweep of two yaws, each a run of the study at that yaw; the study keeps 0°.
  const sweep = surface.getByRole('group', { name: 'Yaw sweep' });
  await sweep.getByLabel('Yaw angles', { exact: true }).fill('0, 10');
  await sweep.getByRole('button', { name: 'Run yaw sweep', exact: true }).click();
  const rows = sweep.getByRole('table', { name: 'Yaw sweep coefficients' }).locator('tbody tr');
  await expect(rows).toHaveCount(2, { timeout: 240_000 });
  await expect(sweep.getByRole('button', { name: 'Run yaw sweep', exact: true })).toBeVisible({
    timeout: 60_000,
  });
  const cs = await rows.locator('td:nth-child(4)').allInnerTexts();
  // The air from the left at 10° pushes the plate toward +y more than at 0°.
  expect(Number(cs[1])).toBeGreaterThan(Number(cs[0]));
  // Each row keeps its run's status and reasons (every wind tunnel is for reference).
  await expect(rows.locator('td:nth-child(5)')).toHaveText([/^reference/, /^reference/]);
  await expect(surface.getByLabel('Yaw', { exact: true })).toHaveValue('0');
  // An edit during a sweep stops it and clears the table: one table never mixes settings.
  await sweep.getByRole('button', { name: 'Run yaw sweep', exact: true }).click();
  await expect(sweep.getByRole('button', { name: 'Cancel sweep', exact: true })).toBeVisible();
  await set('Wind speed', '41');
  await expect(sweep.getByRole('button', { name: 'Run yaw sweep', exact: true })).toBeVisible();
  await expect(rows).toHaveCount(0);
});

// VS7c-2 (docs/cad/vehicle-simulation.md VS7, TS-2227): a frontal crash of the F22 panel in the
// browser: the crash preset's plasticity, the study added and set (no gravity, 60 ms, the
// accelerometer at the tail), run, and its measures, waveform charts and frames read; the frames
// play and a WebM video of the view is saved.
test('crash the panel into the wall and look at its waveform and frames (VS7c-2)', async ({
  page,
}) => {
  test.skip(test.info().project.name !== 'desktop', 'desktop flow');
  test.skip(!process.env.FEM_MESHER_DIST, 'FEM_MESHER_DIST is not set');
  test.setTimeout(600_000);
  const surface = await analysePlate(page, f22Split('open', false));
  await expect(surface.getByText('Click faces in the view to select them.')).toBeVisible({
    timeout: 90_000,
  });
  const button = (name: string) => surface.getByRole('button', { name, exact: true });
  const set = async (label: string, value: string) => {
    const input = surface.getByLabel(label, { exact: true });
    await input.fill(value);
    await input.press('Enter');
    await expect(input).toHaveValue(value);
  };
  await surface
    .getByLabel('Material preset', { exact: true })
    .selectOption({ label: 'Mild steel SPCC (crash)' });
  await expect(surface.getByLabel('Plasticity flow curve', { exact: true })).toHaveValue(
    '0:200, 0.02:265, 0.05:315, 0.1:360, 0.2:410, 0.4:465',
  );
  // A curve still being typed is applied by the save boundary before the version is read.
  const curve = surface.getByLabel('Plasticity flow curve', { exact: true });
  await curve.fill('0:210, 0.1:370, 0.4:470');
  await page.keyboard.press('Control+s');
  await expect
    .poll(async () => {
      const r = await nativeArtifact(page);
      const saved = r.versions.at(-1)?.content as SimulationDocument | undefined;
      return saved?.materials.find((m) => m.id === saved.materialId)?.plasticity?.stress;
    })
    .toEqual([210, 370, 470]);
  await set('panel-body thickness (mm)', '1.5');
  await set('Element size (mm)', '10');
  await button('Add frontal crash').click();
  await expect(
    surface.getByText(/\(crash test\): the analysed bodies’ shells into a full-width/),
  ).toBeVisible();
  // A crash has no mesh levels or iteration limit, and runs in the browser only.
  await expect(surface.getByLabel('Convergence mesh levels', { exact: true })).toHaveCount(0);
  await expect(surface.getByLabel('Speed', { exact: true })).toHaveValue('56');
  await surface.getByLabel('Gravity', { exact: true }).uncheck();
  await set('End time', '60');
  await set('Accelerometer x (mm)', '0');
  await set('Accelerometer y (mm)', '-30');
  await set('Accelerometer z (mm)', '0');
  // Two intrusions, the first renamed and removed: the row left shows its own name.
  await button('Add intrusion').click();
  await button('Add intrusion').click();
  await set('Intrusion 1 name', 'Toe pan');
  await button('Remove Toe pan').click();
  await expect(surface.getByLabel('Intrusion 1 name', { exact: true })).toHaveValue('Intrusion 2');
  await button('Remove Intrusion 2').click();
  await button('Add intrusion').click();
  await set('Intrusion 1: point x (mm)', '100');
  let doc = (await nativeArtifact(page)).draft.content as SimulationDocument;
  const crash = doc.studies.find((s) => s.kind === 'crash');
  expect(crash?.kind === 'crash' && crash.crash).toMatchObject({
    barrier: 'wall',
    speedKmh: 56,
    gravity: false,
    endTimeMs: 60,
    accelerometer: [0, -30, 0],
    intrusions: [{ name: 'Intrusion 1', point: [100, -30, 0], reference: [0, -30, 0] }],
  });
  // The pole and its line come with the pole barrier and go with the wall.
  await surface.getByLabel('Barrier', { exact: true }).selectOption('pole');
  await expect(surface.getByLabel('Pole diameter', { exact: true })).toHaveValue('254');
  await surface.getByLabel('Barrier', { exact: true }).selectOption('wall');
  await expect(surface.getByLabel('Pole diameter', { exact: true })).toHaveCount(0);
  await button('Run study').click();
  const state = surface
    .getByRole('status')
    .filter({ hasText: /Level|Starting|Verified|Reference|Failed/ });
  await expect(state).toContainText(/ms/, { timeout: 240_000 });
  await expect(state).toHaveText(/^Reference only/, { timeout: 480_000 });
  await expect(surface.getByText('crash: crash-test results are for reference')).toBeVisible();
  const table = surface.locator('.simulation-levels').first();
  await expect(table.locator('th')).toContainText(['Peak g', 'OLC g', 'Crush mm']);
  const result = surface.getByRole('group', { name: 'Crash result' });
  const measures = result.getByRole('table', { name: 'Crash measures' });
  await expect(measures).toContainText(/Peak deceleration[\d.]+ g CFC 60/);
  await expect(measures).toContainText(/OLC[\d.]+ g \(free flight to/);
  await expect(measures).toContainText(/Intrusion: Intrusion 1[\d.]+ mm largest/);
  await expect(
    result.getByRole('figure', { name: 'Deceleration at the accelerometer' }),
  ).toContainText('CFC 180');
  await expect(result.getByRole('figure', { name: 'Velocity along the travel' })).toBeVisible();
  // The frames at true size, the last shown first; the slider goes back to the start.
  await expect(surface.getByLabel('Deformation scale', { exact: true })).toHaveValue('auto');
  await expect(surface.getByText('(auto 1.000)')).toBeVisible();
  const frame = result.getByLabel('Crash frame', { exact: true });
  await expect(frame).toHaveValue('60');
  const field = surface.getByLabel('Result field', { exact: true });
  await expect(field).toHaveValue('frame-60');
  await frame.fill('20');
  await expect(field).toHaveValue('frame-20');
  const canvas = surface.locator('.simulation-viewport canvas');
  await canvas.screenshot({ path: test.info().outputPath('crash-frame-20.png') });
  await button('Play').click();
  await expect(field).toHaveValue('frame-60', { timeout: 30_000 });
  await expect(button('Play')).toBeVisible();
  await canvas.screenshot({ path: test.info().outputPath('crash-frame-60.png') });
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 60_000 }),
    button('Save video (WebM)').click(),
  ]);
  expect(download.suggestedFilename()).toBe('Frontal-crash-1.webm');
  const video = Buffer.concat(await (await download.createReadStream()).toArray());
  // A WebM (EBML) file with the frames in it.
  expect(video.subarray(0, 4).toString('hex')).toBe('1a45dfa3');
  expect(video.length).toBeGreaterThan(10_000);
  doc = (await nativeArtifact(page)).draft.content as SimulationDocument;
  expect(doc.studies.some((s) => s.kind === 'crash')).toBe(true);
});

// TS-2234 (ST-623, VS8b-2): a head impact on the F22 panel from the screen: its settings, the
// barrier switch, a run, its measures and chart, and the recorded HIC15.
test('strike the panel with the pedestrian headform and read its HIC15 (VS8b-2)', async ({
  page,
}) => {
  test.skip(test.info().project.name !== 'desktop', 'desktop flow');
  test.skip(!process.env.FEM_MESHER_DIST, 'FEM_MESHER_DIST is not set');
  test.setTimeout(600_000);
  const surface = await analysePlate(page, f22Split('open', false));
  await expect(surface.getByText('Click faces in the view to select them.')).toBeVisible({
    timeout: 90_000,
  });
  const button = (name: string) => surface.getByRole('button', { name, exact: true });
  const set = async (label: string, value: string) => {
    const input = surface.getByLabel(label, { exact: true });
    await input.fill(value);
    await input.press('Enter');
    await expect(input).toHaveValue(value);
  };
  await surface
    .getByLabel('Material preset', { exact: true })
    .selectOption({ label: 'Mild steel SPCC (crash)' });
  await set('panel-body thickness (mm)', '1');
  await set('Element size (mm)', '10');
  await button('Add head impact').click();
  await expect(surface.getByText(/\(head impact\): the adult headform into the/)).toBeVisible();
  // The headform's own settings; no gravity, accelerometer or intrusions.
  await expect(surface.getByLabel('Speed', { exact: true })).toHaveValue('40');
  await expect(surface.getByLabel('Head angle', { exact: true })).toHaveValue('65');
  await expect(surface.getByLabel('Gravity', { exact: true })).toHaveCount(0);
  await expect(surface.getByRole('button', { name: 'Add intrusion' })).toHaveCount(0);
  await surface.getByLabel('Headform', { exact: true }).selectOption('child');
  await expect(surface.getByLabel('Head angle', { exact: true })).toHaveValue('50');
  await surface.getByLabel('Headform', { exact: true }).selectOption('adult');
  await set('End time', '15');
  let doc = (await nativeArtifact(page)).draft.content as SimulationDocument;
  const study = doc.studies.find((s) => s.kind === 'crash');
  expect(study?.kind === 'crash' && study.crash).toMatchObject({
    barrier: 'head',
    speedKmh: 40,
    gravity: false,
    endTimeMs: 15,
    head: { headform: 'adult', angleDeg: 65 },
  });
  const head = study?.kind === 'crash' ? study.crash.head : null;
  expect(head?.holdBeyondMm).toBeGreaterThan(0);
  // Leaving the head impact drops its headform; coming back brings one.
  await surface.getByLabel('Barrier', { exact: true }).selectOption('wall');
  await expect(surface.getByLabel('Headform', { exact: true })).toHaveCount(0);
  doc = (await nativeArtifact(page)).draft.content as SimulationDocument;
  const wall = doc.studies.find((s) => s.kind === 'crash');
  expect(wall?.kind === 'crash' && wall.crash.head).toBeUndefined();
  await surface.getByLabel('Barrier', { exact: true }).selectOption('head');
  await expect(surface.getByLabel('Head angle', { exact: true })).toHaveValue('65');
  await button('Run study').click();
  const state = surface
    .getByRole('status')
    .filter({ hasText: /Level|Starting|Verified|Reference|Failed/ });
  await expect(state).toHaveText(/^Reference only/, { timeout: 480_000 });
  const table = surface.locator('.simulation-levels').first();
  await expect(table.locator('th')).toContainText(['HIC15', 'Peak g', 'Deflection mm']);
  const result = surface.getByRole('group', { name: 'Head impact result' });
  const measures = result.getByRole('table', { name: 'Head impact measures' });
  await expect(measures).toContainText(/HIC15[\d.e+]+ \([\d.]+ to [\d.]+ ms\)/);
  await expect(measures).toContainText(/Peak acceleration[\d.e+]+ g resultant, CFC 1000/);
  await expect(result.getByRole('figure', { name: 'Headform acceleration' })).toContainText(
    'CFC 1000',
  );
  await expect(result.getByRole('table', { name: 'Crash measures' })).toHaveCount(0);
  const frame = result.getByLabel('Crash frame', { exact: true });
  await frame.fill('20');
  await surface
    .locator('.simulation-viewport canvas')
    .screenshot({ path: test.info().outputPath('head-frame-20.png') });
  // Recorded, the run keeps the headform's metrics.
  await button('Record result').click();
  await expect
    .poll(async () => {
      const d = (await nativeArtifact(page)).draft.content as SimulationDocument;
      return d.runs?.find((r) => r.studyId === study?.id)?.levels[0]?.metrics.hic15 ?? 0;
    })
    .toBeGreaterThan(0);
});

// R3i-5 (docs/cad/r3-analysis.md A3, FE90): the plate without its hole solved as tet10 and then
// as a shell on its midsurface (5 mm thick, a side held, a pressure on the top): the shell's
// deflection is the solid's within tolerance; its top and bottom stresses and its VTU, opened
// again. A pinned support is offered beside the fixed one.
test('solve the plate as a shell on its midsurface beside the solid (FE90, R3i-5)', async ({
  page,
}) => {
  test.skip(test.info().project.name !== 'desktop', 'desktop flow');
  test.skip(!process.env.FEM_MESHER_DIST, 'FEM_MESHER_DIST is not set');
  test.setTimeout(600_000);
  const surface = await analysePlate(page, slab());
  const canvas = surface.locator('.simulation-viewport canvas');
  await expect(surface.getByText('Click faces in the view to select them.')).toBeVisible({
    timeout: 90_000,
  });
  const box = (await canvas.boundingBox())!;
  const at = (fx: number, fy: number) =>
    canvas.click({ position: { x: box.width * fx, y: box.height * fy } });
  const button = (name: string) => surface.getByRole('button', { name, exact: true });
  const set = async (label: string, value: string) => {
    const input = surface.getByLabel(label, { exact: true });
    await input.fill(value);
    await input.press('Enter');
    await expect(input).toHaveValue(value);
  };
  await expect(button('Add pinned support')).toBeDisabled();
  // A side of the plate held, a pressure on its 80 × 50 top.
  await at(0.455, 0.63);
  await button('Add fixed support').click();
  await at(0.4, 0.45);
  await button('Add pressure').click();
  await canvas.screenshot({ path: test.info().outputPath('shell-setup.png') });
  await set('Element size (mm)', '10');
  await set('Smallest element size (mm)', '2');
  await set('Convergence mesh levels', '1');
  await set('Solver iteration limit', '200000');
  const idealisation = surface.getByLabel('Idealisation', { exact: true });
  await expect(idealisation).toHaveValue('solid');
  const state = surface
    .getByRole('status')
    .filter({ hasText: /Level|Starting|Verified|Reference|Failed/ });
  const largest = async () =>
    Number(await surface.locator('.simulation-levels tbody tr td').nth(3).innerText());

  await button('Run study').click();
  await expect(state).toHaveText(/^(Verified|Reference only)/, { timeout: 480_000 });
  const solid = await largest();
  // A section on the solid result, which the shell's has no inside for.
  await surface.getByLabel('Section axis', { exact: true }).selectOption('0');
  await surface.getByLabel('Section place', { exact: true }).fill('0.2');

  await idealisation.selectOption('shell');
  await expect(surface.getByText(/^A shell is solved on the midsurface/)).toBeVisible();
  await button('Run study').click();
  await expect(state).toHaveText(/^(Verified|Reference only)/, { timeout: 480_000 });
  await expect(surface.getByLabel('Shell midsurface', { exact: true })).toContainText(
    /^Solved as a shell on the midsurface: 5\.0+ mm thick, \d+ triangles\./,
  );
  const shell = await largest();
  expect(Math.abs(shell / solid - 1)).toBeLessThan(0.1);
  // R3j-5a: a shell is solved on the Host too, as 15-node wedges over the wall.
  await expect(surface.getByLabel('What a Host run sends', { exact: true })).toContainText(
    'A shell goes as 15-node wedges over its wall',
  );
  await button('Run on Reference Host (CalculiX)').click();
  await expect(state).toHaveText(/^(Verified|Reference only)/, { timeout: 480_000 });
  const onHost = await largest();
  expect(Math.abs(onHost / shell - 1)).toBeLessThan(0.05);
  const field = surface.getByLabel('Result field', { exact: true });
  await expect(field.locator('option')).toHaveText([
    'von Mises stress (MPa)',
    'von Mises stress, top (MPa)',
    'von Mises stress, bottom (MPa)',
    'Displacement (mm)',
  ]);
  // A midsurface has no inside to cut: the section chosen on the solid is not applied, and the
  // whole midsurface is shown (shell-top.png).
  await expect(surface.getByLabel('Section axis', { exact: true })).toHaveCount(0);
  await expect(surface.getByLabel('Section place', { exact: true })).toHaveCount(0);
  await field.selectOption('von-mises-top');
  await expect(surface.getByLabel('von Mises stress, top legend', { exact: true })).toBeVisible();
  await canvas.screenshot({ path: test.info().outputPath('shell-top.png') });
  await field.selectOption('von-mises-bottom');
  await canvas.screenshot({ path: test.info().outputPath('shell-bottom.png') });

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    button('Export VTU').click(),
  ]);
  const vtu = Buffer.concat(await (await download.createReadStream()).toArray()).toString('utf8');
  expect(vtu).toContain('Name="Thickness (mm)"');
  expect(vtu).toContain('Name="von Mises top (MPa)"');
  await surface.getByLabel('Open VTU', { exact: true }).setInputFiles({
    name: 'shell.vtu',
    mimeType: 'application/xml',
    buffer: Buffer.from(vtu),
  });
  await expect(surface.getByText('Opened shell.vtu (display only).')).toBeVisible();
  await expect(field.locator('option')).toContainText(['von Mises top (MPa)']);
  await canvas.screenshot({ path: test.info().outputPath('shell-opened-vtu.png') });
  await button('Close VTU').click();

  // The idealisation is kept with the study.
  const doc = (await nativeArtifact(page)).draft.content as SimulationDocument;
  expect(doc.studies[0]).toMatchObject({ kind: 'linear-static', idealisation: 'shell' });
});

// R3j-1 (docs/cad/r3-analysis.md A4, FE100): the bonnet's 1 mm rims cannot be clicked in the view;
// picking its skin offers them, and the hinge-line and latch rims become a pinned support
// (TS-1397, ST-207#2).
test('pick the bonnet skin and pin its long rims from the rim list (FE100, R3j-1)', async ({
  page,
}) => {
  test.skip(test.info().project.name !== 'desktop', 'desktop flow');
  const surface = await analysePlate(page, sportsCarBonnet());
  const canvas = surface.locator('.simulation-viewport canvas');
  await expect(surface.getByText('Click faces in the view to select them.')).toBeVisible({
    timeout: 90_000,
  });
  const rims = surface.getByRole('group', { name: 'Rim faces' });
  await expect(rims).toHaveCount(0);
  const box = (await canvas.boundingBox())!;
  await canvas.click({ position: { x: box.width / 2, y: box.height / 2 } });
  await expect(surface.getByText('1 face selected.')).toBeVisible();
  const offered = rims.getByRole('button', { name: /^Add rim / });
  await expect(offered).toHaveCount(4);
  // Each rim is 1 mm wide; the hinge line and the latch are the two across the bonnet (1300 mm
  // wide, the longest), the sides run along it.
  const names = await offered.allInnerTexts();
  const sizes = names.map((n) => {
    const m = /^Add rim (\d+) \(([\d.]+) × ([\d.]+) mm\)$/.exec(n);
    expect(m, n).not.toBeNull();
    return { name: n, length: Number(m![2]), width: Number(m![3]) };
  });
  for (const r of sizes) expect(r.width).toBeCloseTo(1, 1);
  const across = [...sizes].sort((a, b) => b.length - a.length).slice(0, 2);
  for (const r of across) expect(r.length).toBeGreaterThan(1290);
  for (const r of across) await rims.getByRole('button', { name: r.name, exact: true }).click();
  await expect(surface.getByText('3 faces selected.')).toBeVisible();
  await canvas.screenshot({ path: test.info().outputPath('bonnet-rims.png') });
  await rims.getByRole('button', { name: 'Keep only rim faces', exact: true }).click();
  await expect(surface.getByText('2 faces selected.')).toBeVisible();
  await surface.getByRole('button', { name: 'Add pinned support', exact: true }).click();
  const doc = (await nativeArtifact(page)).draft.content as SimulationDocument;
  expect(doc.constraints).toHaveLength(1);
  expect(doc.constraints[0]).toMatchObject({ kind: 'pinned' });
  expect((doc.constraints[0] as { targets: unknown[] }).targets).toHaveLength(2);
});

/** Two 100 × 20 × 20 mm bars end to end, `left` and `right`, each its own body. */
function twoBars(
  colors: [string, string] = ['#9aa4b1', '#9aa4b1'],
  variable = false,
  spacing = 100,
): CadDocument {
  const bar = (id: string, x: number, color: string) => ({
    profile: {
      id: `${id}-profile`,
      name: `${id} outline`,
      plane: { origin: position(x, 0, 0), orientation: identityQuaternion() },
      shape: {
        type: 'rectangle' as const,
        width: variable && id === 'right' ? { parameterId: 'span' } : mm(100),
        height: mm(20),
      },
    },
    feature: {
      id: `${id}-extrude`,
      name: id,
      type: 'extrude' as const,
      inputFeatureIds: [] as [],
      args: { profileId: `${id}-profile`, distance: mm(20), direction: 1 as const },
    },
    body: {
      id,
      name: id,
      sourceFeatureId: `${id}-extrude`,
      placementFeatureId: `${id}-placement`,
      appearance: { color, opacity: 1 },
    },
  });
  const [l, r] = [bar('left', 0, colors[0]), bar('right', spacing, colors[1])];
  return applyCadOperation(f01Empty(), {
    type: 'insertFeatures',
    parameters: variable ? [{ id: 'span', name: 'Span', type: 'length', value: 100 }] : [],
    profiles: [l.profile, r.profile],
    features: [l.feature, r.feature],
    bodies: [l.body, r.body],
  });
}

// R3j-6a (docs/cad/r3-analysis.md A4, FE100): the version's other body is listed; ticked, it is
// analysed with its own idealisation and material, and its faces are picked like the source
// body's (TS-1465, ST-236#2).
test('analyse a second body with the first and pick a face on it (FE100, R3j-6a)', async ({
  page,
}) => {
  test.skip(test.info().project.name !== 'desktop', 'desktop flow');
  const surface = await analysePlate(page, twoBars());
  await expect(surface.getByText('Click faces in the view to select them.')).toBeVisible({
    timeout: 90_000,
  });
  const bodies = surface.getByRole('list', { name: 'Bodies' });
  await expect(bodies.getByRole('listitem')).toHaveCount(2);
  const canvas = surface.locator('.simulation-viewport canvas');
  const box = (await canvas.boundingBox())!;
  const right = { x: box.width * 0.6, y: box.height * 0.53 };
  // Not analysed yet: the right bar is drawn faint and its faces are not picked.
  await canvas.click({ position: right });
  await expect(surface.getByText('Click faces in the view to select them.')).toBeVisible();
  await bodies.getByLabel('Analyse right', { exact: true }).check();
  await bodies.getByLabel('right idealisation', { exact: true }).selectOption('shell');
  await bodies
    .getByLabel('right material', { exact: true })
    .selectOption({ label: 'Aluminium 6061-T6 (preset)' });
  await canvas.click({ position: right });
  await expect(surface.getByText('1 face selected.')).toBeVisible();
  await canvas.screenshot({ path: test.info().outputPath('two-bodies.png') });
  await surface.getByRole('button', { name: 'Add fixed support', exact: true }).click();
  let doc = (await nativeArtifact(page)).draft.content as SimulationDocument;
  expect(doc.bodies).toEqual([
    { bodyId: 'right', materialId: expect.any(String), idealisation: 'shell' },
  ]);
  expect(doc.materials.find((m) => m.id === doc.bodies![0]!.materialId)?.name).toMatch(/^Alumin/);
  expect((doc.constraints[0] as { targets: { body?: string }[] }).targets).toEqual([
    expect.objectContaining({ body: 'right' }),
  ]);
  // A body with a support on it is not dropped; once the support goes, it is.
  await bodies.getByLabel('Analyse right', { exact: true }).click();
  await expect(surface.getByRole('alert')).toContainText('is on right: remove it first');
  await expect(bodies.getByLabel('Analyse right', { exact: true })).toBeChecked();
  await surface.getByRole('button', { name: 'Remove', exact: true }).first().click();
  await bodies.getByLabel('Analyse right', { exact: true }).uncheck();
  doc = (await nativeArtifact(page)).draft.content as SimulationDocument;
  expect(doc.bodies).toBeUndefined();
});

/** Pixels of the analysis view whose red (0), green (1) or blue (2) channel stands out. */
async function viewHuePixels(page: Page, channel: 0 | 1 | 2, checkEdges = false) {
  const { count, edge } = await viewportPixels(
    page.locator('.simulation-viewport canvas').first(),
    channel,
  );
  return checkEdges && edge === 0 ? -1 : count;
}

// CR0c (docs/cad/car-design.md S6/E8): the bodies are drawn in their CAD colours (their paint)
// while the analysis is set up, the body not analysed faint; the analysed body keeps its paint
// until a result's colour map is drawn on it (TS-1474, ST-242).
for (const pair of [false, true]) {
  test('viewport baseline ' + (pair ? 'separated bodies' : 'thin plate'), async ({ page }) => {
    test.skip(!process.env.CAD_VIEW_CHECK || !process.env.CAD_OCCT_DIST, 'needs local OCCT');
    const cad = pair ? twoBars(['#d01c1c', '#1c3cd0'], false, 160) : slab();
    if (!pair) cad.bodies[0]!.appearance = { color: '#d01c1c', opacity: 1 };
    const surface = await analysePlate(page, cad);
    await expect(surface.getByText('Click faces in the view to select them.')).toBeVisible({
      timeout: 90000,
    });
    if (pair) await surface.getByLabel('Analyse right', { exact: true }).check();
    const canvas = surface.locator('.simulation-viewport canvas').first();
    await canvas.scrollIntoViewIfNeeded();
    const mobile = page.viewportSize()!.width < 760;
    const minimum = pair ? (mobile ? [800, 1500] : [2400, 4300]) : [mobile ? 9000 : 25000];
    await expect.poll(() => viewHuePixels(page, 0)).toBeGreaterThan(minimum[0]!);
    if (pair) await expect.poll(() => viewHuePixels(page, 2)).toBeGreaterThan(minimum[1]!);
    async function measure() {
      const red = await viewHuePixels(page, 0, true),
        blue = pair ? await viewHuePixels(page, 2, true) : undefined;
      return { red, blue, box: await canvas.boundingBox(), viewport: page.viewportSize() };
    }
    const initial = await measure();
    expect(initial.red).toBeGreaterThan(minimum[0]!);
    if (pair) expect(initial.blue!).toBeGreaterThan(minimum[1]!);
    await page.screenshot({ path: test.info().outputPath('model.png') });
    await page.evaluate(() =>
      Object.defineProperty(Element.prototype, 'requestFullscreen', {
        configurable: true,
        value: undefined,
      }),
    );
    const toggle = surface.getByRole('button', { name: '全画面', exact: true });
    await toggle.click();
    await expect(surface.locator('[data-expanded=true]')).toBeVisible();
    await expect
      .poll(async () => (await canvas.boundingBox())!.height)
      .toBeGreaterThan(page.viewportSize()!.height * 0.9);
    await page.waitForTimeout(400);
    const expanded = await measure();
    expect(expanded.red).toBeGreaterThan(minimum[0]!);
    if (pair) expect(expanded.blue!).toBeGreaterThan(minimum[1]!);
    await page.screenshot({ path: test.info().outputPath('expanded.png') });
    await page.keyboard.press('Escape');
    await expect(toggle).toBeFocused();
    await expect
      .poll(async () => (await canvas.boundingBox())!.height)
      .toBeCloseTo(initial.box!.height, 0);
    await expect.poll(() => viewHuePixels(page, 0, true)).toBeGreaterThan(minimum[0]!);
    if (pair) await expect.poll(() => viewHuePixels(page, 2, true)).toBeGreaterThan(minimum[1]!);
    const restored = await measure();
    const { writeFile } = await import('node:fs/promises');
    await writeFile(
      test.info().outputPath('pixels.json'),
      JSON.stringify({ initial, expanded, restored, minimum }),
    );
  });
}

test('draw the bodies in their CAD paint while setting up the analysis (CR0c)', async ({
  page,
}) => {
  test.skip(test.info().project.name !== 'desktop', 'desktop flow');
  const surface = await analysePlate(page, twoBars(['#d01c1c', '#1c3cd0']));
  await expect(surface.getByText('Click faces in the view to select them.')).toBeVisible({
    timeout: 90_000,
  });
  // The analysed left bar in red; the right one, not analysed, faint (no full blue).
  await expect.poll(() => viewHuePixels(page, 0)).toBeGreaterThan(500);
  const faint = await viewHuePixels(page, 2);
  // Ticked, it is drawn in its full paint.
  await surface
    .getByRole('list', { name: 'Bodies' })
    .getByLabel('Analyse right', { exact: true })
    .check();
  await expect.poll(() => viewHuePixels(page, 2)).toBeGreaterThan(faint + 500);
  await surface
    .locator('.simulation-viewport canvas')
    .screenshot({ path: test.info().outputPath('cr0c-paint.png') });
});

// R3j-6b (docs/cad/r3-analysis.md A4-U2, FE100): where the two bars touch is offered as a bond;
// it is looked at, taken, its tolerance edited and removed through the Host’s history (TS-1466,
// ST-237#1).
test('find where two bodies touch and take the bond (FE100, R3j-6b)', async ({ page }) => {
  const surface = await analysePlate(page, twoBars());
  await expect(surface.getByText('Click faces in the view to select them.')).toBeVisible({
    timeout: 90_000,
  });
  await expect(surface.getByRole('group', { name: 'Bonds' })).toHaveCount(0);
  await surface.getByLabel('Analyse right', { exact: true }).check();
  const bonds = surface.getByRole('group', { name: 'Bonds' });
  await bonds.getByRole('button', { name: 'Find bond candidates', exact: true }).click();
  await expect(
    bonds.getByText('1 candidate within 0.5 mm, measured on the exact surfaces.'),
  ).toBeVisible();
  const candidate = bonds.getByRole('list', { name: 'Bond candidates' }).getByRole('listitem');
  await expect(candidate).toHaveCount(1);
  await expect(candidate).toContainText('1 face of left follow 1 of right; gap 0 mm, 400 mm²');
  await candidate.getByRole('button', { name: 'Show', exact: true }).click();
  await surface
    .locator('.simulation-viewport canvas')
    .screenshot({ path: test.info().outputPath('bond-candidate.png') });
  await candidate.getByRole('button', { name: 'Take', exact: true }).click();
  await expect(candidate).toContainText('(taken)');
  let doc = (await nativeArtifact(page)).draft.content as SimulationDocument;
  expect(doc.bonds).toHaveLength(1);
  expect(doc.bonds![0]).toMatchObject({ name: 'left to right', tolerance: 0.5 });
  expect(doc.bonds![0]!.follower).toEqual([
    expect.not.objectContaining({ body: expect.anything() }),
  ]);
  expect(doc.bonds![0]!.on).toEqual([expect.objectContaining({ body: 'right' })]);
  // A bonded body is not dropped while the bond is there.
  await surface.getByLabel('Analyse right', { exact: true }).click();
  await expect(surface.getByRole('alert')).toContainText('is on right: remove it first');
  const taken = bonds.getByRole('list', { name: 'Bonds taken' });
  const tol = taken.getByLabel('left to right tolerance (mm)', { exact: true });
  await tol.fill('0.2');
  await tol.press('Enter');
  doc = (await nativeArtifact(page)).draft.content as SimulationDocument;
  expect(doc.bonds![0]!.tolerance).toBe(0.2);
  await taken.getByRole('button', { name: 'Remove', exact: true }).click();
  doc = (await nativeArtifact(page)).draft.content as SimulationDocument;
  expect(doc.bonds).toBeUndefined();
  await expect(candidate).not.toContainText('(taken)');
});

// R3j-6c (docs/cad/r3-analysis.md A4, FE100): a bonded run of the two bars shows every body
// together and each on its own, exports one VTU per body and says how each was solved (TS-1468,
// ST-238#2).
test('solve two bonded bodies and look at each body’s result (FE100, R3j-6c)', async ({ page }) => {
  test.setTimeout(600_000);
  const surface = await analysePlate(page, twoBars());
  await expect(surface.getByText('Click faces in the view to select them.')).toBeVisible({
    timeout: 90_000,
  });
  const button = (name: string) => surface.getByRole('button', { name, exact: true });
  const set = async (label: string, value: string) => {
    const input = surface.getByLabel(label, { exact: true });
    await input.fill(value);
    await input.press('Enter');
    await expect(input).toHaveValue(value);
  };
  await surface.getByLabel('Analyse right', { exact: true }).check();
  await button('Find bond candidates').click();
  await button('Take').click();
  const canvas = surface.locator('.simulation-viewport canvas');
  const box = (await canvas.boundingBox())!;
  const at = (fx: number, fy: number) =>
    canvas.click({ position: { x: box.width * fx, y: box.height * fy } });
  // The left bar's top is held, the right bar's top is pushed.
  await at(0.44, 0.415);
  await expect(surface.getByText('1 face selected.')).toBeVisible();
  await button('Add fixed support').click();
  await at(0.6, 0.53);
  await expect(surface.getByText('1 face selected.')).toBeVisible();
  await button('Add force').click();
  await set('Element size (mm)', '10');
  await set('Smallest element size (mm)', '2');
  await set('Convergence mesh levels', '2');
  await button('Run study').click();
  const state = surface
    .getByRole('status')
    .filter({ hasText: /Level|Starting|Verified|Reference|Failed/ });
  await expect(state).toHaveText(/^(Verified|Reference only)/, { timeout: 480_000 });
  const body = surface.getByLabel('Result body', { exact: true });
  await expect(body).toHaveValue('');
  await expect(body.locator('option')).toHaveText(['All bodies', 'left (solid)', 'right (solid)']);
  await expect(surface.getByRole('list', { name: 'Bodies' })).toContainText('solved as solid');
  const fields = surface.getByLabel('Result field', { exact: true }).locator('option');
  // Both bodies are solids: every solid field is shown over both.
  await expect(fields).toHaveText([
    'von Mises stress (MPa)',
    'Max principal stress (MPa)',
    'Min principal stress (MPa)',
    'Displacement (mm)',
  ]);
  await canvas.screenshot({ path: test.info().outputPath('bonded-all.png') });
  await body.selectOption({ label: 'right (solid)' });
  await expect(fields).toHaveCount(4);
  await canvas.screenshot({ path: test.info().outputPath('bonded-right.png') });
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    button('Export VTU').click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/-right\.vtu$/);
});

// CR5b (docs/cad/car-design.md, CR5の分け方): the CAD version's spot weld row is offered in the
// analysis; taken, its radius edited through the Host's history, it joins the bars in the run,
// whose mapping check counts the welds and the nodes they tie (TS-1564, ST-268#5).
test('take the CAD spot weld row into the analysis and run with it (CR5b)', async ({ page }) => {
  test.skip(test.info().project.name !== 'desktop', 'desktop flow');
  test.skip(!process.env.FEM_MESHER_DIST, 'FEM_MESHER_DIST is not set');
  test.setTimeout(600_000);
  // The bars' touching ends (20 × 20 at x = 100): a 20 mm row, 10 apart and 5 from the ends.
  const end = (bar: 'left' | 'right', side: string) =>
    faceRef(`${bar}-placement`, [side], [100, 10, 10], 400);
  const welded = applyCadOperation(twoBars(), {
    type: 'setSpotWeld',
    weld: {
      id: 'bar-welds',
      name: 'Bar welds',
      flanges: [
        { bodyId: 'right', face: end('right', 'side:-u') },
        { bodyId: 'left', face: end('left', 'side:+u') },
      ],
      pitchMm: 10,
      endDistanceMm: 5,
      maxGapMm: 2.1,
    },
  });
  const surface = await analysePlate(page, welded);
  await expect(surface.getByText('Click faces in the view to select them.')).toBeVisible({
    timeout: 90_000,
  });
  const button = (name: string) => surface.getByRole('button', { name, exact: true });
  const set = async (label: string, value: string) => {
    const input = surface.getByLabel(label, { exact: true });
    await input.fill(value);
    await input.press('Enter');
    await expect(input).toHaveValue(value);
  };
  const welds = surface.getByRole('group', { name: 'Spot welds' });
  const row = welds.getByRole('list', { name: 'Spot weld rows' }).getByRole('listitem');
  // The right bar is not analysed yet: the row is listed, not takeable.
  await expect(row).toContainText('2 points from right to left');
  await expect(row).toContainText('cannot be taken: body right is not analysed');
  await surface.getByLabel('Analyse right', { exact: true }).check();
  await expect(row).not.toContainText('cannot be taken');
  await row.getByRole('button', { name: 'Show', exact: true }).click();
  await row.getByRole('button', { name: 'Take', exact: true }).click();
  await expect(row).toContainText('(taken)');
  let doc = (await nativeArtifact(page)).draft.content as SimulationDocument;
  expect(doc.spotWelds).toMatchObject([
    { name: 'Bar welds', weldId: 'bar-welds', radiusMm: 3, tolerance: 2.1 },
  ]);
  expect(doc.spotWelds![0]!.follower).toEqual([expect.objectContaining({ body: 'right' })]);
  await set('Bar welds radius (mm)', '4');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(surface.getByLabel('Bar welds radius (mm)', { exact: true })).toHaveValue('3');
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(surface.getByLabel('Bar welds radius (mm)', { exact: true })).toHaveValue('4');
  // Held at the left bar's top, the right bar's top pushed, as the bonded bars are.
  const canvas = surface.locator('.simulation-viewport canvas');
  const box = (await canvas.boundingBox())!;
  const at = (fx: number, fy: number) =>
    canvas.click({ position: { x: box.width * fx, y: box.height * fy } });
  await at(0.44, 0.415);
  await expect(surface.getByText('1 face selected.')).toBeVisible();
  await button('Add fixed support').click();
  await at(0.6, 0.53);
  await expect(surface.getByText('1 face selected.')).toBeVisible();
  await button('Add force').click();
  await set('Element size (mm)', '10');
  await set('Smallest element size (mm)', '2');
  await set('Convergence mesh levels', '1');
  await button('Run study').click();
  const state = surface
    .getByRole('status')
    .filter({ hasText: /Level|Starting|Verified|Reference|Failed/ });
  await expect(state).toHaveText(/^(Verified|Reference only|Failed)/, { timeout: 480_000 });
  const run = await surface.getByRole('group', { name: 'Run', exact: true }).innerText();
  expect(run).not.toMatch(/^Failed/m);
  await button('Record result').click();
  await expect
    .poll(
      async () =>
        ((await nativeArtifact(page)).draft.content as SimulationDocument).runs?.length ?? 0,
    )
    .toBe(1);
  doc = (await nativeArtifact(page)).draft.content as SimulationDocument;
  const mapping = doc.runs![0]!.checks.find((c) => c.name === 'mapping')!;
  expect(mapping.detail).toMatch(/Bar welds: 2 welds tie \d+ nodes/);
  await canvas.screenshot({ path: test.info().outputPath('cr5b-welds.png') });
  // Removed, the row is offered again.
  await welds
    .getByRole('list', { name: 'Spot welds taken' })
    .getByRole('button', { name: 'Remove', exact: true })
    .click();
  await expect(row).not.toContainText('(taken)');
  doc = (await nativeArtifact(page)).draft.content as SimulationDocument;
  expect(doc.spotWelds).toBeUndefined();
});

// CR5e (docs/cad/car-design.md, CR5の分け方): a CAD sheet is analysed as a shell on itself; the
// analysis starts it at 1 mm and its thickness is edited through the Host's history (TS-1574,
// ST-269#4).
test('analyse a CAD sheet as a shell and edit its thickness (CR5e)', async ({ page }) => {
  test.skip(test.info().project.name !== 'desktop', 'desktop flow');
  const surface = await analysePlate(page, f22Split('open', false));
  await expect(surface.getByText('Click faces in the view to select them.')).toBeVisible({
    timeout: 90_000,
  });
  const bodies = surface.getByRole('list', { name: 'Bodies' });
  await expect(bodies).toContainText('Sheet, a shell on itself');
  const field = surface.getByLabel('panel-body thickness (mm)', { exact: true });
  await expect(field).toHaveValue('1');
  await field.fill('0.8');
  await field.press('Enter');
  await expect(field).toHaveValue('0.8');
  let doc = (await nativeArtifact(page)).draft.content as SimulationDocument;
  expect(doc.sheets).toEqual([{ bodyId: 'panel-body', thicknessMm: 0.8 }]);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(field).toHaveValue('1');
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(field).toHaveValue('0.8');
  // A thickness over 100 mm is refused: the field goes back to the stored value.
  await field.fill('120');
  await field.press('Enter');
  await expect(field).toHaveValue('0.8');
  doc = (await nativeArtifact(page)).draft.content as SimulationDocument;
  expect(doc.sheets).toEqual([{ bodyId: 'panel-body', thicknessMm: 0.8 }]);
});

// R3j-6d (docs/cad/r3-analysis.md FX9, FE100): the sports car body of five plates and four solid
// mounts. Every body is analysed, the mounts as solids; the ten bonds the shape offers are taken;
// the mounts are held and the roof pressed by 1 kPa; the static study is solved on the reference
// Host and its result read per body (TS-1470, ST-239#2).
test('analyse the sports car body on the reference Host (FE100, R3j-6d)', async ({ page }) => {
  test.skip(test.info().project.name !== 'desktop', 'desktop flow');
  test.skip(
    !/Version \d/.test(`${spawnSync('ccx', ['-v'], { encoding: 'utf8' }).stdout ?? ''}`),
    'CalculiX (ccx) is not installed',
  );
  test.setTimeout(900_000);
  const surface = await analysePlate(page, sportsCarBody());
  await expect(surface.getByText('Click faces in the view to select them.')).toBeVisible({
    timeout: 90_000,
  });
  const button = (name: string) => surface.getByRole('button', { name, exact: true });
  const set = async (label: string, value: string) => {
    const input = surface.getByLabel(label, { exact: true });
    await input.fill(value);
    await input.press('Enter');
    await expect(input).toHaveValue(value);
  };
  const bodies = surface.getByRole('list', { name: 'Bodies' });
  for (const n of ['Bonnet', 'Floor', 'Left fender', 'Right fender'])
    await bodies.getByLabel(`Analyse ${n}`, { exact: true }).check();
  for (const n of [
    'Rear left mount',
    'Rear right mount',
    'Front left mount',
    'Front right mount',
  ]) {
    await bodies.getByLabel(`Analyse ${n}`, { exact: true }).check();
    await bodies.getByLabel(`${n} idealisation`, { exact: true }).selectOption('solid');
  }
  await button('Find bond candidates').click();
  const candidates = surface.getByRole('list', { name: 'Bond candidates' }).getByRole('listitem');
  await expect(candidates).toHaveCount(10);
  for (let i = 0; i < 10; i++)
    await candidates.nth(i).getByRole('button', { name: 'Take' }).click();
  await expect(
    surface.getByRole('list', { name: 'Bonds taken' }).getByRole('listitem'),
  ).toHaveCount(10);
  const canvas = surface.locator('.simulation-viewport canvas');
  const box = (await canvas.boundingBox())!;
  const at = (fx: number, fy: number) =>
    canvas.click({ position: { x: box.width * fx, y: box.height * fy } });
  // The four mounts' tops, held; then the roof.
  for (const [fx, fy] of [
    [0.332, 0.428],
    [0.444, 0.297],
    [0.677, 0.458],
    [0.592, 0.686],
  ] as const)
    await at(fx, fy);
  await expect(surface.getByText('4 faces selected.')).toBeVisible();
  await button('Add fixed support').click();
  await at(0.48, 0.47);
  await expect(surface.getByText('1 face selected.')).toBeVisible();
  await button('Add pressure').click();
  await set('Pressure 1 pressure (MPa)', '0.001');
  let doc = (await nativeArtifact(page)).draft.content as SimulationDocument;
  expect(
    new Set((doc.constraints[0] as { targets: { body?: string }[] }).targets.map((t) => t.body)),
  ).toEqual(
    new Set(['mount-rear-left', 'mount-rear-right', 'mount-front-left', 'mount-front-right']),
  );
  expect((doc.loads[0] as { targets: { body?: string }[] }).targets[0]!.body).toBeUndefined();
  await surface.getByLabel('Idealisation', { exact: true }).selectOption('shell');
  await set('Element size (mm)', '50');
  await set('Smallest element size (mm)', '10');
  await set('Convergence mesh levels', '1');
  await button('Run on Reference Host (CalculiX)').click();
  const state = surface
    .getByRole('status')
    .filter({ hasText: /Level|Starting|Verified|Reference|Failed|solving/ });
  await expect(state).toHaveText(/^(Verified|Reference only)/, { timeout: 600_000 });
  const body = surface.getByLabel('Result body', { exact: true });
  await expect(body.locator('option')).toHaveCount(10);
  await expect(body.locator('option', { hasText: 'Roof (shell, 1 mm)' })).toHaveCount(1);
  await expect(body.locator('option', { hasText: 'Bonnet (shell, 0.8 mm)' })).toHaveCount(1);
  await expect(body.locator('option', { hasText: 'Rear left mount (solid)' })).toHaveCount(1);
  await canvas.screenshot({ path: test.info().outputPath('fx9-host-all.png') });
  await body.selectOption({ label: 'Roof (shell, 1 mm)' });
  await canvas.screenshot({ path: test.info().outputPath('fx9-host-roof.png') });
  await expect(bodies).toContainText('solved as shell, 1.5 mm');
  doc = (await nativeArtifact(page)).draft.content as SimulationDocument;
  expect(doc.bonds).toHaveLength(10);
});

// R3h-2 (docs/cad/r3-analysis.md A2, FE80): a thermal study from a held temperature and a
// convection on picked faces, its temperature colour map, the heat flux and a VTU.
test('hold a face hot, cool another and look at the temperature (FE80, R3h-2)', async ({
  page,
}) => {
  test.skip(test.info().project.name !== 'desktop', 'desktop flow');
  test.skip(!process.env.FEM_MESHER_DIST, 'FEM_MESHER_DIST is not set');
  test.setTimeout(600_000);
  const surface = await analysePlate(page);
  const canvas = surface.locator('.simulation-viewport canvas');
  await expect(surface.getByText('Click faces in the view to select them.')).toBeVisible({
    timeout: 90_000,
  });
  const box = (await canvas.boundingBox())!;
  const at = (fx: number, fy: number) =>
    canvas.click({ position: { x: box.width * fx, y: box.height * fy } });
  const button = (name: string) => surface.getByRole('button', { name, exact: true });
  const set = async (label: string, value: string) => {
    const input = surface.getByLabel(label, { exact: true });
    await input.fill(value);
    await input.press('Enter');
    await expect(input).toHaveValue(value);
  };
  await expect(button('Add thermal study')).toBeDisabled();
  await expect(surface.getByLabel('Thermal conductivity (W/(m·K))', { exact: true })).toHaveValue(
    '50',
  );
  await at(0.4, 0.45);
  await button('Add temperature').click();
  await set('Temperature 1 temperature (K)', '400');
  await at(0.455, 0.63);
  await button('Add convection').click();
  await set('Convection 1 film coefficient (kW/(m²·K))', '0.1');
  await set('Convection 1 ambient temperature (K)', '300');
  // Thermal items alone make no static study.
  await expect(surface.getByText('A study is made once there is a load')).toBeVisible();
  await set('Element size (mm)', '20');
  await set('Smallest element size (mm)', '4');
  await button('Add thermal study').click();
  await expect(
    surface.getByText(/\(steady heat conduction\): 1 temperature, 1 heat/),
  ).toBeVisible();
  await expect(surface.getByRole('button', { name: /^Run on / })).toHaveCount(0);

  await button('Run study').click();
  const state = surface
    .getByRole('status')
    .filter({ hasText: /Level|Starting|Verified|Reference|Failed/ });
  await expect(state).toHaveText(/^(Verified|Reference only)/, { timeout: 480_000 });
  const head = surface.locator('.simulation-levels').first().locator('th');
  await expect(head).toContainText(['Max T K', 'Max |q| kW/m²']);
  const maxT = Number(
    await surface.locator('.simulation-levels tbody tr').last().locator('td').nth(3).innerText(),
  );
  expect(maxT).toBeCloseTo(400, 6);
  await expect(surface.getByLabel('Temperature legend', { exact: true })).toBeVisible();
  await canvas.screenshot({ path: test.info().outputPath('temperature.png') });
  await surface.getByLabel('Result field', { exact: true }).selectOption('heat-flux');
  await expect(surface.getByLabel('Heat flux legend', { exact: true })).toBeVisible();
  await canvas.screenshot({ path: test.info().outputPath('heat-flux.png') });

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    button('Export VTU').click(),
  ]);
  const vtu = Buffer.concat(await (await download.createReadStream()).toArray()).toString('utf8');
  expect(vtu).toContain('Name="Temperature (K)"');
  expect(vtu).toContain('Name="Heat flux (kW per m²)"');
});

// VS11d-2 (docs/cad/vehicle-simulation.md, VS11; TS-2281, ST-637): a transient heat study from a
// face heated up over a minute and a face radiating to the room: its time slider over the kept
// fields, the history of the highest and lowest temperature, and a VTU of every kept time.
test('heat a face over a minute, radiate from another and step through time (VS11d-2)', async ({
  page,
}) => {
  test.skip(test.info().project.name !== 'desktop' && !process.env.CAD_VIEW_CHECK, 'desktop flow');
  test.skip(!process.env.FEM_MESHER_DIST, 'FEM_MESHER_DIST is not set');
  test.setTimeout(600_000);
  const surface = await analysePlate(page);
  const canvas = surface.locator('.simulation-viewport canvas');
  await expect(surface.getByText('Click faces in the view to select them.')).toBeVisible({
    timeout: 90_000,
  });
  const box = (await canvas.boundingBox())!;
  const at = (fx: number, fy: number) =>
    canvas.click({ position: { x: box.width * fx, y: box.height * fy } });
  const button = (name: string) => surface.getByRole('button', { name, exact: true });
  const set = async (label: string, value: string) => {
    const input = surface.getByLabel(label, { exact: true });
    await input.fill(value);
    await input.press('Enter');
    await expect(input).toHaveValue(value);
  };
  await expect(button('Add transient heat study')).toBeDisabled();
  await expect(surface.getByLabel('Specific heat (J/(kg·K))', { exact: true })).toHaveValue('460');
  await at(0.4, 0.45);
  await button('Add temperature').click();
  await set('Temperature 1 temperature (K)', '500');
  await set('Temperature 1 amplitude', '0:0.6, 60:1');
  await at(0.455, 0.63);
  await button('Add radiation to the surroundings').click();
  await set('Radiation to the surroundings 1 emissivity', '0.9');
  await set('Element size (mm)', '20');
  await set('Smallest element size (mm)', '4');
  await button('Add transient heat study').click();
  await expect(
    surface.getByText(/\(transient heat\): 600 s in steps of 10 s, 1 constraint, 1 heat/),
  ).toBeVisible();
  await set('End time', '300');
  await set('Keep every', '10');
  await expect(surface.getByText(/^30 steps of at most 20,000; 4 kept fields/)).toBeVisible();

  await button('Run study').click();
  const state = surface
    .getByRole('status')
    .filter({ hasText: /Level|Starting|Verified|Reference|Failed/ });
  await expect(state).toHaveText(/^(Verified|Reference only)/, { timeout: 480_000 });
  const maxT = Number(
    await surface.locator('.simulation-levels tbody tr').last().locator('td').nth(3).innerText(),
  );
  expect(maxT).toBeCloseTo(500, 6);
  // The last time first; the slider steps back to the start, on the same colour range.
  const field = surface.getByLabel('Result field', { exact: true });
  await expect(field).toHaveValue('temperature-3');
  const slider = surface.getByLabel('Result time', { exact: true });
  await expect(slider).toHaveValue('3');
  await expect(
    surface.getByRole('img', { name: /^Highest and lowest temperature over 300 s/ }),
  ).toBeVisible();
  await canvas.screenshot({ path: test.info().outputPath('transient-300s.png') });
  await slider.fill('1');
  await expect(field).toHaveValue('temperature-1');
  await expect(surface.getByText('Time 100 s', { exact: true })).toBeVisible();
  await canvas.screenshot({ path: test.info().outputPath('transient-100s.png') });
  await surface.locator('.simulation-history').screenshot({
    path: test.info().outputPath('transient-history.png'),
  });

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    button('Export VTU').click(),
  ]);
  const vtu = Buffer.concat(await (await download.createReadStream()).toArray()).toString('utf8');
  for (const t of ['0 s', '100 s', '200 s', '300 s'])
    expect(vtu).toContain(`Name="Temperature at ${t} (K)"`);
  const doc = (await nativeArtifact(page)).draft.content as SimulationDocument;
  expect(doc.constraints[0]).toMatchObject({ amplitude: { times: [0, 60], factors: [0.6, 1] } });
  expect(doc.loads[0]).toMatchObject({ kind: 'radiation', emissivity: 0.9 });

  // VS11d-3 (TS-2284): the same study on the reference Host, its every step checked against the
  // browser's equations; then radiation between faces keeps it in the browser. Only where the dev
  // server has CalculiX (the browser part above runs without it).
  if (
    process.env.SIMULATION_HOST === 'off' ||
    !/Version \d/.test(`${spawnSync('ccx', ['-v'], { encoding: 'utf8' }).stdout ?? ''}`)
  )
    return;
  const onHost = 'Run on Reference Host (CalculiX)';
  await expect(surface.getByLabel('What a Host run sends', { exact: true })).toContainText(
    'specific heat',
  );
  await button(onHost).click();
  await expect(state).toHaveText(/^(Verified|Reference only)/, { timeout: 300_000 });
  const hostT = Number(
    await surface.locator('.simulation-levels tbody tr').last().locator('td').nth(3).innerText(),
  );
  expect(hostT).toBeCloseTo(500, 6);
  await surface.getByLabel('Shown view', { exact: true }).selectOption('setup');
  await at(0.455, 0.63);
  await button('Add radiation between faces').click();
  await expect(button(onHost)).toHaveCount(0);
});

// CR5c (docs/cad/car-design.md, S3・S4): the stiffness tests made from four mounts picked in
// order: a torsion test's three constraints and study, then (undone) a bending test with the top
// pushed, which is run and summed up in N/mm (TS-1576, ST-270#5).
// VS13b (TS-2293, ST-639 #3): fatigue of the plate's static study under the sample road.
test('turn on fatigue under a rough road and look at the life (VS13b)', async ({ page }) => {
  test.skip(test.info().project.name !== 'desktop', 'desktop flow');
  test.skip(!process.env.FEM_MESHER_DIST, 'FEM_MESHER_DIST is not set');
  test.setTimeout(600_000);
  const surface = await analysePlate(page);
  const canvas = surface.locator('.simulation-viewport canvas');
  await expect(surface.getByText('Click faces in the view to select them.')).toBeVisible({
    timeout: 90_000,
  });
  const box = (await canvas.boundingBox())!;
  const at = (fx: number, fy: number) =>
    canvas.click({ position: { x: box.width * fx, y: box.height * fy } });
  const button = (name: string) => surface.getByRole('button', { name, exact: true });
  const set = async (label: string, value: string) => {
    const input = surface.getByLabel(label, { exact: true });
    await input.fill(value);
    await input.press('Enter');
    await expect(input).toHaveValue(value);
  };
  await at(0.4, 0.45);
  await button('Add fixed support').click();
  await at(0.455, 0.63);
  await button('Add force').click();
  await set('Element size (mm)', '20');
  await set('Smallest element size (mm)', '4');
  await set('Convergence mesh levels', '1');
  await set('Solver iteration limit', '200000');
  // On: the sample road and the steel line; the endurance limit off so that every cycle counts.
  await surface.getByLabel('Fatigue', { exact: true }).check();
  await expect(surface.getByText(/2000 points/)).toBeVisible();
  await set('Endurance limit', '0');
  // A history typed in is applied on leaving the box; a bad one is refused.
  const history = surface.getByLabel('Load history', { exact: true });
  await history.fill('0, 1, x');
  await history.blur();
  await expect(surface.getByText(/Enter 2 to 100000 factors/)).toBeVisible();
  await button('Sample rough road').click();
  await expect(surface.getByText(/2000 points/)).toBeVisible();

  await button('Run study').click();
  const state = surface
    .getByRole('status')
    .filter({ hasText: /Level|Starting|Verified|Reference|Failed/ });
  await expect(state).toHaveText(/^(Verified|Reference only)/, { timeout: 480_000 });
  await expect(surface.getByLabel('Fatigue summary', { exact: true })).toHaveText(
    /^Shortest fatigue life [\d.e+]+ passes of the load history/,
  );
  await surface.getByLabel('Result field', { exact: true }).selectOption('fatigue-life');
  await expect(
    surface.getByLabel('Fatigue life (log₁₀ passes) legend', { exact: true }),
  ).toBeVisible();
  await canvas.screenshot({ path: test.info().outputPath('fatigue-life.png') });
  await surface.getByLabel('Result field', { exact: true }).selectOption('fatigue-damage');
  await expect(surface.getByLabel('Fatigue damage per pass legend', { exact: true })).toBeVisible();
});

test('make torsion and bending tests from picked mounts and run one (CR5c)', async ({ page }) => {
  test.skip(test.info().project.name !== 'desktop', 'desktop flow');
  test.skip(!process.env.FEM_MESHER_DIST, 'FEM_MESHER_DIST is not set');
  test.setTimeout(600_000);
  const surface = await analysePlate(page);
  const canvas = surface.locator('.simulation-viewport canvas');
  await expect(surface.getByText('Click faces in the view to select them.')).toBeVisible({
    timeout: 90_000,
  });
  const box = (await canvas.boundingBox())!;
  const top = () => canvas.click({ position: { x: box.width * 0.4, y: box.height * 0.45 } });
  const button = (name: string) => surface.getByRole('button', { name, exact: true });
  const set = async (label: string, value: string) => {
    const input = surface.getByLabel(label, { exact: true });
    await input.fill(value);
    await input.press('Enter');
    await expect(input).toHaveValue(value);
  };
  const rims = surface.getByRole('group', { name: 'Rim faces' });
  /** The plate's 80 mm rims (front left, right), then its 50 mm ones (rear), as the mounts. */
  const pickMounts = async () => {
    await top();
    await expect(surface.getByText('1 face selected.')).toBeVisible();
    const names = await rims.getByRole('button', { name: /^Add rim / }).allInnerTexts();
    const of = (l: number) => names.filter((n) => new RegExp(`\\(${l}(\\.0+)? × `).test(n));
    expect(of(80)).toHaveLength(2);
    expect(of(50)).toHaveLength(2);
    for (const n of [...of(80), ...of(50)])
      await rims.getByRole('button', { name: n, exact: true }).click();
    await rims.getByRole('button', { name: 'Keep only rim faces', exact: true }).click();
    await expect(surface.getByText('4 faces selected.')).toBeVisible();
  };
  await expect(button('Torsion test')).toBeDisabled();
  await pickMounts();
  await expect(button('Bending test')).toBeDisabled();
  await set('Test displacement (mm)', '0.2');
  await button('Torsion test').click();
  let doc = (await nativeArtifact(page)).draft.content as SimulationDocument;
  expect(doc.constraints.map((c) => [c.kind, c.targets.length])).toEqual([
    ['fixed', 2],
    ['displacement', 1],
    ['displacement', 1],
  ]);
  expect(doc.constraints.slice(1).map((c) => c.kind === 'displacement' && c.displacement)).toEqual([
    [null, null, 0.2],
    [null, null, -0.2],
  ]);
  expect(doc.studies).toMatchObject([
    {
      name: 'Torsion test 1',
      loadIds: [],
      test: { kind: 'torsion', left: doc.constraints[1]!.id, right: doc.constraints[2]!.id },
    },
  ]);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect
    .poll(async () => ((await nativeArtifact(page)).draft.content as SimulationDocument).studies)
    .toEqual([]);

  // Bending: the four mounts and the top after them.
  await pickMounts();
  await top();
  await expect(surface.getByText('5 faces selected.')).toBeVisible();
  await set('Test force (N)', '500');
  await button('Bending test').click();
  doc = (await nativeArtifact(page)).draft.content as SimulationDocument;
  expect(doc.loads).toMatchObject([{ kind: 'force', force: [0, 0, -500] }]);
  expect(doc.studies).toMatchObject([
    { name: 'Bending test 1', test: { kind: 'bending', load: doc.loads[0]!.id } },
  ]);
  await set('Element size (mm)', '10');
  await set('Smallest element size (mm)', '2');
  await set('Convergence mesh levels', '1');
  await button('Run study').click();
  const state = surface
    .getByRole('status')
    .filter({ hasText: /Level|Starting|Verified|Reference|Failed/ });
  await expect(state).toHaveText(/^(Verified|Reference only)/, { timeout: 480_000 });
  await expect(surface.getByLabel('Stiffness test result', { exact: true })).toHaveText(
    /^Bending stiffness [\d.,e+]+ N\/mm: 500\.0 N for a mean deflection of [\d.e+-]+ mm of the loaded faces\.$/,
  );
  await canvas.screenshot({ path: test.info().outputPath('cr5c-bending.png') });
});

// CR5d (docs/cad/car-design.md, 86A2・86A5・86A8・86T1): the rim pointed at in the rim list is
// outlined in the view; the smallest size says it sets the tessellation; the result's colours
// take a given range, and a range turned over is not applied (TS-1577, ST-271).
test('outline the pointed rim and give the result’s colour range (CR5d)', async ({ page }) => {
  test.skip(test.info().project.name !== 'desktop', 'desktop flow');
  test.skip(!process.env.FEM_MESHER_DIST, 'FEM_MESHER_DIST is not set');
  test.setTimeout(600_000);
  const surface = await analysePlate(page);
  const canvas = surface.locator('.simulation-viewport canvas');
  await expect(surface.getByText('Click faces in the view to select them.')).toBeVisible({
    timeout: 90_000,
  });
  const box = (await canvas.boundingBox())!;
  const at = (fx: number, fy: number) =>
    canvas.click({ position: { x: box.width * fx, y: box.height * fy } });
  const button = (name: string) => surface.getByRole('button', { name, exact: true });
  const set = async (label: string, value: string) => {
    const input = surface.getByLabel(label, { exact: true });
    await input.fill(value);
    await input.press('Enter');
    await expect(input).toHaveValue(value);
  };
  await expect(surface.getByLabel('Smallest size note', { exact: true })).toContainText(
    'also sets how finely the shape is tessellated',
  );
  await at(0.4, 0.45);
  await expect(surface.getByText('1 face selected.')).toBeVisible();
  const rims = surface.getByRole('group', { name: 'Rim faces' });
  const rim = rims.getByRole('button', { name: /^Add rim / }).first();
  // Nothing red before; the pointed rim's outline after, gone when the pointer leaves.
  await expect.poll(() => viewHuePixels(page, 0)).toBeLessThan(20);
  await rim.hover();
  await expect.poll(() => viewHuePixels(page, 0)).toBeGreaterThan(50);
  await canvas.screenshot({ path: test.info().outputPath('cr5d-rim.png') });
  await surface.getByText('1 face selected.').hover();
  await expect.poll(() => viewHuePixels(page, 0)).toBeLessThan(20);
  // Added, the rim leaves the list (its button with it) and is no longer outlined.
  await rim.hover();
  await expect.poll(() => viewHuePixels(page, 0)).toBeGreaterThan(50);
  await rim.click();
  await expect(surface.getByText('2 faces selected.')).toBeVisible();
  await surface.getByText('2 faces selected.').hover();
  await expect.poll(() => viewHuePixels(page, 0)).toBeLessThan(20);

  // A study: the top held, a side pushed.
  await button('Add fixed support').click();
  await at(0.455, 0.63);
  await button('Add force').click();
  await set('Element size (mm)', '10');
  await set('Smallest element size (mm)', '2');
  await set('Convergence mesh levels', '1');
  await button('Run study').click();
  const state = surface
    .getByRole('status')
    .filter({ hasText: /Level|Starting|Verified|Reference|Failed/ });
  await expect(state).toHaveText(/^(Verified|Reference only)/, { timeout: 480_000 });
  const legend = surface.getByLabel(/ legend$/);
  const ends = async () =>
    (await legend.locator('.simulation-range > span').allInnerTexts()).filter((_, i) => i !== 1);
  const auto = await ends();
  await set('Colour range low', '0');
  await set('Colour range high', '5');
  await expect.poll(ends).toEqual(['0.000', '5.000']);
  await canvas.screenshot({ path: test.info().outputPath('cr5d-range.png') });
  // Turned over: the whole result's range again, with the reason.
  await set('Colour range low', '10');
  await expect(surface.getByText(/^The low end must be below the high end/)).toBeVisible();
  await expect.poll(ends).toEqual(auto);
  await set('Colour range low', 'auto');
  await set('Colour range high', 'auto');
  await expect.poll(ends).toEqual(auto);
});

// TS-1590, ST-280. CR5f-11 (docs/cad/car-design.md, E14 for B2): the simplified BIW F29 is edited in the ordinary
// CAD screens (the side outer's roof flange 80 → 100 mm, the left sill's lower weld row 40 → 50
// mm), saved as v2, and its analysis is switched to v2 and solved again on the reference Host;
// the switch is undone and redone, the analysis saved and reloaded. The analysis is the cabin (18
// bodies: floor, roof, bows, cross members, side outers, sills, pillars and roof rails; the two
// rows changed are among its rows), set up
// as a builder would (bodies, thicknesses, the CAD rows taken, the floor held, the roof pressed),
// since F29 whole needs more memory than this container has with a browser and the dev server
// (README CR5f-6〜9). Not a performance measurement.
test('edit F29 in the CAD screens, switch its analysis to the new version and solve it again on the Host (CR5f-11, E14)', async ({
  page,
}) => {
  test.skip(test.info().project.name !== 'desktop', 'desktop flow');
  test.skip(!process.env.FEM_MESHER_DIST, 'FEM_MESHER_DIST is not set');
  test.skip(
    !/Version \d/.test(`${spawnSync('ccx', ['-v'], { encoding: 'utf8' }).stdout ?? ''}`),
    'CalculiX (ccx) is not installed',
  );
  test.setTimeout(3_000_000);
  const cad = f29Biw();
  let surface = await analysePlate(page, cad);
  await expect(surface.getByText('Analyses Plate · v1 · floor')).toBeVisible({ timeout: 300_000 });
  // The analysis, as a builder sets it up.
  const analysed = [
    'floor',
    'roof',
    'bow-front',
    'bow-rear',
    'cross-front',
    'cross-middle',
    'cross-rear',
    ...['side', 'sill', 'pillar-a', 'pillar-b', 'pillar-c', 'rail'].flatMap((b) => [b, `${b}-r`]),
  ];
  const thickness: Record<string, number> = {
    floor: 0.8,
    roof: 0.8,
    'bow-front': 1.0,
    'bow-rear': 1.0,
    'cross-front': 1.2,
    'cross-middle': 1.2,
    'cross-rear': 1.2,
    side: 0.8,
    sill: 1.4,
    'pillar-a': 1.4,
    'pillar-b': 1.4,
    'pillar-c': 1.2,
    rail: 1.2,
  };
  const empty = await nativeArtifact(page);
  let doc = empty.draft.content as SimulationDocument;
  expect(doc.source.bodyId).toBe('floor');
  doc = {
    ...doc,
    materials: [{ id: 'steel', ...simulationMaterialPresets[0]! }],
    materialId: 'steel',
    mesh: { ...doc.mesh, size: 30, minSize: 10, grading: 1.5 },
  };
  for (const id of analysed) {
    if (id !== 'floor')
      doc = applySimulationOperation(doc, {
        type: 'addBody',
        body: { bodyId: id, materialId: 'steel' },
      });
    doc = applySimulationOperation(doc, {
      type: 'setSheetThickness',
      bodyId: id,
      thicknessMm: thickness[id.replace(/-r$/, '')]!,
    });
  }
  const target = (bodyId: string, ref: CadTopologyRef) => ({
    kind: 'face' as const,
    ref,
    ...(bodyId === 'floor' ? {} : { body: bodyId }),
  });
  // Faces as the CAD weld rows name them (the kernel's own names for these sheets).
  const flangeFace = (weldId: string, bodyId: string): CadTopologyRef =>
    (cad.spotWelds ?? []).find((w) => w.id === weldId)!.flanges.find((f) => f.bodyId === bodyId)!
      .face;
  const rows = (cad.spotWelds ?? []).filter((w) =>
    w.flanges.every((f) => analysed.includes(f.bodyId)),
  );
  expect(rows.map((w) => w.id)).toContain('weld-l-sill-l');
  expect(rows.map((w) => w.id)).toContain('weld-roof-l');
  for (const w of rows)
    doc = applySimulationOperation(doc, {
      type: 'addSpotWeld',
      weld: {
        id: `weld-${w.id}`,
        name: w.name,
        weldId: w.id,
        follower: [target(w.flanges[0].bodyId, w.flanges[0].face)],
        on: [target(w.flanges[1].bodyId, w.flanges[1].face)],
        radiusMm: 3,
        tolerance: w.maxGapMm,
      },
    });
  doc = applySimulationOperation(doc, {
    type: 'addConstraint',
    constraint: {
      id: 'floor-held',
      name: 'Floor held',
      kind: 'fixed',
      targets: [target('floor', flangeFace('weld-l-rear-member-floor', 'floor'))],
    },
  });
  doc = applySimulationOperation(doc, {
    type: 'addLoad',
    load: {
      id: 'roof-pressed',
      name: 'Roof pressed',
      kind: 'pressure',
      // The roof's crown: the weld row's roof face is its side strip (s0); the crown is s2.
      targets: [
        target('roof', {
          ...flangeFace('weld-roof-l', 'roof'),
          name: [['side:e:s2']],
          hint: { centroid: [1750, 0, 1300], size: 1200 },
        }),
      ],
      pressure: 0.001,
    },
  });
  doc = applySimulationOperation(doc, {
    type: 'addStudy',
    study: {
      id: 'roof-study',
      name: 'Roof pressed, floor held',
      kind: 'linear-static',
      idealisation: 'shell',
      loadIds: ['roof-pressed'],
      constraintIds: ['floor-held'],
      solver: { tolerance: 1e-8, maxIterations: 10_000 },
      convergence: { levels: 1, metrics: ['max-displacement'], tolerance: 0.05 },
    },
  });
  await importJson(page, 'analysis.json', { ...empty, draft: { ...empty.draft, content: doc } });
  surface = page.getByRole('region', { name: 'Structural analysis' });
  const items = surface.getByRole('list', { name: 'Loads and constraints' });
  await expect(items.getByRole('listitem')).toHaveCount(2, { timeout: 300_000 });
  // Each analysed body's faces come once its analysis surface is evaluated (minutes for F29).
  await expect(items).not.toContainText('not found', { timeout: 600_000 });
  const button = (name: string) => surface.getByRole('button', { name, exact: true });
  const state = surface
    .getByRole('status')
    .filter({ hasText: /Level|Starting|Verified|Reference|Failed|solving/ });
  const solve = async (shot: string) => {
    await button('Run on Reference Host (CalculiX)').click();
    await expect(state).toHaveText(/^(Verified|Reference only)/, { timeout: 2_400_000 });
    await surface
      .locator('.simulation-viewport canvas')
      .screenshot({ path: test.info().outputPath(shot) });
    // The run's row (level, size, nodes, largest displacement and stress), for the record.
    const row = (await surface.getByRole('table').first().textContent()) ?? '';
    return `${(await state.textContent()) ?? ''} ${row}`;
  };
  const v1 = await solve('e14-v1.png');

  // The CAD edits, in the ordinary CAD screens, saved as v2.
  const nav = page.getByRole('navigation', { name: 'Artifacts', exact: true });
  if (!(await nav.isVisible()))
    await page.getByRole('button', { name: 'Toggle library', exact: true }).click();
  await nav.getByRole('button', { name: /Plate/ }).click();
  const settled = () =>
    expect(page.getByTestId('cad-geometry-state')).toHaveText('Shape up to date', {
      timeout: 300_000,
    });
  await settled();
  await page.locator('summary', { hasText: /^History \(/ }).click();
  await page
    .getByRole('list', { name: 'Feature history' })
    .getByRole('button', { name: /^Side outer roof flange/ })
    .click();
  const field = page.locator('.cad-inspector').getByLabel('Width (mm)');
  await field.fill('100');
  await field.press('Enter');
  await settled();
  const sill = page.getByTestId('cad-weld-weld-l-sill-l');
  await sill.getByLabel('Pitch (mm)').fill('50');
  await sill.getByRole('button', { name: 'Apply' }).click();
  await settled();
  await expect(sill.getByTestId('cad-weld-points')).toContainText(/40 points along 2,?000 mm/);
  await save(page, 2);

  // The analysis, switched to v2 and solved again.
  if (!(await nav.isVisible()))
    await page.getByRole('button', { name: 'Toggle library', exact: true }).click();
  // The library holds the empty analysis the picker made and the imported one (opened last).
  await nav
    .getByRole('button', { name: /Structural analysis/ })
    .last()
    .click();
  surface = page.getByRole('region', { name: 'Structural analysis' });
  const version = surface.getByLabel('CAD version', { exact: true });
  await expect(version.locator('option')).toHaveText(['v1', 'v2'], { timeout: 300_000 });
  await version.selectOption({ label: 'v2' });
  await expect(surface.getByText('Analyses Plate · v2 · floor')).toBeVisible();
  await expect(items.getByRole('listitem')).toHaveCount(2, { timeout: 300_000 });
  await expect(items).not.toContainText('not found', { timeout: 600_000 });
  const welds = surface.getByRole('group', { name: 'Spot welds' });
  await expect(welds).not.toContainText('not found');
  const v2 = await solve('e14-v2.png');
  test.info().annotations.push({ type: 'results', description: `v1: ${v1} | v2: ${v2}` });
  console.log(`E14 v1: ${v1} | v2: ${v2}`);

  // The switch is one Undo step; Redo takes it again; saved and reloaded it stays on v2.
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(surface.getByText('Analyses Plate · v1 · floor')).toBeVisible();
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(surface.getByText('Analyses Plate · v2 · floor')).toBeVisible();
  await save(page, 1);
  await page.reload();
  if (!(await nav.isVisible()))
    await page.getByRole('button', { name: 'Toggle library', exact: true }).click();
  // The saved one (the empty analysis the picker made has no version).
  await nav.getByRole('button', { name: /Structural analysis · 1 versions/ }).click();
  surface = page.getByRole('region', { name: 'Structural analysis' });
  await expect(surface.getByText('Analyses Plate · v2 · floor')).toBeVisible({ timeout: 300_000 });
  const saved = (await nativeArtifact(page)).draft.content as SimulationDocument;
  expect(saved.spotWelds).toHaveLength(rows.length);
  expect(saved.studies.map((s) => s.id)).toEqual(['roof-study']);
});

async function savedStudyBar(page: Page, uniaxial = false) {
  const { cad, doc } = optimizationFixture();
  if (uniaxial) {
    doc.materials.find((m) => m.id === doc.materialId)!.poissonsRatio = 0;
    doc.studies[0].convergence.metrics.push('max-von-mises');
  }
  const surface = await analysePlate(page, cad);
  await expect(surface.getByText('Click faces in the view to select them.')).toBeVisible({
    timeout: 90000,
  });
  const empty = await nativeArtifact(page);
  doc.source = (empty.draft.content as SimulationDocument).source;
  await importJson(page, 'bar-analysis.json', {
    ...empty,
    name: 'Bar optimization',
    draft: { ...empty.draft, content: doc },
  });
  await expect(page.getByLabel('Artifact name')).toHaveValue('Bar optimization');
  await save(page, 1);
  await surface.getByText('CAD 最適化', { exact: true }).click();
  return surface;
}

async function undoStudyAdoption(page: Page) {
  const undo = page.getByRole('button', { name: 'Undo', exact: true });
  const mobile = !(await undo.isVisible());
  if (mobile)
    await page.getByRole('button', { name: 'More artifact actions', exact: true }).click();
  await undo.click();
  if (mobile) await page.keyboard.press('Escape');
  await cadReady(page);
}

test('optimize a saved bar, review the candidate in CAD and undo its adoption', async ({
  page,
}) => {
  test.skip(!process.env.FEM_MESHER_DIST, 'Netgen build required');
  test.setTimeout(600000);
  const surface = await savedStudyBar(page);
  await surface.getByLabel('初期点数').fill('1');
  const run = surface.getByRole('button', { name: '最適化を実行' });
  await expect(run).toBeEnabled({ timeout: 90000 });
  await run.click();
  const review = surface.getByRole('button', { name: '最良候補をCADで確認' });
  await expect(review).toBeVisible({ timeout: 360000 });
  await surface
    .locator('.simulation-optimization')
    .screenshot({ path: test.info().outputPath('study.png') });
  const download = page.waitForEvent('download');
  await surface.getByRole('button', { name: 'Study を保存' }).click();
  expect((await download).suggestedFilename()).toBe('cad-study.json');
  await review.click();
  await cadReady(page);
  const proposal = page.getByLabel('最適化候補', { exact: true });
  await expect(proposal).toContainText('L = 54 mm');
  await proposal.getByRole('button', { name: 'CADに採用' }).click();
  await expect(proposal).toHaveCount(0, { timeout: 90000 });
  const length = async () =>
    ((await nativeArtifact(page)).draft.content as CadDocument).parameters[0].value;
  expect(await length()).toBe(54);
  await undoStudyAdoption(page);
  expect(await length()).toBe(60);
});

for (const reject of [false, true])
  test(
    'SIMP reconstructs a named solid and ' + (reject ? 'rejects it' : 'one undo removes it'),
    async ({ page }) => {
      test.skip(!process.env.FEM_MESHER_DIST, 'Netgen build required');
      test.setTimeout(900000);
      const surface = await savedStudyBar(page);
      const panel = surface.locator('.simulation-optimization');
      await panel.getByLabel('方式').selectOption('topology');
      await panel.getByLabel('体積率', { exact: true }).fill('0.8');
      await panel.getByLabel('反復上限').fill('150');
      await panel.getByRole('button', { name: '最適化を実行' }).click();
      const review = panel.getByRole('button', { name: '再構成をCADで確認' });
      await expect(review).toBeVisible({ timeout: 600000 });
      await expect(panel.getByRole('img')).toBeVisible();
      await expect(panel).toContainText('目標体積率 80.0%');
      await expect(panel).toContainText('再構成後 OCCT 79.60%');
      await expect(panel).toContainText('再解析の面対応');
      await expect(panel).toContainText('再解析');
      expect(await panel.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      const volume = panel.getByText(/再構成後 OCCT/);
      await volume.scrollIntoViewIfNeeded();
      await expect(volume).toBeInViewport();
      await page.screenshot({ path: test.info().outputPath('topology.png') });
      await panel.getByRole('button', { name: '材料配置の履歴' }).click();
      const scrub = panel.getByLabel('材料配置の反復');
      await expect(scrub).toHaveValue('0');
      await scrub.press('End');
      const dialog = page.getByRole('dialog', { name: '材料配置の履歴' });
      for (let i = 0; i <= Number(await scrub.getAttribute('max')); i++) {
        await scrub.fill(String(i));
        await expect(dialog).toHaveAttribute('data-step', String(i));
        if (await dialog.locator('canvas').count())
          await expect
            .poll(async () => (await viewportPixels(dialog.locator('canvas'))).count)
            .toBeGreaterThan(3000);
        await page.screenshot({ path: test.info().outputPath('simp-' + i + '.png') });
      }
      await expect(dialog.locator('canvas')).toBeVisible();
      if (process.env.CAD_FOLLOWUP)
        await (await import('./cae-followup')).inspectHistory(dialog, test.info(), 'simp');
      await scrub.scrollIntoViewIfNeeded();
      await page.screenshot({ path: test.info().outputPath('simp-history.png') });
      await panel.getByRole('button', { name: '再構成候補に戻る' }).click();
      if (process.env.CAD_RADIUS_CHECK) {
        await panel.locator('summary').filter({ hasText: '最小隅R' }).click();
        await panel.getByLabel('最小隅R (mm)').fill('6');
        const checked = page.waitForResponse((r) => r.url().endsWith('/__simp-round'));
        await panel.getByText('隅Rを自動適用').click();
        const result = await (await checked).json();
        expect(result.setback, result.error).toBeTruthy();
        await panel.getByText('隅Rの不足位置を3Dで確認').click();
        const check = page.getByRole('dialog', { name: '隅R検査' });
        const sample = result.setback.candidates?.[0] ?? result.setback;
        await expect(check).toContainText(sample.shortageMm.toPrecision(5) + ' mm');
        await expect(check).toContainText(
          sample.pointMm.map((v: number) => v.toPrecision(6)).join(' / '),
        );
        await expect
          .poll(async () => (await viewportPixels(check.locator('canvas'))).count)
          .toBeGreaterThan(50);
        await expect
          .poll(async () => (await viewportPixels(check.locator('canvas'), 0)).count)
          .toBeGreaterThan(10);
        await page.screenshot({ path: test.info().outputPath('radius.png') });
        await check.getByRole('button', { name: '参照点へ' }).click();
        await expect
          .poll(async () => (await viewportPixels(check.locator('canvas'), 2)).count)
          .toBeGreaterThan(10);
        await page.keyboard.press('Escape');
        await expect(check).toHaveCount(0);
      }
      await review.click();
      await cadReady(page);
      const proposal = page.getByLabel('最適化候補', { exact: true });
      const action = proposal.getByRole('button', { name: reject ? '却下' : 'CADに採用' });
      await action.scrollIntoViewIfNeeded();
      await expect(action).toBeInViewport({ ratio: 0.95 });
      await action.click();
      await expect(proposal).toHaveCount(0, { timeout: 180000 });
      const feature = async () =>
        ((await nativeArtifact(page)).draft.content as CadDocument).features.filter(
          (f) => f.type === 'facetSolid',
        );
      if (reject) {
        expect(await feature()).toHaveLength(0);
        return;
      }
      expect(await feature()).toHaveLength(1);
      await undoStudyAdoption(page);
      expect(await feature()).toHaveLength(0);
    },
  );

test('reanalyse the saved SIMP solid with transferred loads and record both converged metrics', async ({
  page,
}) => {
  test.skip(!process.env.FEM_MESHER_DIST, 'Netgen required');
  test.setTimeout(2400000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  const surface = await savedStudyBar(page);
  const panel = surface.locator('.simulation-optimization');
  await panel.getByLabel('方式').selectOption('topology');
  await panel.getByLabel('体積率', { exact: true }).fill('0.8');
  await panel.getByLabel('反復上限').fill('150');
  await panel.getByRole('button', { name: '最適化を実行' }).click();
  await expect(panel).toContainText('再構成後 OCCT 79.60%', { timeout: 1200000 });
  await panel.getByRole('button', { name: '再構成をCADで確認' }).click();
  await cadReady(page);
  const proposal = page.getByLabel('最適化候補', { exact: true });
  await proposal.getByRole('button', { name: 'CADに採用' }).click();
  await expect(proposal).toHaveCount(0, { timeout: 180000 });
  await cadReady(page);
  await save(page, 2);
  await page.reload();
  await cadReady(page);
  const type = page.getByLabel('Artifact type', { exact: true });
  if (!(await type.isVisible()))
    await page.getByRole('button', { name: 'Toggle library', exact: true }).click();
  await type.selectOption('simulation');
  const part = page.getByLabel('Part to analyse', { exact: true });
  const choice = part.locator('option').filter({ hasText: '荷重・拘束を引き継ぐ' });
  await expect(choice).toHaveCount(1);
  await part.selectOption((await choice.getAttribute('value')) as string);
  await page.getByRole('button', { name: '＋ New artifact' }).click();
  await expect(surface.getByText('Click faces in the view to select them.')).toBeVisible({
    timeout: 180000,
  });
  const doc = (await nativeArtifact(page)).draft.content as SimulationDocument;
  expect(doc.source.bodyId).toMatch(/^topo-/);
  expect(doc.runs).toBeUndefined();
  expect(doc.mesh.facetToleranceMm).toBe(0.3);
  const view = surface.locator('.simulation-view');
  const canvas = view.locator('canvas');
  const capture = async (name: string) => {
    await expect(canvas).toBeInViewport({ ratio: 0.98 });
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    const stats = await viewportPixels(canvas, 'foreground');
    console.log(name, stats);
    await view.screenshot({ path: test.info().outputPath(name + '.png') });
    expect(stats.count).toBeGreaterThan(stats.w * stats.h * 0.015);
    expect(stats.edge).toBeGreaterThan(1);
    return stats;
  };
  await expect(surface.getByLabel('Show bodies outside the analysis')).not.toBeChecked();
  await capture('model');
  await page.screenshot({ path: test.info().outputPath('setup-page.png') });
  await surface.getByRole('button', { name: 'Run study', exact: true }).click();
  const state = surface
    .getByRole('status')
    .filter({ hasText: /Level|Starting|Verified|Reference|Failed/ });
  await expect(state).toHaveText(/^(Verified|Reference only|Failed)/, { timeout: 1200000 });
  await expect(state).toHaveText(/^Verified/);
  await surface.getByRole('button', { name: 'Record result', exact: true }).click();
  await expect(surface.getByLabel('Recorded run', { exact: true })).toHaveText(
    /^Verified, 2 levels/,
  );
  const record = ((await nativeArtifact(page)).draft.content as SimulationDocument).runs![0];
  expect(record.status).toBe('verified');
  expect(record.inputs.cadContentHash).toBe(doc.source.contentHash);
  expect(record.checks.every((c) => c.pass)).toBe(true);
  expect(record.levels[1].metrics['max-displacement']).toBeGreaterThan(0);
  expect(record.levels[1].metrics['max-von-mises']).toBeGreaterThan(0);
  expect(record.levels.every((l) => l.trace?.length === 39)).toBe(true);
  await surface.getByText('応力履歴・境界誤差・材料評価').click();
  await expect(surface).toContainText('境界の影響未評価');
  await expect(surface).toContainText('材料判定を保留');
  const assessment = surface.locator('.simulation-strength');
  await assessment.getByLabel('材料値・形状係数の出典').fill('Synthetic SIMP test material');
  await assessment.getByLabel('適用条件', { exact: true }).fill('linear static, 20°C');
  await assessment.getByLabel('必要安全率').fill('2');
  for (const [mode, label] of [
    ['yield', '降伏強さ・耐力'],
    ['brittle', '引張強さ'],
  ]) {
    await assessment.getByLabel('評価基準').selectOption(mode);
    await assessment.getByLabel(label).fill('250');
    await assessment.getByRole('checkbox').check();
    const href = await assessment.getByRole('link', { name: /JSON保存/ }).getAttribute('href');
    const snapshot = JSON.parse(decodeURIComponent(href!.split(',')[1]));
    expect(snapshot.holds).toContain('boundary-unverified');
    expect(snapshot.result.result).toBe('判定保留');
    expect(snapshot.result.factor).toBeUndefined();
  }
  await expect(assessment.locator('option[value="crack"]')).toBeDisabled();
  const field = surface.getByLabel('Result field', { exact: true });
  const scale = surface.getByLabel('Deformation scale', { exact: true });
  await expect(field).toHaveValue('von-mises');
  await scale.fill('0');
  const stress = await capture('stress');
  await page.screenshot({ path: test.info().outputPath('stress-page.png') });
  await field.selectOption('displacement');
  const reference = await capture('reference');
  await scale.fill('10000');
  const deformed = await capture('deformed');
  await page.screenshot({ path: test.info().outputPath('deformed-page.png') });
  for (const frame of [stress, deformed]) {
    expect(frame.blue).toBeGreaterThan(30);
    expect(frame.green).toBeGreaterThan(30);
    expect(frame.warm).toBeGreaterThan(10);
  }
  expect(deformed.right - deformed.left).toBeGreaterThan((reference.right - reference.left) * 1.02);
  expect(errors).toEqual([]);
});

test('evaluate static strength on a smooth tensile specimen', async ({ page }) => {
  test.skip(!process.env.FEM_MESHER_DIST, 'Netgen build required');
  test.setTimeout(600000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  const surface = await savedStudyBar(page, true);
  await page.reload();
  await surface.getByRole('button', { name: 'Run study', exact: true }).click();
  const heading = surface.getByText('応力履歴・境界誤差・材料評価');
  await heading.click({ timeout: 240000 });
  const panel = heading.locator('..');
  await panel.getByLabel('材料値・形状係数の出典').fill('Synthetic test material');
  await panel.getByLabel('適用条件', { exact: true }).fill('uniaxial, room temperature');
  await panel.getByLabel('降伏強さ・耐力').fill('250');
  await panel.getByLabel('必要安全率').fill('2');
  const confirm = panel.getByRole('checkbox');
  await confirm.check();
  const { writeFile } = await import('node:fs/promises');
  const evidence = async () => {
    const href = await panel.getByRole('link', { name: /JSON保存/ }).getAttribute('href');
    return JSON.parse(decodeURIComponent(href!.split(',')[1]));
  };
  const initial = await evidence();
  expect(initial.result.demand).toBeCloseTo(500 / 400, 5);
  for (const [mode, label] of [
    ['yield', '降伏強さ・耐力'],
    ['brittle', '引張強さ'],
  ] as const) {
    await panel.getByLabel('評価基準').selectOption(mode);
    const l = initial.comparison[0].levels.at(-1);
    const stress = mode === 'yield' ? l.metrics['max-von-mises'] : l.trace[4];
    for (const factor of [2.01, 2, 1.99]) {
      await panel.getByLabel(label).fill(String(stress * factor));
      await confirm.check();
      const row = await evidence();
      expect(row.holds).toEqual([]);
      expect(row.result.factor).toBeCloseTo(factor, 10);
      expect(row.result.margin).toBeCloseTo(factor / 2 - 1, 10);
      expect(row.result.result).toBe(factor >= 2 ? '指定基準内' : '指定基準未達');
      await expect(panel.locator('.strength-result')).toContainText(row.result.result);
      await writeFile(
        test.info().outputPath(mode + '-' + factor + '.json'),
        JSON.stringify(row, null, 2),
      );
      if (factor === 2) {
        await panel.locator('.strength-result').scrollIntoViewIfNeeded();
        await page.screenshot({ path: test.info().outputPath(mode + '-equal.png') });
      }
    }
  }
  await panel.getByLabel('評価基準').selectOption('crack');
  for (const [label, value] of [
    ['破壊靱性 KIC', '40'],
    ['半長 a mm', '5'],
    ['全幅 W mm', '100'],
    ['板厚 t mm', '10'],
    ['引張力 F N', '100000'],
  ])
    await panel.getByLabel(label).fill(value);
  await confirm.check();
  await expect(panel).toContainText('安全率 3.17');
  const href = await panel.getByRole('link', { name: /JSON保存/ }).getAttribute('href');
  expect(JSON.parse(decodeURIComponent(href!.split(',')[1])).result.factor).toBeCloseTo(3.17, 2);
  expect(errors).toEqual([]);
  // The assessment controls used to scroll the model completely offscreen.
  await expect(surface.locator('.simulation-viewport canvas')).toBeInViewport({ ratio: 0.98 });
  await page.screenshot({ path: test.info().outputPath('strength.png') });
});

test('rounded SIMP STEP adoption, Undo, Redo and reanalysis', async ({ page }) => {
  test.skip(
    !process.env.SIMP_ROUND_HOST || !process.env.FEM_MESHER_DIST,
    'rounding and Netgen required',
  );
  test.setTimeout(1200000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  const surface = await savedStudyBar(page);
  const panel = surface.locator('.simulation-optimization');
  await panel.getByLabel('方式').selectOption('topology');
  await panel.getByLabel('体積率', { exact: true }).fill('0.8');
  await panel.getByLabel('反復上限').fill('150');
  await panel.getByRole('button', { name: '最適化を実行' }).click();
  await expect(panel).toContainText('再構成後 OCCT 79.60%', { timeout: 480000 });
  await panel.locator('summary').filter({ hasText: '最小隅R' }).click();
  await panel.getByLabel(/矩形両端/).check();
  await panel.getByText('隅Rを自動適用').click();
  await expect(panel).toContainText('79.6016%', { timeout: 120000 });
  await panel.getByText('隅R付き立体をCADで確認').click();
  await cadReady(page);
  await page.getByText('STEPを確認', { exact: true }).click();
  await page.getByText('Insert body', { exact: true }).click();
  await cadReady(page);
  const getCad = async () => (await nativeArtifact(page)).draft.content as CadDocument;
  await expect.poll(async () => (await getCad()).bodies.length).toBe(2);
  await page.screenshot({ path: test.info().outputPath('adopt.png') });
  await undoStudyAdoption(page);
  expect((await getCad()).bodies.length).toBe(1);
  await page.screenshot({ path: test.info().outputPath('undo.png') });
  const redo = page.getByRole('button', { name: 'Redo', exact: true });
  if (!(await redo.isVisible()))
    await page.getByRole('button', { name: 'More artifact actions', exact: true }).click();
  await redo.click();
  await page.keyboard.press('Escape');
  await cadReady(page);
  const cad = await getCad();
  expect(cad.bodies.length).toBe(2);
  await save(page, 2);
  await page.reload();
  await cadReady(page);
  const type = page.getByLabel('Artifact type', { exact: true });
  if (!(await type.isVisible()))
    await page.getByRole('button', { name: 'Toggle library', exact: true }).click();
  await type.selectOption('simulation');
  const part = page.getByLabel('Part to analyse', { exact: true });
  const choice = part.locator('option').filter({ hasText: 'rounded' });
  await part.selectOption((await choice.getAttribute('value'))!);
  await page.getByRole('button', { name: '＋ New artifact' }).click();
  await expect(surface.getByText('Click faces in the view to select them.')).toBeVisible({
    timeout: 120000,
  });
  const empty = await nativeArtifact(page);
  const { doc } = optimizationFixture();
  doc.source = (empty.draft.content as SimulationDocument).source;
  const body = cad.bodies.find((b) => b.id === doc.source.bodyId)!;
  const hash = cad.assets.find((a) => a.kind === 'normalized-brep')!.sha256;
  for (const load of [...doc.constraints, ...doc.loads]) {
    if ('targets' in load)
      for (const t of load.targets) {
        t.ref.featureId = body.resultFeatureId!;
        t.ref.name = [
          ['brep', hash, [...t.ref.hint.centroid, 400].map((x) => x.toFixed(7)).join(',')],
        ];
      }
  }
  doc.mesh.size = 15;
  doc.mesh.minSize = 12;
  await saveEndStudy(page, doc, empty);
  await verifyRoundedRun(page);
  expect(errors).toEqual([]);
});

test('rounded cavity pair STEP adoption and Undo', async ({ page }) => {
  const dir = process.env.CAD_ROUND_MULTI_DIR;
  test.skip(!dir, 'round-multi.py fixtures required');
  await page.goto('/');
  await create(page, 'cad');
  await cadReady(page);
  const origin = new URL(page.url()).origin;
  const { readFile } = await import('node:fs/promises');
  const response = await page.request.post(origin + '/__simp-round', {
    headers: { Origin: origin },
    data: JSON.parse(await readFile(dir + '/multi.input.json', 'utf8')),
    timeout: 120000,
  });
  expect(response.ok()).toBeTruthy();
  const result = await response.json();
  expect(result.parts).toHaveLength(2);
  expect(result.volume).toBeCloseTo(11460, 3);
  if (process.env.CAD_CORNER_CHECK) {
    const audit = result.parts[0].cornerAudit;
    expect(audit.corners).toHaveLength(8);
    for (const row of audit.corners) expect(row.surfaceUpperMm).toBeLessThan(1e-8);
    const excessive = await page.request.post(origin + '/__simp-round', {
      headers: { Origin: origin },
      data: { ...JSON.parse(await readFile(dir + '/multi.input.json', 'utf8')), radius: 50 },
      timeout: 120000,
    });
    const report = await excessive.json();
    expect(report.classification).toBe('local-shortage');
    expect(report.setback.radiusMm).toBe(50);
    expect(report.setback.spans).toHaveLength(13);
    for (const span of report.setback.spans) expect(span.status).toBe('projected');
    expect(report.setback.junctions).toHaveLength(8);
    for (const joint of report.setback.junctions) {
      expect(joint.status).toBe('outside-trim');
      expect(joint.contacts).toHaveLength(3);
      for (const contact of joint.contacts) {
        expect(contact.uncertaintyMm).toBeLessThan(1e-6);
        expect(contact.shortageMm).toBeGreaterThan(contact.uncertaintyMm);
      }
    }
    const locked = JSON.parse(await readFile(dir + '/cross.input.json', 'utf8'));
    const paired = await (
      await page.request.post(origin + '/__simp-round', {
        headers: { Origin: origin },
        data: { ...locked, radius: 5 },
        timeout: 120000,
      })
    ).json();
    expect(paired.setback.kind).toBe('paired');
    expect(paired.setback.availableMm).toBeCloseTo(8, 8);
    expect(paired.setback.shortageMm).toBeCloseTo(2, 8);
    expect(paired.setback.uncertaintyMm).toBeLessThan(1e-8);
    locked.protected = locked.shell.triangles.map((_: unknown, i: number) => i);
    const bounded = await page.request.post(origin + '/__simp-round', {
      headers: { Origin: origin },
      data: locked,
      timeout: 120000,
    });
    const exhausted = await bounded.json();
    expect(exhausted.classification).toBe('search-exhausted');
    expect(exhausted.step).toBeUndefined();
    expect(report.setback.affectedBodies).toEqual([0, 1]);
    expect(report.setback.shortageMm).toBeCloseTo(41, 8);
    expect(report.setback.uncertaintyMm).toBeLessThan(1e-8);
    const { writeFile } = await import('node:fs/promises');
    await writeFile(
      test.info().outputPath('corner.json'),
      JSON.stringify({ audit, report, exhausted, paired }),
    );
  }
  const count = async () =>
    ((await nativeArtifact(page)).draft.content as CadDocument).bodies.length;
  const initial = await count();
  for (const [i, part] of result.parts.entries()) {
    await page.getByLabel('STEP file', { exact: true }).setInputFiles({
      name: 'body-' + i + '.step',
      mimeType: 'model/step',
      buffer: Buffer.from(part.step),
    });
    await page.getByText('Insert body', { exact: true }).click();
    await cadReady(page);
    await expect.poll(count).toBe(initial + i + 1);
  }
  await page.getByRole('button', { name: 'Fit view' }).click();
  await page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
  await page.screenshot({ path: test.info().outputPath('pair.png') });
  await undoStudyAdoption(page);
  expect(await count()).toBe(initial + 1);
  await page.screenshot({ path: test.info().outputPath('cavity.png') });
  if (process.env.CAD_CORNER_CHECK) {
    const redo = page.getByRole('button', { name: 'Redo', exact: true });
    if (!(await redo.isVisible()))
      await page.getByRole('button', { name: 'More artifact actions', exact: true }).click();
    await redo.click();
    await page.keyboard.press('Escape');
    await cadReady(page);
    await expect.poll(count).toBe(initial + 2);
    await save(page, 1);
    await page.reload();
    await cadReady(page);
    await expect.poll(count).toBe(initial + 2);
    await page.getByRole('button', { name: 'Fit view' }).click();
    await page.screenshot({ path: test.info().outputPath('pair-restored.png') });
  }
});

const roundedCases = [
  ['multi0', 8, [-15, 0, 0, 400], [15, 0, 1.2930557, 348.2777714]],
  ['cross0', 4, [-10, 0, 0, 200], [10, -1.105438, 0, 177.8912408]],
  ['multi1', 6, [33.7589417, 5.8192063, 0, 192], [33.7589417, 5.8192063, 5, 192]],
  ['double0', 7, [-25, 0, 0, 400], [25, 0, 1.6864122, 332.5435114]],
  ['multi0-offset', 8, [-15, 0, 0, 400], [15, 0, 1.3056816, 347.7727368]],
  ['cross0-offset', 4, [-10, 0, 0, 200], [10, -1.1161359, 0, 177.6772816]],
  ['multi1-offset', 6, [33.7591215, 5.8193411, 0, 192], [33.7591215, 5.8193411, 5, 192]],
  ['double0-offset', 7, [-25, 0, 0, 400], [25, 0, 1.7028091, 331.8876366]],
] as const;
for (const row of roundedCases) {
  const [name] = row;
  test('rounded solid reanalysis ' + name, async ({ page }) => {
    const dir = process.env.CAD_ROUND_MULTI_DIR;
    test.skip(!dir, 'round-multi.py and round-boundary.py required');
    test.setTimeout(600000);
    await setupEndStudy(page, dir!, row);
    await verifyRoundedRun(page);
  });
}
async function setupEndStudy(
  page: Page,
  dir: string,
  [name, size, fixed, tip]: (typeof roundedCases)[number],
) {
  const { cad } = await openRoundedStudy(page, dir!, name);
  const empty = await nativeArtifact(page);
  const { doc } = optimizationFixture();
  doc.source = (empty.draft.content as SimulationDocument).source;
  const body = cad.bodies.find((b) => b.id === doc.source.bodyId)!;
  const hash = cad.assets.find((a) => a.kind === 'normalized-brep')!.sha256;
  doc.materials[0]!.poissonsRatio = 0;
  doc.materials[0]!.youngsModulus = 210000;
  const pull = doc.loads[0]!;
  if (pull.kind !== 'force') throw Error('force');
  pull.force = name.startsWith('multi1') ? [0, 0, 500] : [500, 0, 0];
  for (const [idx, load] of [doc.constraints[0]!, pull].entries()) {
    if (!('targets' in load)) throw Error('targets');
    const t = load.targets[0]!;
    const nums = idx ? tip : fixed;
    t.ref.featureId = body.resultFeatureId!;
    t.ref.hint = { centroid: [nums[0], nums[1], nums[2]], size: nums[3] };
    t.ref.name = [['brep', hash, nums.map((x) => x.toFixed(7)).join(',')]];
  }
  doc.mesh.size = size;
  doc.mesh.minSize = size * 0.6;
  return saveEndStudy(page, doc, empty);
}
async function saveEndStudy(
  page: Page,
  doc: SimulationDocument,
  empty: Awaited<ReturnType<typeof nativeArtifact>>,
) {
  await importJson(page, 'rounded-analysis.json', {
    ...empty,
    name: 'Rounded analysis',
    draft: { ...empty.draft, content: doc },
  });
  await expect(page.getByLabel('Artifact name')).toHaveValue('Rounded analysis');
  await save(page, 1);
  await page.reload();
  return page.getByRole('region', { name: 'Structural analysis' });
}
async function verifyRoundedRun(page: Page) {
  const doc = (await nativeArtifact(page)).draft.content as SimulationDocument;
  const surface = page.getByRole('region', { name: 'Structural analysis' });
  await expect(surface.getByRole('button', { name: 'Run study', exact: true })).toBeEnabled({
    timeout: 120000,
  });
  const context = surface.getByLabel('Show bodies outside the analysis');
  if (await context.isVisible()) await context.uncheck();
  await surface.getByRole('button', { name: 'Run study', exact: true }).click();
  const status = surface
    .getByRole('status')
    .filter({ hasText: /Level|Starting|Verified|Reference|Failed/ });
  await expect(status).toHaveText(/^(Verified|Reference only|Failed)/, { timeout: 480000 });
  await page.screenshot({ path: test.info().outputPath('reanalysis.png') });
  if (!(await status.innerText()).startsWith('Verified'))
    throw Error((await surface.innerText()).slice(-1800));
  await expect(status).toHaveText(/^Verified/, { timeout: 5000 });
  await surface.getByRole('button', { name: 'Record result', exact: true }).click();
  const record = ((await nativeArtifact(page)).draft.content as SimulationDocument).runs![0];
  expect(record.inputs.cadContentHash).toBe(doc.source.contentHash);
  expect(record.levels.at(-1)!.metrics['max-von-mises']).toBeGreaterThan(0);
  for (const level of record.levels) expect(level.metrics['reaction-force']).toBeCloseTo(500, 3);
  await import('node:fs/promises').then(({ writeFile }) =>
    writeFile(test.info().outputPath('analysis.json'), JSON.stringify(record, null, 2)),
  );
  await test.info().attach('analysis.json', {
    body: Buffer.from(JSON.stringify(record, null, 2)),
    contentType: 'application/json',
  });
  const field = surface.getByLabel('Result field', { exact: true });
  const scale = surface.getByLabel('Deformation scale', { exact: true });
  for (const [value, magnification] of [
    ['von-mises', '0'],
    ['displacement', '10000'],
  ]) {
    await field.selectOption(value);
    await scale.fill(magnification);
    await surface.locator('.simulation-view').scrollIntoViewIfNeeded();
    await page.evaluate(
      () =>
        new Promise<void>((done) =>
          requestAnimationFrame(() => requestAnimationFrame(() => done())),
        ),
    );
    await page.screenshot({ path: test.info().outputPath(value + '.png') });
  }
}

async function openRoundedStudy(page: Page, dir: string, name: string) {
  await page.goto('/');
  await create(page, 'cad');
  await cadReady(page);
  const insert = async () => {
    await page.getByLabel('STEP file', { exact: true }).setInputFiles(dir + '/' + name + '.step');
    await page.getByText('Insert body', { exact: true }).click();
    await cadReady(page);
  };
  if (process.env.CAD_READOPT_CHECK === '1') {
    const count = async () =>
      ((await nativeArtifact(page)).draft.content as CadDocument).bodies.length;
    const initial = await count();
    await insert();
    await expect.poll(count).toBe(initial + 1);
    await undoStudyAdoption(page);
    await expect.poll(count).toBe(initial);
    await insert();
    await expect.poll(count).toBe(initial + 1);
  } else await insert();
  const cad = (await nativeArtifact(page)).draft.content as CadDocument;
  await save(page, 1);
  await page.reload();
  await cadReady(page);
  const surface = page.getByRole('region', { name: 'Structural analysis' });
  const type = page.getByLabel('Artifact type', { exact: true });
  if (!(await type.isVisible()))
    await page.getByRole('button', { name: 'Toggle library', exact: true }).click();
  await type.selectOption('simulation');
  const part = page.getByLabel('Part to analyse', { exact: true });
  const choice = part.locator('option').filter({ hasText: name });
  await part.selectOption((await choice.getAttribute('value'))!);
  await page.getByRole('button', { name: '＋ New artifact' }).click();
  await expect(surface.getByText('Click faces in the view to select them.')).toBeVisible({
    timeout: 120000,
  });

  return { cad, surface };
}
for (const name of ['cross0', 'multi0', 'double0'])
  test('graded free wall ' + name, async ({ page }) => {
    const dir = process.env.CAD_ROUND_MULTI_DIR;
    const results = process.env.CAD_GRADED_DIR;
    test.skip(!dir || !results, 'graded.py and original STEP required');
    test.setTimeout(600000);
    const surface = await setupEndStudy(page, dir!, roundedCases.find((row) => row[0] === name)!);
    const summary = surface.locator('summary').filter({ hasText: '隅Rの検証' });
    await summary.click({ timeout: 90000 });
    const panel = summary.locator('..');
    const input = panel.getByLabel('検算用データ');
    if (name === 'cross0') {
      await input.setInputFiles({
        name: 'invalid.json',
        mimeType: 'application/json',
        buffer: Buffer.from('{}'),
      });
      await expect(panel.getByRole('status')).toContainText('一致しません');
    }
    await input.setInputFiles(results + '/' + name + '.graded.json');
    await expect(panel.getByRole('status')).toHaveText('検算完了', { timeout: 240000 });
    await saveGradedReport(page, panel, name);
  });

for (const name of ['multi0', 'double0', 'cross0'])
  test('live independent end traction ' + name, async ({ page }) => {
    const dir = process.env.CAD_ROUND_MULTI_DIR;
    test.skip(!dir || !process.env.CAD_GRADED_CASES, 'NGSolve service and original STEP required');
    test.setTimeout(1800000);
    const surface = await setupEndStudy(page, dir!, roundedCases.find((row) => row[0] === name)!);
    const summary = surface.locator('summary').filter({ hasText: '隅Rの検証' });
    await summary.click({ timeout: 90000 });
    const panel = summary.locator('..');
    const requests: number[] = [];
    page.on('response', (r) => {
      if (r.url().endsWith('/__graded-solve') && r.ok())
        requests.push(r.request().postDataJSON().index);
    });
    await panel.getByRole('button', { name: '独立メッシュで再解析' }).click();
    const status = panel.getByRole('status');
    await expect(status).toHaveText(/再解析中|検算中|独立再解析完了/);
    await expect(status).not.toHaveText(/再解析中|検算中/, { timeout: 1650000 });
    await expect(status).toHaveText('独立再解析完了');
    expect(requests).toEqual([0, 1, 2, 3, 4, 5]);
    const report = await saveGradedReport(page, panel, name);
    expect(report.solver).toBe('NGSolve');
    for (const e of report.errors) expect(Math.abs(e)).toBeLessThanOrEqual(0.02);
    for (const [i, side] of report.sides.entries()) {
      for (const c of side.changes) expect(c).toBeLessThanOrEqual(0.02);
      expect(report.factors[i][0]).toBeCloseTo(250 / side.last.vm, 8);
      expect(report.factors[i][1]).toBeCloseTo(250 / side.last.principal, 8);
    }
  });
async function saveGradedReport(
  page: Page,
  panel: import('@playwright/test').Locator,
  name: string,
) {
  const download = page.waitForEvent('download');
  await panel.getByText('検算結果を保存').click();
  const file = test.info().outputPath('result.json');
  await (await download).saveAs(file);
  const { readFile } = await import('node:fs/promises');
  const result = JSON.parse(await readFile(file, 'utf8'));
  expect(result.part).toBe(name);
  for (const pair of result.factors) {
    await expect(panel).toContainText(pair.map((x: number) => x.toFixed(3)).join(' / '));
  }
  await panel.screenshot({ path: test.info().outputPath('panel.png') });
  await page.screenshot({ path: test.info().outputPath('editor.png') });
  await expect(panel).not.toContainText('保留');
  return result;
}

for (const native of [false, true])
  for (const shape of native ? ['bar', 'multi1', 'boundary'] : ['bar', 'multi1'])
    test(
      (native ? 'NGSolve' : 'Netgen') + ' edited SIMP independent analysis ' + shape,
      async ({ page }) => {
        if (process.env.CAD_CAPTURE_STEP) {
          const { writeFile } = await import('node:fs/promises');
          let seq = 0;
          page.on('response', async (response) => {
            if (response.url().endsWith('/__step-study')) {
              // The detail test records its two completed pages directly. Cancelled
              // requests may have headers but no retrievable Chromium body.
              if (response.request().postDataJSON()?.surfacePage) return;
              const k = seq++;
              await writeFile(test.info().outputPath('step' + k + '.json'), await response.body());
            }
          });
        }
        const compare = shape === 'boundary';
        const bar = compare || shape === 'bar';
        const dir = bar ? process.env.SIMP_TEST_DIR : process.env.CAD_ROUND_MULTI_DIR;
        test.skip(
          !dir || (native && !process.env.FEM_STEP_SERVICE),
          'SIMP or L STEP and configured solver required',
        );
        test.setTimeout(
          process.env.CAD_CUBIC_CONTROL || process.env.CAD_STEP_SERIES ? 3400000 : 1200000,
        );
        const { cad } = await openRoundedStudy(page, dir!, compare ? 'bar' : shape);
        const empty = await nativeArtifact(page);
        const { doc } = optimizationFixture();
        doc.source = (empty.draft.content as SimulationDocument).source;
        const body = cad.bodies.find((b) => b.id === doc.source.bodyId)!;
        const hash = cad.assets.find((a) => a.kind === 'normalized-brep')!.sha256;
        const pull = doc.loads[0]!;
        if (pull.kind !== 'force') throw Error('load');
        for (const [i, load] of [doc.constraints[0]!, pull].entries())
          if ('targets' in load)
            for (const t of load.targets) {
              t.ref.featureId = body.resultFeatureId!;
              if (!bar) t.ref.hint = { centroid: [33.7589417, 5.8192063, i ? 0 : 5], size: 192 };
              t.ref.name = [
                [
                  'brep',
                  hash,
                  [...t.ref.hint.centroid, t.ref.hint.size].map((x) => x.toFixed(7)).join(','),
                ],
              ];
            }
        doc.name = bar ? 'SIMP 79.60%' : 'L tension';
        doc.materials[0]!.youngsModulus = bar ? 196000 : 72000;
        doc.materials[0]!.poissonsRatio = bar ? 0.3 : 0;
        pull.force = bar ? [620, 0, 0] : [0, 0, -370];
        doc.mesh.size = bar
          ? native
            ? process.env.CAD_LARGE_VIEW
              ? 2.6
              : 3.4
            : 17
          : native
            ? 2.4
            : 2 * Math.SQRT2;
        doc.mesh.minSize = doc.mesh.size * (bar && !native ? 0.8 : 0.6);
        const surface = await saveEndStudy(page, doc, empty);
        const panel = surface.locator('.simulation-strength-study');
        await panel
          .getByText('現在の条件で独立再メッシュ・安全率', { exact: true })
          .click({ timeout: 180000 });
        for (const [label, value] of [
          ['降伏耐力 MPa', '275'],
          ['脆性引張強度 MPa', '340'],
          ['要求安全率', '2.5'],
          ['強度の出典', 'Synthetic test data'],
          ['温度・使用条件', '20°C, static tension'],
        ])
          await panel.getByLabel(label).fill(value);
        await panel.getByRole('checkbox').check();
        if (native) {
          await panel.getByText('曲面STEPのサーバー解析').click({ timeout: 15000 });
          await panel
            .getByRole('button', {
              name: compare ? 'STEPを送信して境界誤差を比較' : 'STEPを送信してNGSolveで再解析',
            })
            .click();
        } else await panel.getByRole('button', { name: '現在のスタディを再解析' }).click();
        await expect(panel.getByRole('status')).not.toHaveText(/^(解析中|NGSolve [1-4] )/, {
          timeout: 1000000,
        });
        await expect(panel.getByRole('status')).toHaveText('解析完了', { timeout: 5000 });
        const href = await panel.getByRole('link').getAttribute('href');
        const data = JSON.parse(decodeURIComponent(href!.split(',')[1]));
        const { writeFile } = await import('node:fs/promises');
        await writeFile(test.info().outputPath('result.json'), JSON.stringify(data, null, 2));
        await panel
          .locator('summary')
          .first()
          .evaluate((el) => el.scrollIntoView({ block: 'start' }));
        await page.screenshot({ path: test.info().outputPath('editor.png') });
        await panel.getByRole('link').evaluate((el) => el.scrollIntoView({ block: 'end' }));
        await page.screenshot({ path: test.info().outputPath('panel.png') });
        if (native && shape === 'bar' && process.env.CAD_LARGE_VIEW)
          return (await import('./cae-followup')).verifyFollowup(page, panel, test.info());
        expect(data.holds, JSON.stringify(data.failure ?? data.changes)).toEqual([]);
        expect(data.levels).toHaveLength(3);
        expect(data.builds.solver).toContain(native ? 'NGSolve' : 'geometry-fem');
        expect(data.material).toEqual(doc.materials[0]);
        expect(data.loads).toEqual(doc.loads);
        expect(data.constraints).toEqual(doc.constraints);
        const last = data.levels.at(-1);
        expect(last.metrics['reaction-force']).toBeCloseTo(bar ? 620 : 370, 3);
        expect(data.yield.factor).toBeCloseTo(275 / last.metrics['max-von-mises'], 8);
        expect(data.brittle.factor).toBeCloseTo(340 / last.trace[4], 8);
        await expect(panel).toContainText(data.yield.factor.toFixed(3));
        await expect(panel).toContainText(data.brittle.factor.toFixed(3));
        if (compare) {
          expect(data.comparisons).toHaveLength(4);
          const section = panel.getByRole('region', { name: '境界比較' });
          await panel.getByRole('status').evaluate((el) => el.scrollIntoView({ block: 'start' }));
          await page.screenshot({ path: test.info().outputPath('base.png') });
          for (const [i, limit] of [0.1, 0.3, 0.05, 0.3].entries()) {
            const row = data.comparisons[i];
            expect(row.limit).toBe(limit);
            expect(row.shear).toBe(i === 3);
            const trial = row.assessment;
            expect(trial, row.error).toBeTruthy();
            expect(trial.input).toBe(data.input);
            expect(trial.material).toEqual(data.material);
            expect(trial.constraints).toEqual(data.constraints);
            expect(trial.loads).toEqual(data.loads);
            for (const [j, l] of trial.levels.entries()) {
              expect(l.boundaryAudit.originalMesh).toBe(data.levels[j].boundaryAudit.referenceHash);
              expect(l.boundaryAudit.deviation).toBeGreaterThan(0);
              expect(l.boundaryAudit.deviation).toBeLessThanOrEqual(limit);
              expect(l.metrics['reaction-force']).toBeCloseTo(620, 3);
            }
            const view = section.locator('div').nth(i);
            for (const x of Object.values(trial.boundary.relative) as number[])
              await expect(view).toContainText((x * 100).toFixed(3) + '%');
            expect(trial.boundary.pass).toEqual({
              vonMises: true,
              principal: true,
              displacement: i !== 1,
            });
            if (i === 1) {
              expect(trial.yield.factor).toBeUndefined();
              expect(trial.brittle.factor).toBeUndefined();
              await expect(view).toContainText('超過');
            } else {
              expect(trial.holds).toEqual([]);
              const lastTrial = trial.levels.at(-1);
              expect(trial.yield.factor).toBeCloseTo(275 / lastTrial.metrics['max-von-mises'], 8);
              expect(trial.brittle.factor).toBeCloseTo(340 / lastTrial.trace[4], 8);
              if (row.shear) {
                expect(lastTrial.boundaryAudit.deviation).toBeGreaterThan(0.29);
                expect(Math.abs(trial.boundary.volumeDeltaMm3.at(-1))).toBeLessThan(0.001);
              }
              await expect(view).toContainText(trial.yield.factor.toFixed(3));
              await expect(view).toContainText(trial.brittle.factor.toFixed(3));
            }
            await view.evaluate((el) => el.scrollIntoView({ block: 'center' }));
            await page.screenshot({
              path: test.info().outputPath('limit-' + limit + (row.shear ? '-shear' : '') + '.png'),
            });
          }
        }
        if (compare && process.env.CAD_VIEW_CHECK) {
          const trial = data.comparisons[1].assessment;
          for (const result of [data, trial]) {
            expect(result.display).toMatchObject({
              provenance: 'solver',
              inputHash: result.input,
              frameId: result.levels.at(-1).boundaryAudit.referenceHash,
              coordinates: 'world-mm',
              location: 'element-side-p2',
            });
          }
          expect(data.comparisons[0].assessment.display.provenance).toBe('missing');
          await inspectWorkspace(
            page,
            test.info(),
            data.levels.at(-1),
            trial.levels.at(-1),
            trial.boundary.relative.displacement,
          );
        }
        if (compare && process.env.CAD_FOLLOWUP)
          await (await import('./cae-followup')).verifyFollowup(page, panel, test.info());
        if (compare && process.env.CAD_CONTROL_DIR) {
          // The follow-up checks above leave this section open.
          if (!process.env.CAD_FOLLOWUP) await panel.getByText('79.60% 独立CAD比較').click();
          if (process.env.CAD_STEP_SERIES) {
            await verifyStepSeries(page, panel, test.info());
            return;
          }
          if (process.env.CAD_CUBIC_CONTROL) {
            await panel.getByLabel('変位要素と分割').selectOption('3');
            await panel.getByRole('button', { name: '変更STEP生成と再メッシュ' }).click();
            await expect(panel.getByText('独立CAD比較完了')).toBeVisible({ timeout: 2200000 });
            const target = panel.getByText('独立CADと節点移動の全段を保存');
            const audit = JSON.parse(
              decodeURIComponent((await target.getAttribute('href'))!.split(',')[1]!),
            );
            await writeFile(test.info().outputPath('cubic.json'), JSON.stringify(audit));
            expect(audit.rows).toHaveLength(6);
            for (const variant of audit.rows.slice(1)) {
              expect(variant.pairs).toHaveLength(3);
              for (const pair of variant.pairs) {
                for (const metrics of [pair.step, pair.nodes]) {
                  expect(metrics.stiffness * metrics.displacement).toBeCloseTo(620, 4);
                  expect(metrics.vmPoint).toHaveLength(3);
                  expect(metrics.principalPoint).toHaveLength(3);
                  expect(metrics.displacementPoint).toHaveLength(3);
                }
              }
            }
            for (const row of audit.rows) {
              expect(row.correspondence.within).toBe(true);
              expect(row.rows).toHaveLength(3);
              for (const r of row.rows) {
                expect(r.reaction[0]).toBeCloseTo(-620, 4);
                expect(r.displacementOrder).toBe(3);
              }
            }
            await expect(panel.getByText(/体積補償 0.3 mm/)).toContainText(
              '連続2段と基準差が2%以内',
            );
            await expect(panel.getByText(/収縮 0.3 mm/)).toContainText('2%超過・判定保留');
            await target.evaluate((el) => el.scrollIntoView({ block: 'end' }));
            await page.screenshot({ path: test.info().outputPath('cubic.png') });
            return;
          }
          const ready = page.waitForResponse((r) => r.url().endsWith('/__cad-audit'), {
            timeout: 180000,
          });
          await panel.getByRole('button', { name: '変更STEP生成と再メッシュ' }).click();
          const response = await ready;
          expect(response.ok()).toBeTruthy();
          const audit = await response.json();
          expect(audit.cadSamples).toHaveLength(6);
          expect(audit.reaction[0]).toBeCloseTo(-620, 4);
          await writeFile(test.info().outputPath('audit.json'), JSON.stringify(audit));
          await panel.getByText('基準 2 / 6').scrollIntoViewIfNeeded();
          await page.screenshot({ path: test.info().outputPath('audit.png') });
          await panel.getByRole('button', { name: '比較を中止' }).click();
          await expect(panel.getByText('中止', { exact: true })).toBeVisible();
        }
        if (compare) {
          await panel.getByLabel('き裂条件').selectOption('cracked');
          await panel.getByRole('checkbox').check();
          await expect(panel).toContainText('き裂あり。未き裂材');
          const after = JSON.parse(
            decodeURIComponent(
              (await panel.getByRole('link').getAttribute('href'))!.split(',')[1]!,
            ),
          );
          expect(after.yield.factor).toBeUndefined();
          expect(after.brittle.factor).toBeUndefined();
          expect(after.comparisons.every((row: { assessment?: unknown }) => !row.assessment)).toBe(
            true,
          );
        }
        if (!bar) expect(last.metrics['max-von-mises']).toBeCloseTo(370 / 192, 2);
        await panel.getByLabel('降伏耐力 MPa').fill('1');
        await expect(panel).toContainText('判定保留');
        if (compare && process.env.CAD_VIEW_CHECK) {
          const saved = (await nativeArtifact(page)).draft.content;
          await page.reload();
          await expect(panel.locator('summary').first()).toBeVisible({ timeout: 120000 });
          await panel.locator('summary').first().click();
          await expect(panel.getByRole('button', { name: '解析結果を3Dで確認' })).toHaveCount(0);
          if (process.env.CAD_FOLLOWUP) {
            await panel.getByText('解析結果の保存・復元').click();
            let requests = 0;
            page.on('request', (r) => {
              if (r.url().endsWith('/__step-study')) requests++;
            });
            await panel.getByText('解析結果を復元', { exact: true }).click();
            await expect(panel).toContainText('保存結果を復元（再求解なし）', { timeout: 20000 });
            await expect(panel.getByRole('button', { name: '解析結果を3Dで確認' })).toBeVisible();
            const restored = JSON.parse(
              decodeURIComponent(
                (await panel.getByRole('link').getAttribute('href'))!.split(',')[1],
              ),
            );
            expect(restored).toEqual(data);
            await panel.getByRole('button', { name: '解析結果を3Dで確認' }).click();
            const workspace = page.getByRole('dialog', { name: '解析結果の3D表示' });
            await workspace.getByLabel('表示する物理量').selectOption('split');
            for (const option of ['1', '2']) {
              await workspace.getByLabel('比較先 B').selectOption(option);
              await expect(workspace.locator('canvas')).toHaveCount(2);
              await page.screenshot({
                path: test.info().outputPath('restored-' + option + '.png'),
              });
            }
            await page.keyboard.press('Escape');
            expect(requests).toBe(0);
            await (await import('./cae-followup')).rejectIncompleteArchive(panel);
            await panel.getByText('保存結果を削除').click();
            await expect(panel).toContainText('削除済み');
          }
          expect((await nativeArtifact(page)).draft.content).toEqual(saved);
        }
      },
    );

for (const bore of [false, true])
  test(
    bore
      ? 'placed STEP bore constraint preserves equilibrium'
      : 'placed STEP side load preserves equilibrium in the editor',
    async ({ page }) => {
      const dir = process.env.CAD_POSE_DIR;
      const stepped = bore && process.env.CAD_STEPPED_BORE === '1';
      test.skip(!dir || !process.env.FEM_STEP_SERVICE, 'STEP fixture and solver required');
      test.setTimeout(600000);
      await page.goto('/');
      await create(page, 'cad');
      await cadReady(page);
      await page
        .getByLabel('STEP file', { exact: true })
        .setInputFiles(dir + (bore ? '/bore.step' : '/side.step'));
      await page.getByText('Insert body', { exact: true }).click();
      await cadReady(page);
      const record = await nativeArtifact(page);
      const cad = record.draft.content as CadDocument;
      const placed = cad.features.find((f) => f.type === 'transform');
      if (placed?.type !== 'transform') throw Error('placement');
      placed.args.translation = position(20, 10, 5);
      placed.args.rotation = [0, 0, Math.SQRT1_2, Math.SQRT1_2];
      await importJson(page, 'placed.json', { ...record, name: 'Placed test' });
      await expect(page.getByLabel('Artifact name')).toHaveValue('Placed test');
      await cadReady(page);
      await save(page, 1);
      await page.reload();
      await cadReady(page);
      const type = page.getByLabel('Artifact type', { exact: true });
      if (!(await type.isVisible()))
        await page.getByRole('button', { name: 'Toggle library', exact: true }).click();
      await type.selectOption('simulation');
      await page.getByRole('button', { name: '＋ New artifact' }).click();
      await expect(page.getByText('Click faces in the view to select them.')).toBeVisible({
        timeout: 120000,
      });
      const empty = await nativeArtifact(page);
      const { doc } = optimizationFixture();
      doc.source = (empty.draft.content as SimulationDocument).source;
      const hash = cad.assets.find((a) => a.kind === 'normalized-brep')!.sha256;
      for (const [i, action] of [doc.constraints[0]!, doc.loads[0]!].entries()) {
        if (!('targets' in action)) throw Error('targets');
        if (stepped && i === 0) action.targets.push(structuredClone(action.targets[0]!));
        for (const [index, t] of action.targets.entries()) {
          t.ref.featureId = placed.id;
          t.ref.hint =
            stepped && i === 0
              ? { centroid: [13, 16, index ? 9.5 : 6.5], size: (index ? 27 : 18) * Math.PI }
              : bore
                ? { centroid: i ? [6, 20, 8] : [13, 16, 8], size: i ? 120 : 36 * Math.PI }
                : { centroid: [i ? 12 : 20, 16, 8], size: 72 };
          t.ref.name = [
            [
              'brep',
              hash,
              [...t.ref.hint.centroid, t.ref.hint.size].map((v) => v.toFixed(7)).join(','),
            ],
          ];
        }
      }
      const load = doc.loads[0]!;
      if (load.kind !== 'force') throw Error();
      load.force = bore ? [0, 0, -100] : [-90, 0, 0];
      doc.mesh.size = stepped ? 2 : 2.8;
      doc.mesh.minSize = stepped ? 1.2 : 1.68;
      doc.materials[0]!.youngsModulus = 196000;
      const spring = bore && process.env.CAD_SPRING_CHECK === '1';
      const graded = spring || (bore && process.env.CAD_RIM_CHECK === '1');
      doc.materials[0]!.poissonsRatio = graded ? 0.3 : 0;
      if (graded) {
        doc.mesh.minSize = spring ? 0.65 : 0.95;
        doc.mesh.size = spring ? 1 : 2;
        if (stepped && spring) {
          doc.mesh.size = 1.25;
          doc.mesh.minSize = 0.8125;
          doc.studies[0]!.convergence.levels = 4;
        }
      }
      if (stepped && process.env.CAD_REASSIGN_CHECK) {
        const fixed = doc.constraints[0]!;
        const expected = structuredClone([fixed, load]);
        fixed.targets.splice(1);
        const old = fixed.targets[0]!.ref;
        old.hint = { centroid: [13, 16, 8], size: 36 * Math.PI };
        old.name = [['brep', hash, [13, 16, 8, 36 * Math.PI].map((v) => v.toFixed(7)).join(',')]];
        const view = await saveEndStudy(page, doc, empty);
        const item = view.getByRole('listitem', { name: fixed.name, exact: true });
        await expect(item).toContainText('1 not found on the shown shape');
        await view.getByText('Find faces by area or centroid').click();
        const search = view.getByRole('searchbox', { name: 'Face filter (mm² or mm)' });
        for (const area of [18 * Math.PI, 27 * Math.PI]) {
          await search.fill(area.toFixed(4).slice(0, -1));
          await view.getByRole('button', { name: new RegExp(area.toFixed(5) + ' mm²') }).click();
        }
        await item.getByRole('button', { name: 'Use selected faces' }).click();
        await expect(item).toContainText('2 faces');
        await expect(item).not.toContainText('not found');
        await save(page, 2);
        await page.reload();
        await expect(item).toContainText('2 faces');
        await expect(item).not.toContainText('not found');
        const restored = (await nativeArtifact(page)).draft.content as SimulationDocument;
        const applied = restored.constraints[0]!;
        expect(restored.loads[0]).toEqual(expected[1]);
        expect(applied.id).toEqual(fixed.id);
        expect(applied.targets.map((t) => t.ref.name)).toEqual(
          (expected[0] as typeof fixed).targets.map((t) => t.ref.name),
        );
        const { writeFile } = await import('node:fs/promises');
        await writeFile(
          test.info().outputPath('reassigned.json'),
          JSON.stringify([applied, restored.loads[0]]),
        );
        return;
      }
      const panel = (await saveEndStudy(page, doc, empty)).locator('.simulation-strength-study');
      await panel.getByText('現在の条件で独立再メッシュ・安全率', { exact: true }).click();
      await panel.getByText('曲面STEPのサーバー解析').click();
      if (spring) {
        test.setTimeout(process.env.CAD_SEAT_COMPARE ? 2400000 : 1500000);
        await panel.getByText('円筒面の分布ばね支持（完全固定とは別条件）').click();
        await panel.getByLabel('中央の支持剛性').fill('50000');
        await panel.getByLabel('降伏耐力 MPa').fill('250');
        await panel.getByLabel('脆性引張強度 MPa').fill('400');
        await panel.getByLabel('強度の出典').fill('合成値・対照試験専用');
        await panel.getByLabel('温度・使用条件').fill('20°C 静的・分布ばね支持');
        await panel.getByLabel('材料強度と静的評価の適用条件を確認').check();
      }
      await panel
        .getByRole('button', {
          name: spring
            ? process.env.CAD_SEAT_COMPARE
              ? 'STEPを送信して分布ばね支持の境界誤差を比較'
              : 'STEPを送信して分布ばね支持で再解析'
            : graded
              ? 'STEPを送信して円形拘束縁を局所細分化・比較'
              : 'STEPを送信して境界誤差を比較',
        })
        .click();
      await expect(panel.getByRole('status')).toHaveText('解析完了', {
        timeout: spring ? (process.env.CAD_SEAT_COMPARE ? 2100000 : 1200000) : 300000,
      });
      const data = JSON.parse(
        decodeURIComponent((await panel.getByRole('link').getAttribute('href'))!.split(',')[1]!),
      );
      await (
        await import('node:fs/promises')
      ).writeFile(test.info().outputPath('study.json'), JSON.stringify(data));
      for (const l of data.levels) {
        if (bore) {
          expect(l.metrics['reaction-force']).toBeCloseTo(100, 4);
          expect(
            Math.abs(l.boundaryAudit.targets[0].area / ((stepped ? 45 : 36) * Math.PI) - 1),
          ).toBeLessThan(0.001);
        } else {
          expect(l.metrics['max-von-mises']).toBeCloseTo(1.25, 5);
          expect(l.metrics['max-displacement']).toBeCloseTo(10 / 196000, 9);
        }
        for (const [i, m] of l.boundaryAudit.appliedMoment.entries())
          expect(m + l.boundaryAudit.reactionMoment[i]).toBeCloseTo(0, 5);
      }
      if (spring) {
        await panel.getByRole('status').evaluate((el) => el.scrollIntoView({ block: 'start' }));
        await panel.screenshot({ path: test.info().outputPath('spring.png') });
        await page.screenshot({ path: test.info().outputPath('spring-editor.png') });
        expect(data.builds.mesher).toContain('分布ばね支持');
        if (stepped) {
          if (process.env.CAD_SEAT_COMPARE) {
            expect(data.comparisons).toHaveLength(4);
            for (const row of data.comparisons) {
              if (row.error) {
                expect(row.assessment).toBeUndefined();
                expect(row.limit).toBe(0.3);
                continue;
              }
              for (const l of row.assessment.levels)
                expect(l.boundaryAudit.clearance.transition.profile).toBe('cubic-distance');
              if (row.limit <= 0.1) expect(row.assessment.holds).toEqual([]);
              if (row.assessment.holds.length) expect(row.assessment.yield.factor).toBeUndefined();
            }
          }
          expect(data.levels).toHaveLength(4);
          expect(data.builds.mesher).toContain('三次変位');
          for (const i of [2, 3]) {
            const a = data.levels[i - 1],
              b = data.levels[i];
            for (const key of ['max-von-mises', 'max-displacement'])
              expect(Math.abs(a.metrics[key] / b.metrics[key] - 1)).toBeLessThanOrEqual(0.02);
            expect(Math.abs(a.trace[4] / b.trace[4] - 1)).toBeLessThanOrEqual(0.02);
          }
          expect(data.holds).toEqual([]);
          expect(data.yield.factor).toBeCloseTo(250 / data.levels[3].metrics['max-von-mises'], 6);
          expect(data.brittle.factor).toBeCloseTo(400 / data.levels[3].trace[4], 6);
          return;
        }
        expect(data.holds).toEqual([]);
        expect(data.yield.factor).toBeCloseTo(18.783, 3);
        expect(data.brittle.factor).toBeCloseTo(34.919, 3);
        expect(data.levels).toHaveLength(3);
        expect(data.levels.at(-1).metrics['max-von-mises']).toBeCloseTo(13.31, 1);
        return;
      }
      expect(data.comparisons).toHaveLength(4);
      for (const row of data.comparisons) {
        if (!bore) expect(row.error).toBeUndefined();
        else {
          if (stepped && row.contact) {
            expect(row.error).toContain('境界接触または分離未確認');
            expect(row.assessment).toBeUndefined();
            continue;
          }
          if (graded && row.limit === 0.3) {
            expect(row.error).toContain('境界接触または分離未確認');
            expect([...row.contact.faces].sort()).toEqual([5, 7]);
            expect(row.contact.start).toHaveLength(12);
            expect(row.contact.end).toHaveLength(12);
            expect(row.assessment).toBeUndefined();
            expect(row.levels).toBeUndefined();
            continue;
          }
          expect(row.error).toContain('基準解が未確定');
          expect(row.assessment).toBeUndefined();
          expect(row.levels).toHaveLength(3);
          for (const [i, l] of row.levels.entries()) {
            expect(l.boundaryAudit.targets).toEqual(data.levels[i].boundaryAudit.targets);
            expect(l.metrics['reaction-force']).toBeCloseTo(100, 4);
            for (const [j, m] of l.boundaryAudit.appliedMoment.entries())
              expect(m + l.boundaryAudit.reactionMoment[j]).toBeCloseTo(0, 5);
          }
        }
      }
      if (bore)
        await panel
          .getByRole('region', { name: '境界比較' })
          .screenshot({ path: test.info().outputPath('hold.png') });
      await page.screenshot({ path: test.info().outputPath(bore ? 'bore.png' : 'placed.png') });
    },
  );

test('reconfirm the joint after changing bar length and Undo', async ({ page }) => {
  const surface = await analysePlate(page, twoBars(undefined, true));
  const ready = async () =>
    expect(surface.getByText('Click faces in the view to select them.')).toBeVisible({
      timeout: 90000,
    });
  await ready();
  await surface.getByLabel('Analyse right', { exact: true }).check();
  const bonds = surface.getByRole('group', { name: 'Bonds' });
  const taken = bonds.getByRole('list', { name: 'Bonds taken' }).getByRole('listitem');
  const confirm = async () => {
    await bonds.getByRole('button', { name: 'Find bond candidates', exact: true }).click();
    await bonds.getByRole('button', { name: 'Take', exact: true }).click();
    await expect(taken).toHaveCount(1);
  };
  await confirm();
  const nav = page.getByRole('navigation', { name: 'Artifacts', exact: true });
  const open = async (name: RegExp) => {
    if (!(await nav.isVisible()))
      await page.getByRole('button', { name: 'Toggle library', exact: true }).click();
    await nav.getByRole('button', { name }).click();
  };
  await open(/Plate/);
  await cadReady(page);
  if (!(await page.getByRole('list', { name: 'Parameters' }).isVisible()))
    await page.getByRole('button', { name: 'Toggle Elements', exact: true }).click();
  await page
    .getByRole('list', { name: 'Parameters' })
    .getByRole('button', { name: /Span/ })
    .click();
  const value = page.locator('.cad-inspector').getByLabel('Value (mm)');
  if (!(await value.isVisible()))
    await page.getByRole('button', { name: 'Toggle Inspector', exact: true }).click();
  await value.fill('120');
  await value.press('Enter');
  await cadReady(page);
  await save(page, 2);
  await open(/Structural analysis/);
  await ready();
  const version = surface.getByLabel('CAD version', { exact: true });
  const change = async () => {
    page.once('dialog', (dialog) => dialog.accept());
    await version.selectOption({ label: 'v2' });
    await expect(taken).toHaveCount(0);
    await expect(version.locator('option:checked')).toHaveText('v2');
    await ready();
  };
  await change();
  const undo = page.getByRole('button', { name: 'Undo', exact: true });
  if (!(await undo.isVisible()))
    await page.getByRole('button', { name: 'More artifact actions', exact: true }).click();
  await undo.click();
  await page.keyboard.press('Escape');
  await expect(version.locator('option:checked')).toHaveText('v1');
  await expect(taken).toHaveCount(1);
  await change();
  await confirm();
  await page.reload();
  await ready();
  await expect(version.locator('option:checked')).toHaveText('v2');
  await expect(taken).toHaveCount(1);
});

for (const conformal of ['chain', true, false])
  test(
    conformal === 'chain'
      ? 'placed mixed three STEP chain'
      : conformal
        ? 'conformal rounded STEP joint'
        : 'rebond independently rounded STEP bodies and remesh after reload',
    async ({ page }) => {
      test.setTimeout(
        process.env.CAD_COUPLED_SERIES || process.env.CAD_HISTORY_SOAK ? 1500000 : 600000,
      );
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text());
      });
      const dir = process.env.CAD_ROUND_MULTI_DIR;
      test.skip(!dir, 'round-multi.py fixtures required');
      const { readFile, writeFile } = await import('node:fs/promises');
      await page.goto('/');
      await create(page, 'cad');
      await cadReady(page);
      const chain = conformal === 'chain';
      if (chain && process.env.CAD_NOTCH_CHECK) test.setTimeout(1500000);
      for (const i of chain ? [0, 1, 0] : [0, 1]) {
        await page
          .getByLabel('STEP file', { exact: true })
          .setInputFiles(dir + '/joint' + i + '0.step');
        await page.getByText('Insert body', { exact: true }).click();
        await cadReady(page);
      }
      const record = await nativeArtifact(page);
      const cad = record.draft.content as CadDocument;
      const gap = process.env.CAD_GAP_CHECK && !chain;
      if (gap) {
        const placed = cad.features.find((f) => f.id === cad.bodies[1]!.resultFeatureId);
        if (placed?.type !== 'transform') throw Error('gap placement');
        placed.args.translation = position(0.2, 0, 0);
        await importJson(page, 'gap.json', { ...record, name: 'Separated pair' });
        await expect(page.getByLabel('Artifact name')).toHaveValue('Separated pair');
        await cadReady(page);
      }
      if (chain) {
        const placed = cad.features.find((f) => f.id === cad.bodies[2]!.resultFeatureId);
        if (placed?.type !== 'transform') throw Error('placement');
        placed.args.translation = position(40, 0, 0);
        await importJson(page, 'chain.json', { ...record, name: 'Three body chain' });
        await expect(page.getByLabel('Artifact name')).toHaveValue('Three body chain');
        await cadReady(page);
      }
      await save(page, 1);
      await page.reload();
      await cadReady(page);
      if (!(await page.getByLabel('Artifact type', { exact: true }).isVisible()))
        await page.getByRole('button', { name: 'Toggle library', exact: true }).click();
      await page.getByLabel('Artifact type', { exact: true }).selectOption('simulation');
      await page.getByRole('button', { name: '＋ New artifact' }).click();
      const surface = page.getByRole('region', { name: 'Structural analysis' });
      await expect(surface.getByText('Click faces in the view to select them.')).toBeVisible({
        timeout: 90000,
      });
      const empty = await nativeArtifact(page);
      const { doc } = optimizationFixture();
      doc.source = (empty.draft.content as SimulationDocument).source;
      const ends = JSON.parse(await readFile(dir + '/ends.json', 'utf8'));

      if (gap) ends[1][0] += 0.2;
      const sleeve = process.env.CAD_SLEEVE_CHECK && !chain;
      const sides: import('@editor-platform/simulation-core').SimulationTarget[] = [];
      doc.schemaVersion = 2;
      doc.bodies = cad.bodies
        .filter((b) => b.id !== doc.source.bodyId)
        .map((b) => ({ bodyId: b.id, materialId: doc.materialId }));
      doc.materials[0]!.poissonsRatio = 0;
      if (process.env.CAD_CORNER_MOTION && gap) {
        doc.materials[0]!.youngsModulus = 2000;
        doc.materials[0]!.poissonsRatio = 0.3;
      }
      if (process.env.CAD_ADAPTIVE_CHECK && gap) {
        doc.materials[0]!.youngsModulus = 180;
        doc.materials[0]!.poissonsRatio = 0.3;
      }
      if (chain) {
        ends[1][0] = 60;
        doc.materials.push({
          ...doc.materials[0]!,
          name: 'Soft steel',
          id: 'soft',
          youngsModulus: 105000,
        });
        doc.bodies.find((b) => b.bodyId === cad.bodies[1]!.id)!.materialId = 'soft';
      }
      for (const [i, a] of [doc.constraints[0]!, doc.loads[0]!].entries()) {
        if (!('targets' in a)) throw Error('targets');
        const b = cad.bodies[chain ? i * 2 : i]!;
        const placed = cad.features.find((f) => f.id === b.resultFeatureId)!;
        const feature = cad.features.find((f) => f.id === placed.inputFeatureIds[0])!;
        if (feature.type !== 'imported') throw Error('import');
        const id = feature.args.brepAssetId;
        const asset = cad.assets.find((x) => x.id === id)!;
        const t = a.targets[0]!;
        if (b.id !== doc.source.bodyId) t.body = b.id;
        t.ref.featureId = placed.id;
        t.ref.name = [
          [
            'brep',
            asset.sha256,
            ends[i].map((x: number) => Number(x.toFixed(7)).toFixed(7)).join(','),
          ],
        ];
        t.ref.hint = { centroid: ends[i].slice(0, 3), size: ends[i][3] };
        const side = structuredClone(t);
        side.ref.name = [
          ['brep', asset.sha256, [0, 0, 3, 36 * Math.PI].map((v) => v.toFixed(7)).join(',')],
        ];
        side.ref.hint = { centroid: [0, 0, 3], size: 36 * Math.PI };
        sides.push(side);
      }
      const bracket = !!process.env.CAD_ROUND_BRACKET;
      if (process.env.CAD_FRONT_SERIES) doc.materials[0]!.youngsModulus = 200000;
      doc.mesh.size = bracket ? 1.65 : 4;
      doc.mesh.minSize = 0.6;
      if (sleeve) {
        doc.mesh.size = 1.4;
        doc.mesh.minSize = 0.7;
        doc.materials[0]!.youngsModulus = 200000;
        doc.bonds = [
          {
            id: 'pin-sleeve',
            name: 'Pin sleeve',
            on: [sides[0]!],
            follower: [sides[1]!],
            tolerance: 0.001,
          },
        ];
      }
      await saveEndStudy(page, doc, empty);
      if (gap) {
        const panel = surface.locator('.simulation-strength-study');
        await panel.getByText('現在の条件で独立再メッシュ・安全率', { exact: true }).click();
        const view = panel.getByText('組立STEPの界面解析').locator('..');
        await panel.getByText('組立STEPの界面解析').click();
        const field = view.getByLabel('組立界面条件');
        const cfg = JSON.parse(await field.inputValue());
        if (process.env.CAD_ADAPTIVE_CHECK) {
          const settings = {
            rigidScan: true,
            movingBody: 1,
            pivot: [4.2, 0, 0],
            axis: [1, 0, 0],
            poses: Array.from({ length: 13 }, (_, i) => [0, 0, 0, i * 15]),
            surfaceLayer: {
              layerMm: 0.5,
              kn: 100,
              kt: 50,
              mu: 0.3,
              sizeMm: 0.16,
              elasticCores: {
                fitGrips: true,
                finiteStrain: true,
                adaptiveCoupling: true,
                projectionBandMm: 0.002,
                reportGap: true,
                maxElasticMm: 0.11,
                sizeMm: 0.5,
                gripsMm: [
                  [
                    [-3, -3, -3],
                    [-1, 3, 3],
                  ],
                  [
                    [5.2, -3, -3],
                    [7, 3, 3],
                  ],
                ],
              },
            },
          };
          const ellipsoid = !!process.env.CAD_ELLIPSOID;
          if (ellipsoid) {
            test.setTimeout(2400000);
            settings.poses.splice(1, 0, [0, 0, 0, 0.01]);
            settings.poses.push([1, 0, 0, 180], [0, 0, 0, 180]);
            settings.surfaceLayer.elasticCores.maxElasticMm = 0.102;
          }
          const levels = ellipsoid
            ? ([
                [0.26, 0.11],
                [0.24, 0.1],
                [0.22, 0.096],
                [0.21, 0.092],
              ] as const)
            : process.env.CAD_COUPLED_SERIES
              ? ([
                  [0.26, 0.091],
                  [0.24, 0.089],
                  [0.23, 0.087],
                ] as const)
              : ([[0.5, 0.16]] as const);
          for (const [core, skin] of levels) {
            settings.surfaceLayer.sizeMm = skin;
            settings.surfaceLayer.elasticCores.sizeMm = core;
            await field.fill(JSON.stringify(settings));
            await view.getByRole('button', { name: '組立解析を実行' }).click();
            await expect(view.getByText('姿勢検査完了')).toBeVisible({ timeout: 590000 });
            const data = JSON.parse(
              decodeURIComponent(
                (await view.getByRole('link').getAttribute('href'))!.split(',')[1]!,
              ),
            );
            await writeFile(
              test.info().outputPath('adaptive-' + core + '.json'),
              JSON.stringify(data),
            );
            expect(data.history).toHaveLength(settings.poses.length);
            for (const [i, state] of data.history.entries()) {
              const result = state.pairs[0].surfaceLayer;
              if (ellipsoid && i === 14) {
                expect(result.sites).toHaveLength(0);
                continue;
              }
              if (ellipsoid) expect(result.deformedPatch.complete).toBe(true);
              expect(result.minimumJacobian).toBeGreaterThan(0);
              expect(result.peakGreenStrainNorm).toBeGreaterThan(0.04);
              expect(result.forceResidual).toBeLessThan(1e-7);
            }
          }
          await view.locator('section summary').last().click();
          await view.screenshot({ path: test.info().outputPath('adaptive.png') });
          return;
        }
        if (process.env.CAD_CORNER_MOTION) {
          test.setTimeout(1500000);
          const poses = [
            [0, -0.3, 0, 0],
            [0, -0.15, 0, 0],
            ...Array.from({ length: 7 }, (_, i) => [0, 0, 0, i * 15]),
            [-0.15, 0, 0, 90],
            [-0.3, 0, 0, 90],
            [-0.3, 0.4, 0, 90],
            [-0.3, 0, 0, 90],
          ];
          for (const [core, skin] of [
            [0.25, 0.1],
            [0.21, 0.084],
            [0.18, 0.072],
            [0.15, 0.06],
          ] as const) {
            await field.fill(
              JSON.stringify({
                rigidScan: true,
                movingBody: 1,
                axis: [0, 0, 1],
                pivot: [0.5, 0.5, 0],
                poses,
                surfaceLayer: {
                  layerMm: 0.35,
                  kn: 100,
                  kt: 50,
                  mu: 0.3,
                  sizeMm: skin,
                  elasticCores: {
                    fitGrips: true,
                    sizeMm: core,
                    maxElasticMm: 0.055,
                    finiteStrain: true,
                    adaptiveCoupling: true,
                    reportGap: true,
                    projectionBandMm: 0.001,
                    gripsMm: [
                      [
                        [-2, -2, -2],
                        [-0.6, 2, 2],
                      ],
                      [
                        [3, -1, -2],
                        [4, 2, 2],
                      ],
                    ],
                  },
                },
              }),
            );
            await view.getByRole('button', { name: '組立解析を実行' }).click();
            await expect(view.getByText('姿勢検査完了')).toBeVisible({ timeout: 400000 });
            const report = JSON.parse(
              decodeURIComponent(
                (await view.getByRole('link').getAttribute('href'))!.split(',')[1]!,
              ),
            );
            await writeFile(
              test.info().outputPath('motion-' + core + '.json'),
              JSON.stringify(report),
            );
            expect(report.history).toHaveLength(poses.length);
            const ids = new Set<number>();
            for (const [index, row] of report.history.entries()) {
              const pair = row.pairs[0];
              const patch = pair.surfaceLayer;
              if (pair.nearestSourcePairs.length === 1) ids.add(pair.nearestSourcePairs[0][0]);
              if (index === 11) {
                expect(patch.sites).toHaveLength(0);
                continue;
              }
              expect(patch.deformedPatch.complete).toBe(true);
              expect(patch.minimumJacobian).toBeGreaterThan(0);
              expect(patch.forceResidual).toBeLessThan(1e-7);
            }
            expect(ids.size).toBeGreaterThanOrEqual(3);
          }
          await view.locator('section summary').last().click();
          const canvas = view.getByRole('img', { name: '変形後の接触面圧の3D表示' }).last();
          await expect(canvas).toBeVisible();
          const pixels = () =>
            canvas.evaluate((element: HTMLCanvasElement) => {
              const context = element.getContext('2d')!;
              const data = context.getImageData(0, 0, element.width, element.height).data;
              let filled = 0,
                red = 0,
                blue = 0;
              for (let i = 0; i < data.length; i += 4) {
                if (data[i + 3]) {
                  filled++;
                  if (data[i]! > data[i + 2]!) red++;
                  else blue++;
                }
              }
              return { filled, red, blue };
            });
          const initial = await pixels();
          expect(initial.red).toBeGreaterThan(50);
          expect(initial.blue).toBeGreaterThan(50);
          const angle = view.getByRole('slider', { name: /方位角/ }).last();
          await angle.press('Home');
          await expect.poll(async () => (await pixels()).filled).not.toBe(initial.filled);
          await angle.press('ArrowRight');
          await angle.press('PageUp');
          await canvas.screenshot({ path: test.info().outputPath('patch.png') });
          await view.screenshot({ path: test.info().outputPath('motion.png') });
          return;
        }
        if (process.env.CAD_FACE_SWITCH_CHECK) {
          await field.fill(
            JSON.stringify({
              rigidScan: true,
              movingBody: 0,
              pivot: [0, 0, 0],
              axis: [0, 0, 1],
              poses: [0, 90, 180, 270, 360].map((angle) => [0, 0, 0, angle]),
            }),
          );
          await view.getByRole('button', { name: '組立解析を実行' }).click();
          await expect(view.getByText('姿勢検査完了')).toBeVisible();
          const report = JSON.parse(
            decodeURIComponent((await view.getByRole('link').getAttribute('href'))!.split(',')[1]!),
          );
          const faces = new Set<number>();
          for (const [index, state] of report.history.entries()) {
            const pair = state.pairs[0];
            expect(pair.distanceMm).toBeCloseTo(0.2, 5);
            expect(pair.changedSourcePairs).toBe(index > 0);
            expect(pair.nearestSourcePairs).toHaveLength(1);
            faces.add(pair.nearestSourcePairs[0][0]);
          }
          expect(faces.size).toBe(4);
          await writeFile(test.info().outputPath('switch.json'), JSON.stringify(report));
          await view.locator('section summary').nth(1).click();
          await page.screenshot({ path: test.info().outputPath('switch.png') });
          await panel.getByText('組立STEPの界面解析').click();
          const wall = panel.getByText('STEPの最小肉厚', { exact: true }).locator('..');
          await panel.getByText('STEPの最小肉厚', { exact: true }).click();
          await wall.getByLabel('必要肉厚 (mm)').fill('1');
          await wall.getByText('STEPを送信して肉厚を検査').click();
          await expect(wall.getByText('肉厚検査完了')).toBeVisible({ timeout: 180000 });
          const data = JSON.parse(
            decodeURIComponent(
              (await wall.getByText('肉厚検査JSON').getAttribute('href'))!.split(',')[1]!,
            ),
          );
          await writeFile(test.info().outputPath('wedge.json'), JSON.stringify(data));
          await page.screenshot({ path: test.info().outputPath('wedge.png') });
          expect(data.conditionalLowerMm).toBe(1);
          expect(errors).toEqual([]);
          return;
        }
        if (process.env.CAD_SPIN_CHECK) {
          await field.fill(
            JSON.stringify({
              rigidScan: true,
              movingBody: 1,
              pivot: [4.2, 0, 0],
              axis: [0, 0, 1],
              poses: Array.from({ length: 13 }, (_, i) => [0, 0, 0, 15 * i]),
              pointContact: { layerMm: 0.3, stiffnessNPerMm: 100, mu: 0.3 },
            }),
          );
          await view.getByRole('button', { name: '組立解析を実行' }).click();
          await expect(view.getByText('姿勢検査完了')).toBeVisible();
          const report = JSON.parse(
            decodeURIComponent((await view.getByRole('link').getAttribute('href'))!.split(',')[1]!),
          );
          await writeFile(test.info().outputPath('spin.json'), JSON.stringify(report));
          expect(report.history.at(-1).pairs[0].pointContact.frictionNmm).toBeCloseTo(
            6 * Math.PI,
            4,
          );
          await view.locator('section summary').last().click();
          await view.screenshot({ path: test.info().outputPath('spin.png') });
          const layer = {
            rigidScan: true,
            movingBody: 1,
            pivot: [4.2, 0, 0],
            axis: [1, 0, 0],
            poses: [0, 0.01, ...Array.from({ length: 36 }, (_, i) => 5 * (i + 1))]
              .map((a) => [0, 0, 0, a])
              .concat([
                [1, 0, 0, 180],
                [0, 0, 0, 180],
              ]),
            surfaceLayer: { layerMm: 0.5, kn: 100, kt: 50, mu: 0.3, sizeMm: 0.16 },
          };
          await field.fill(JSON.stringify(layer));
          await view.getByRole('button', { name: '組立解析を実行' }).click();
          await expect(view.getByText('姿勢検査完了')).toBeVisible();
          const multi = JSON.parse(
            decodeURIComponent((await view.getByRole('link').getAttribute('href'))!.split(',')[1]!),
          );
          await writeFile(test.info().outputPath('layer.json'), JSON.stringify(multi));
          const last = multi.history.at(-3).pairs[0].surfaceLayer;
          expect(last.sites.length).toBeGreaterThan(10);
          expect(Math.abs(last.forceN[0] / 30.350029 - 1)).toBeLessThan(0.02);
          expect(multi.history.at(-2).pairs[0].surfaceLayer.sites).toHaveLength(0);
          const details = view.locator('section details').nth(37);
          await details.locator('summary').click();
          await details.screenshot({ path: test.info().outputPath('layer.png') });
          const coupled = {
            ...layer,
            surfaceLayer: {
              ...layer.surfaceLayer,
              elasticCores: {
                fitGrips: true,
                release: {
                  consistentMass: true,
                  dtSeconds: 1e-8,
                  steps: 200,
                  massTPerMm2: 1e-9,
                  dampingRatio: 0.15,
                },
                sizeMm: 0.24,
                maxElasticMm: 0.02,
                gripsMm: [
                  [
                    [-3, -3, -3],
                    [-1, 3, 3],
                  ],
                  [
                    [5.2, -3, -3],
                    [7, 3, 3],
                  ],
                ],
              },
            },
          };
          const solveRelease = async (size: number) => {
            coupled.surfaceLayer.elasticCores.sizeMm = size;
            await field.fill(JSON.stringify(coupled));
            await view.getByRole('button', { name: '組立解析を実行' }).click();
            await expect(view.getByText('姿勢検査完了')).toBeVisible();
            const report = JSON.parse(
              decodeURIComponent(
                (await view.getByRole('link').getAttribute('href'))!.split(',')[1]!,
              ),
            );
            await writeFile(
              test.info().outputPath('release-' + size + '.json'),
              JSON.stringify(report),
            );
            return report;
          };
          const sizes = process.env.CAD_RELEASE_SERIES ? [0.225, 0.217, 0.21] : [0.24];
          const results = [];
          let previous: number[] = [];
          for (const size of sizes) {
            const report = await solveRelease(size);
            const rows = report.history.at(-2).pairs[0].surfaceLayer.releaseMotion.history;
            expect(rows).toHaveLength(201);
            const energy: number[] = rows.map((row: { bulkNmm: number }, i: number) => {
              expect(rows[i].seconds).toBeCloseTo(i * 1e-8, 14);
              return row.bulkNmm;
            });
            if (previous.length) {
              const diff =
                Math.max(...energy.map((u, i) => Math.abs(u - previous[i]!))) / Math.max(...energy);
              expect(diff).toBeLessThan(0.02);
            }
            previous = energy;
            results.push(report);
          }
          const elastic = results.at(-1);
          await writeFile(test.info().outputPath('elastic.json'), JSON.stringify(elastic));
          const solved = elastic.history.at(-3).pairs[0].surfaceLayer;
          expect(solved.bulkNmm).toBeGreaterThan(0);
          expect(solved.residualMm).toBeLessThan(1e-10);
          expect(solved.reactionsN[0][0]).toBeCloseTo(-solved.forceN[0], 5);
          expect(elastic.history.at(-2).pairs[0].surfaceLayer.bulkNmm).toBe(0);
          await details.locator('summary').click();
          await expect(details.getByText(/両母材/).last()).toBeVisible();
          await details.screenshot({ path: test.info().outputPath('elastic.png') });
          const motion = elastic.history.at(-2).pairs[0].surfaceLayer.releaseMotion;
          expect(motion.initialNmm).toBeCloseTo(solved.bulkNmm + solved.storedNmm, 7);
          expect(motion.history.at(-1).dissipatedNmm).toBeGreaterThan(0);
          const opened = view.locator('section details').nth(38);
          await opened.locator('summary').click();
          await expect(opened.getByText(/完全離間後/).last()).toBeVisible();
          await opened.screenshot({ path: test.info().outputPath('release.png') });
          const finite = {
            ...layer,
            surfaceLayer: {
              ...layer.surfaceLayer,
              elasticCores: {
                ...coupled.surfaceLayer.elasticCores,
                release: undefined,
                sizeMm: 0.5,
                reportGap: true,
                maxElasticMm: 0.075,
                finiteStrain: true,
              },
            },
          };
          await field.fill(JSON.stringify(finite));
          await view.getByRole('button', { name: '組立解析を実行' }).click();
          await expect(view.getByText('姿勢検査完了')).toBeVisible();
          const updated = JSON.parse(
            decodeURIComponent((await view.getByRole('link').getAttribute('href'))!.split(',')[1]!),
          );
          await writeFile(test.info().outputPath('finite.json'), JSON.stringify(updated));
          const moving = updated.history.at(-3).pairs[0].surfaceLayer;
          expect(moving.facetSwitches).toBeGreaterThan(0);
          expect(moving.gapSamples.some((p: number[]) => p[3] > 0)).toBe(true);
          expect(moving.gapSamples.some((p: number[]) => p[3] < 0)).toBe(true);
          expect(moving.forceResidual).toBeLessThan(1e-7);
          await details.locator('summary').click();
          await expect(details.getByText(/有限ひずみ/).last()).toBeVisible();
          await details.screenshot({ path: test.info().outputPath('finite.png') });
          return;
        }
        cfg.path = [0, 0.1, 0.2, 0.201, 0.2, 0.1, 0].map((d) => [-d, 0, 0]);
        await field.fill(JSON.stringify(cfg));
        const run = view.getByRole('button', { name: '組立解析を実行' });
        await run.click();
        await expect(view.getByText('組立解析完了')).toBeVisible();
        const read = async () =>
          JSON.parse(
            decodeURIComponent((await view.getByRole('link').getAttribute('href'))!.split(',')[1]!),
          );
        const data = await read();
        await writeFile(test.info().outputPath('gap.json'), JSON.stringify(data));
        expect(data.discovered.distanceMm).toBeCloseTo(0.2, 6);
        expect(data.history[1].force[0]).toBeCloseTo(0, 5);
        expect(data.history[3].force[0]).toBeCloseTo(-220.321, 2);
        expect(data.history.at(-1).force[0]).toBeCloseTo(0, 5);
        for (let k = 0; k < 3; k++) await view.getByRole('slider').press('ArrowLeft');
        await view.screenshot({ path: test.info().outputPath('gap.png') });
        await view.getByText('大回転の姿勢検査の例を入力').click();
        const move = JSON.parse(await field.inputValue());
        move.pivot = [20.2, 5, 5];
        await field.fill(JSON.stringify(move));
        await run.click();
        await expect(view.getByText('姿勢検査完了')).toBeVisible();
        const scan = await read();
        await writeFile(test.info().outputPath('poses.json'), JSON.stringify(scan));
        expect(scan.history[1].pairs[0].intersectionMm3).toBeCloseTo(96, 4);
        expect(scan.history.at(-1).pairs[0].distanceMm).toBeCloseTo(0.2, 6);
        await view.locator('section summary').nth(1).click();
        await view.screenshot({ path: test.info().outputPath('poses.png') });
        return;
      }
      if (sleeve) {
        const panel = surface.locator('.simulation-strength-study');
        await panel.getByText('現在の条件で独立再メッシュ・安全率', { exact: true }).click();
        const view = panel.getByText('組立STEPの界面解析').locator('..');
        await panel.getByText('組立STEPの界面解析').click();
        await view.getByLabel('組立界面条件').fill(
          JSON.stringify({
            path: [0, 1, 3, 6.2, 0].map((z) => [0.001, 0, z]),
            maxPenetration: 0.001,
            interfaces: [
              { law: 'friction', mu: 0.2, gap: 0, kn: 10000, kt: 5000, largeSliding: true },
            ],
          }),
        );
        await view.getByRole('button', { name: '組立解析を実行' }).click();
        await expect(view.getByText('組立解析完了')).toBeVisible();
        const out = JSON.parse(
          decodeURIComponent((await view.getByRole('link').getAttribute('href'))!.split(',')[1]!),
        );
        await writeFile(test.info().outputPath('sleeve.json'), JSON.stringify(out));
        const [first, slide, , open, again] = out.history;
        expect(slide.force[2]).toBeGreaterThan(0);
        expect(Math.max(...open.masterTriangles)).toBe(-1);
        expect(Math.hypot(...open.force)).toBeLessThan(1e-5);
        expect(again.force[0]).toBeCloseTo(first.force[0], 4);
        expect(Math.abs(open.balanceResidualNmm)).toBeLessThan(1e-5);
        await view.getByRole('slider').press('Home');
        await view.getByRole('slider').press('ArrowRight');
        await view.screenshot({ path: test.info().outputPath('sleeve.png') });
        return;
      }
      const button = (name: string) => surface.getByRole('button', { name, exact: true });
      await button('Find bond candidates').click();
      await expect(surface.getByRole('list', { name: 'Bond candidates' })).toContainText(
        process.env.CAD_FRONT_SERIES ? '16 mm²' : '64 mm²',
      );
      await button('Take').and(surface.locator('button:enabled')).first().click();
      const taken = surface.getByRole('list', { name: 'Bonds taken' }).getByRole('listitem');
      await expect(taken).toHaveCount(1);
      const undo = page.getByRole('button', { name: 'Undo', exact: true });
      if (!(await undo.isVisible()))
        await page.getByRole('button', { name: 'More artifact actions', exact: true }).click();
      await undo.click();
      await page.keyboard.press('Escape');
      await expect(taken).toHaveCount(0);
      await expect(surface.getByLabel('Result body', { exact: true })).toHaveCount(0);
      await button('Find bond candidates').click();
      await button('Take').and(surface.locator('button:enabled')).first().click();
      await expect(taken).toHaveCount(1);
      if (chain) {
        await button('Find bond candidates').click();
        await button('Take').and(surface.locator('button:enabled')).first().click();
        await expect(taken).toHaveCount(2);
      }
      await save(page, 2);
      await page.reload();
      await expect(taken).toHaveCount(chain ? 2 : 1);
      if (conformal) {
        const panel = surface.locator('.simulation-strength-study');
        await panel
          .getByText('現在の条件で独立再メッシュ・安全率', { exact: true })
          .click({ timeout: 180000 });
        if (process.env.CAD_WALL_CHECK && !chain) {
          const view = panel.getByText('STEPの最小肉厚', { exact: true }).locator('..');
          await panel.getByText('STEPの最小肉厚', { exact: true }).click();
          for (const label of ['CAD変換誤差', '数値誤差', '製造公差']) {
            await view.getByLabel(label + ' (mm)').fill('0.001');
          }
          if (process.env.CAD_WALL_SOURCE) {
            await view.getByLabel(/変換前の参照STEP/).setInputFiles(process.env.CAD_WALL_SOURCE);
          }
          const input = view.getByLabel('必要肉厚 (mm)');
          for (const [value, expected] of [
            ['3.99', 'conditional'],
            ['4.01', 'thin-sample'],
          ] as const) {
            await input.fill(value);
            await expect(view.getByText('肉厚検査JSON')).toHaveCount(0);
            await view.getByText('STEPを送信して肉厚を検査').click();
            await expect(view.getByText('肉厚検査完了')).toBeVisible();
            const url = await view.getByText('肉厚検査JSON').getAttribute('href');
            const data = JSON.parse(decodeURIComponent(url!.split(',')[1]!));
            await writeFile(
              test.info().outputPath('wall-' + value + '.json'),
              JSON.stringify(data),
            );
            if (process.env.CAD_WALL_SOURCE) {
              expect(data.conversionCheck.faces).toHaveLength(6);
              expect(data.conversionCheck.upperMm).toBeCloseTo(0.0005, 8);
              expect(data.conversionCheck.withinAllowance).toBe(true);
            }
            expect(data.measuredUpperMm).toBeCloseTo(4, 8);
            expect(data.status).toBe(expected);
            expect(data.conditionalLowerMm).toEqual(expected === 'conditional' ? 3.99 : null);
            if (expected === 'conditional')
              await view.screenshot({ path: test.info().outputPath('wall.png') });
          }
          if (process.env.CAD_WALL_SOURCE) {
            await input.fill('3.99');
            await view.getByLabel('CAD変換誤差 (mm)').fill('0.0001');
            await view.getByText('STEPを送信して肉厚を検査').click();
            await expect(view.getByText('全域の保証下限は未確定')).toBeVisible();
            const url = await view.getByText('肉厚検査JSON').getAttribute('href');
            const data = JSON.parse(decodeURIComponent(url!.split(',')[1]!));
            expect(data.conversionCheck.withinAllowance).toBe(false);
            expect(data.conditionalLowerMm).toBeNull();
            await writeFile(test.info().outputPath('conversion-held.json'), JSON.stringify(data));
            await view.screenshot({ path: test.info().outputPath('conversion-held.png') });
          }
          await panel.getByText('STEPの最小肉厚', { exact: true }).click();
          if (!process.env.CAD_SLIDE_CHECK) {
            expect(errors).toEqual([]);
            return;
          }
        }
        if (process.env.CAD_SLIDE_CHECK && !chain) {
          const view = panel.getByText('組立STEPの界面解析').locator('..');
          await panel.getByText('組立STEPの界面解析').click();
          const field = view.getByLabel('組立界面条件');
          const config = JSON.parse(await field.inputValue());
          if (process.env.CAD_FRONT_SERIES) {
            test.setTimeout(process.env.CAD_SECTOR_SERIES ? 3800000 : 2100000);
            const sector = !!process.env.CAD_SECTOR_SERIES;
            const jointRefinement = !!process.env.CAD_REFINE_BOTH && !sector;
            const fit = sector || jointRefinement || !!process.env.CAD_FIT_CAPS;
            const ratio = fit ? 0.1 : 0.34;
            const sizes = sector
              ? [0.5, 0.4, 0.35]
              : jointRefinement
                ? [4 / 6, 0.5, 0.4]
                : fit
                  ? [0.5, 4 / 9, 0.4]
                  : [0.65, 0.6, 0.55];
            for (const [level, h] of sizes.entries()) {
              for (const [label, value] of [
                ['Smallest element size (mm)', h * ratio],
                ['Element size (mm)', h],
              ] as const) {
                const input = surface.getByLabel(label, { exact: true });
                await input.fill(String(value));
                await input.press('Enter');
              }
              if (!(await field.isVisible())) {
                if (!(await panel.getByText('組立STEPの界面解析').isVisible()))
                  await panel
                    .getByText('現在の条件で独立再メッシュ・安全率', { exact: true })
                    .click();
                await panel.getByText('組立STEPの界面解析').click();
              }
              await field.fill(
                JSON.stringify({
                  path: [
                    ...Array.from({ length: 17 }, (_, i) => (i * 0.003) / 16),
                    0.006,
                    0.009,
                    0.012,
                  ].map((x) => [x, 0, 0]),
                  bulkPhase: {
                    bonded: true,
                    source: 'synthetic',
                    seedQuadrature: sector ? 3 : 4,
                    ...(sector
                      ? {
                          sweepMesh: {
                            kind: 'sector',
                            band: 30 + level * 2,
                            angles: 9 + level,
                            core: 3 + level,
                            ligament: 5 + level,
                          },
                        }
                      : fit
                        ? { alignedBoxes: true, fitCaps: true }
                        : { refineSeed: true }),
                    ...(jointRefinement ? { axialSizeMm: 8 / (8 + level * 4) } : {}),
                    GcNPerMm: [0.02, 0.03],
                    lengthMm: 1.5,
                    seeds: [
                      { centerMm: [6, 2, 2], normal: [1, 0, 0], radiusMm: 1.9, halfWidthMm: 0.7 },
                    ],
                  },
                  interfaces: [],
                  interfaceRefinements: 0,
                  maxPenetration: 0.01,
                }),
              );
              await view.getByRole('button', { name: '組立解析を実行' }).click();
              await expect(view.getByText('母材進展計算完了')).toBeVisible({
                timeout: sector ? 1190000 : 590000,
              });
              const href = await view.getByText('母材進展JSON').getAttribute('href');
              const data = JSON.parse(decodeURIComponent(href!.split(',')[1]!));
              expect(data.size).toBeCloseTo(h, 10);
              expect(data.minSize).toBeCloseTo(h * ratio, 10);
              expect(data.history).toHaveLength(20);
              expect(data.safety).toBeNull();
              await writeFile(test.info().outputPath('front-' + h + '.json'), JSON.stringify(data));
            }
            await view.screenshot({ path: test.info().outputPath('front.png') });
            expect(errors).toEqual([]);
            return;
          }
          if (process.env.CAD_PRISM_SERIES) {
            test.setTimeout(2000000);
            const travel = [
              0, 0.002, 0.004, 0.005, 0.0052, 0.00525, 0.0053, 0.00535, 0.0054, 0.00545, 0.0055,
              0.0056, 0.006,
            ];
            const gate = process.env.CAD_PRISM_GATE === '1';
            const levels = [1.55, 1.4, 1.25];
            for (const [level, h] of (gate ? [1.25] : levels).entries()) {
              for (const [label, value] of [
                ['Smallest element size (mm)', h * 0.1],
                ['Element size (mm)', h],
              ] as const) {
                const input = surface.getByLabel(label, { exact: true });
                await input.fill(String(value));
                await input.press('Enter');
              }
              if (!(await field.isVisible())) {
                if (!(await panel.getByText('組立STEPの界面解析').isVisible()))
                  await panel
                    .getByText('現在の条件で独立再メッシュ・安全率', { exact: true })
                    .click();
                await panel.getByText('組立STEPの界面解析').click();
              }
              await field.fill(
                JSON.stringify({
                  path: travel.map((x) => [x, 0, 0]),
                  bulkPhase: {
                    bonded: true,
                    source: 'synthetic',
                    GcNPerMm: [0.2, 0.3],
                    lengthMm: 4,
                    forceSpectrum: true,
                    spectrumRangeMm: [0.00199, 0.00601],
                    seedQuadrature: 3,
                    ...(gate
                      ? {
                          sweepSeries: {
                            kind: 'prism',
                            levels: levels.map((size, idx) => ({
                              size,
                              minSize: 0.1 * size,
                              band: 6 + idx,
                            })),
                            coarseIndices: [0, 1, 2, 3, 5, 7, 9, 11, 12],
                          },
                        }
                      : { sweepMesh: { kind: 'prism', band: 6 + level } }),
                    seeds: [
                      { centerMm: [10, 4, 4], normal: [1, 0, 0], radiusMm: 3.95, halfWidthMm: 2.8 },
                    ],
                  },
                }),
              );
              await view.getByRole('button', { name: '組立解析を実行' }).click();
              await expect(view.getByText('母材進展計算完了')).toBeVisible({
                timeout: gate ? 1190000 : 590000,
              });
              const href = await view.getByText('母材進展JSON').getAttribute('href');
              const data = JSON.parse(decodeURIComponent(href!.split(',')[1]!));
              await writeFile(test.info().outputPath('prism-' + h + '.json'), JSON.stringify(data));
              expect(data.size).toBeCloseTo(h, 10);
              expect(data.history).toHaveLength(travel.length);
              expect(data.safety).toBeNull();
              expect(data.stabilityWindow).not.toBeNull();
              const [left, right] = data.stabilityWindow.indices;
              expect(data.history[left].trialWork.spectrum.lowerNPerMm).toBeGreaterThan(0);
              expect(data.history[right].trialWork.spectrum.trialNPerMm).toBeLessThan(0);
              await view.getByLabel(/荷重段階/).fill(String(right));
              await expect(view.getByText(/損傷が進む負の方向を検出/)).toBeVisible();
              if (gate) {
                expect(data.series.accepted).toBe(true);
                expect(data.series.records.map((s: unknown[]) => s.length)).toEqual([3, 3]);
                expect(data.series.travelMm).toEqual([0.00535, 0.0054]);
                expect(data.series.numericalLimitN).toBeCloseTo(62.409, 2);
                await expect(view.getByText(/荷重制御での数値上の不安定化限界/)).toBeVisible();
                await view
                  .getByText('母材進展JSON')
                  .evaluate((el) => el.scrollIntoView({ block: 'end' }));
                await page.screenshot({ path: test.info().outputPath('limit.png') });
                await view
                  .getByRole('img', { name: '母材の節点損傷分布' })
                  .evaluate((el) => el.scrollIntoView({ block: 'center' }));
                await page.screenshot({ path: test.info().outputPath('damage.png') });
              }
            }
            await view.getByLabel('回転角').press('ArrowRight');
            await view.screenshot({ path: test.info().outputPath('prism.png') });
            expect(errors).toEqual([]);
            return;
          }
          if (process.env.CAD_BULK_CHECK) {
            const travel = bracket
              ? [
                  0,
                  0.002,
                  ...Array.from({ length: 33 }, (_, i) => 0.004 + i * (0.002 / 32)),
                  0.008,
                  0.01,
                  0.012,
                  0.014,
                  0.016,
                ]
              : Array.from({ length: 9 }, (_, i) => 0.002 * i);
            await field.fill(
              JSON.stringify({
                path: travel.map((x) => [x, 0, 0]),
                bulkPhase: {
                  bonded: true,
                  source: 'synthetic',
                  GcNPerMm: [0.2, 0.3],
                  lengthMm: 4,
                  forceSpectrum: true,
                  ...(bracket ? { spectrumRangeMm: [0.00556249, 0.00562501] } : {}),
                  seedQuadrature: 4,
                  seeds: [
                    { centerMm: [10, 4, 4], normal: [1, 0, 0], radiusMm: 3.95, halfWidthMm: 2.8 },
                  ],
                },
              }),
            );
            await view.getByRole('button', { name: '組立解析を実行' }).click();
            await expect(view.getByText('母材進展計算完了')).toBeVisible({ timeout: 500000 });
            const link = view.getByText('母材進展JSON');
            const data = JSON.parse(
              decodeURIComponent((await link.getAttribute('href'))!.split(',')[1]!),
            );
            expect(data.history).toHaveLength(travel.length);
            if (bracket) {
              expect(data.stabilityWindow.indices).toEqual([27, 28]);
              expect(data.unstableFractureN).toBeNull();
              await view.getByLabel(/荷重段階/).fill('28');
            }
            await expect(view.getByText(/荷重制御の最小固有値/)).toBeVisible();
            for (const state of bracket ? data.history.slice(27, 29) : data.history.slice(1)) {
              expect(Number.isFinite(state.trialWork.spectrum.minEigenNmm)).toBe(true);
            }
            expect(data.safety).toBeNull();
            expect(data.history.at(-1).damageVolumeMm3).toBeGreaterThan(
              data.history[0].damageVolumeMm3,
            );
            await writeFile(test.info().outputPath('bulk.json'), JSON.stringify(data));
            await view.getByLabel('回転角').press('ArrowRight');
            await view.getByLabel(/荷重段階/).press('ArrowLeft');
            await view.getByRole('img', { name: '母材の節点損傷分布' }).scrollIntoViewIfNeeded();
            await view.screenshot({ path: test.info().outputPath('bulk.png') });
            await view.getByText('母材損傷を3Dで確認').click();
            const modal = page.getByRole('dialog', { name: '母材き裂' });
            for (const k of [0, Math.floor(travel.length / 2), travel.length - 1]) {
              await modal.getByLabel('母材荷重段階').fill(String(k));
              await expect(modal).toContainText(
                '反力 ' + data.history[k].reactionN.toPrecision(6) + ' N',
              );
              await expect
                .poll(async () => (await viewportPixels(modal.locator('canvas'))).count)
                .toBeGreaterThan(300);
              await page.screenshot({ path: test.info().outputPath('bulk-' + k + '.png') });
            }
            await page.keyboard.press('Escape');
            return;
          }
          config.interfaces[0] = {
            ...config.interfaces[0],
            law: 'friction',
            mu: 0.2,
            largeSliding: true,
          };
          config.substeps = process.env.CAD_INCREMENT_CHECK ? 16 : 1;
          config.release = {
            index: 4 * config.substeps - 1,
            dtSeconds: 2e-8,
            steps: 200,
            coatingMode: { frequencyHz: 500000, dampingRatio: 0.15 },
          };
          config.path = [
            [-0.001, 0, 0],
            [-0.001, 0.001, 0],
            [-0.001, 4.1, 0],
            [-0.001, 9, 0],
            [-0.001, 10.1, 0],
            [-0.001, 0, 0],
          ];
          await field.fill(JSON.stringify(config));
          const downloaded = page.waitForEvent('download');
          await view.getByRole('button', { name: '組立条件を保存' }).click();
          const settings = test.info().outputPath('contact-settings.json');
          await (await downloaded).saveAs(settings);
          await field.fill('{}');
          const uploader = view.getByLabel('組立条件を読込');
          await uploader.setInputFiles({
            name: 'wrong.json',
            mimeType: 'application/json',
            buffer: Buffer.from(
              JSON.stringify({
                format: 'cad-assembly/v1',
                binding: 'different',
                conditions: config,
              }),
            ),
          });
          await expect(view.getByText(/組立条件の形式/)).toBeVisible();
          await expect(field).toHaveValue('{}');
          await uploader.setInputFiles(settings);
          await expect(view.getByText(/組立条件を復元/)).toBeVisible();
          expect(JSON.parse(await field.inputValue())).toEqual(config);
          await view.getByRole('button', { name: '組立解析を実行' }).click();
          await expect(view.getByText('組立解析完了')).toBeVisible();
          const output = JSON.parse(
            decodeURIComponent((await view.getByRole('link').getAttribute('href'))!.split(',')[1]!),
          );
          await writeFile(test.info().outputPath('slide.json'), JSON.stringify(output));
          expect(output.releaseMotion.history).toHaveLength(201);
          expect(output.releaseMotion.history.at(-1).coating.dissipatedNmm).toBeGreaterThan(0);
          expect(output.releaseMotion.history[100].kineticNmm).toBeGreaterThan(0);
          expect(output.releaseMotion.safety).toBeNull();
          const [initial, stick, partial, edge, open, again] = output.history.filter(
            (r: { substep: number }) => r.substep === config.substeps,
          );
          expect(output.history).toHaveLength(config.path.length * config.substeps);
          expect(stick.force[1]).toBeGreaterThan(0);
          expect(partial.force[1]).toBeCloseTo(-0.2 * partial.force[0], 4);
          expect(open.frictionWork).toBeGreaterThan(0);
          expect(Math.abs(open.balanceResidualNmm)).toBeLessThan(1e-6);
          expect(output.safety).toBeNull();
          expect(initial.force[0]).toBeLessThan(partial.force[0]);
          expect(partial.force[0]).toBeLessThan(0);
          expect(partial.force[0]).toBeLessThan(edge.force[0]);
          expect(edge.force[0]).toBeLessThan(0);
          expect(Math.max(...edge.masterTriangles)).toBeGreaterThanOrEqual(0);
          expect(Math.max(...open.masterTriangles)).toBe(-1);
          expect(open.force[0]).toBeCloseTo(0, 4);
          if (config.substeps === 1) expect(again.force[0]).toBeCloseTo(initial.force[0], 4);
          else {
            expect(again.force[1]).toBeLessThan(0);
            expect(Math.abs(again.force[0] / initial.force[0] - 1)).toBeLessThan(0.001);
            expect(Math.abs(open.backwardFrictionWork / open.frictionWork - 1)).toBeLessThan(0.02);
          }
          await view.getByText('基準配置の投影図を照合').click();
          const plot = view.getByRole('img', { name: '界面節点の等角投影' });
          for (const [j, state] of [initial, stick, partial, edge, open, again].entries()) {
            const ids: number[] = state.masterTriangles;
            const unmatched = ids.filter((id) => id < 0).length;
            if (config.substeps === 1 && ids.length === 150)
              expect(unmatched).toBe([0, 0, 100, 146, 150, 0][j]);
            expect(state.pressureHold).toBe(unmatched ? 'no-master-triangle' : null);
            await view.getByRole('slider').fill(String((j + 1) * config.substeps - 1));
            await expect(view.getByText(/対応面なしの点は圧力未評価/)).toHaveCount(
              unmatched ? 1 : 0,
            );
            const projected = await plot
              .locator('circle')
              .evaluateAll((nodes) =>
                nodes.map((node) => [
                  Number(node.getAttribute('data-master-triangle')),
                  node.getAttribute('fill') === 'rgb(43,36,158)',
                  node.textContent?.includes('対応面なし・圧力未評価'),
                ]),
              );
            expect(projected).toEqual(ids.map((id) => [id, id < 0, id < 0]));
          }
          await view.getByRole('slider').press('Home');
          for (let i = 1; i < 3 * config.substeps; i++)
            await view.getByRole('slider').press('ArrowRight');
          await view.getByRole('button', { name: '界面を90度回転' }).click();
          await view
            .getByRole('img', { name: '界面節点の等角投影' })
            .evaluate((el) => el.scrollIntoView({ block: 'center' }));
          await page.screenshot({ path: test.info().outputPath('interface.png') });
          await view.screenshot({ path: test.info().outputPath('slide.png') });
          const { verifyHistoryCamera, observePlayback, soakHistory } = await import(
            './history-acceptance'
          );
          const watch = process.env.CAD_HISTORY_SOAK ? await observePlayback(page) : undefined;
          const openHistory = view.getByText('界面履歴を3Dで確認');
          await openHistory.click();
          const dialog = page.getByRole('dialog', { name: '摩擦接触' });
          for (let j = 0; j < 6; j++) {
            const k = (j + 1) * config.substeps - 1;
            await dialog.getByLabel('履歴の増分').fill(String(k));
            await expect(dialog).toHaveAttribute('data-step', String(k));
            if (j === 4)
              await expect(dialog.locator('header')).toContainText('対応なし・面圧未評価');
            if (j === 5 && config.substeps === 1)
              await expect(dialog.locator('header')).toContainText('対応復帰・圧縮再確認');
            const step = output.history[k];
            expect(step.positions).toHaveLength(output.points.length);
            await expect(dialog).toContainText(
              '対応なし ' +
                step.masterTriangles.filter((n: number) => n < 0).length +
                ' / ' +
                output.points.length,
            );
            await expect
              .poll(async () => (await viewportPixels(dialog.locator('canvas'))).count)
              .toBeGreaterThan(300);
            await page.screenshot({ path: test.info().outputPath('contact-' + j + '.png') });
            const download = page.waitForEvent('download');
            await dialog.getByText('表示フレームJSON').click();
            const snapshot = JSON.parse(
              await (
                await import('node:fs/promises')
              ).readFile(await (await download).path(), 'utf8'),
            );
            expect(snapshot.index).toBe(k);
            expect(snapshot.frame.samples.points).toEqual(step.positions);
            expect(snapshot.frame.partner.vertices).toEqual(step.master);
            expect(snapshot.frame.samples.values.filter((n: number) => n === 0)).toHaveLength(
              [0, 0, 100, 146, 150, 0][j],
            );
          }
          if (process.env.CAD_FOLLOWUP)
            await (await import('./cae-followup')).inspectHistory(dialog, test.info(), 'contact');
          if (process.env.CAD_VIEW_CHECK) await verifyHistoryCamera(page, dialog, test.info());
          await dialog.getByRole('button', { name: '面圧' }).click();
          await expect(dialog).toContainText('面圧 MPa');
          await page.screenshot({ path: test.info().outputPath('pressure.png') });
          if (watch) {
            await dialog.getByRole('button', { name: '状態' }).click();
            await soakHistory(page, dialog, openHistory, test.info(), watch);
          } else await page.keyboard.press('Escape');
          await expect(dialog).toHaveCount(0);
          if (process.env.CAD_VIEW_CHECK) {
            const normal = {
              ...config,
              release: undefined,
              substeps: 1,
              path: [
                [-0.001, 0, 0],
                [0.001, 0, 0],
                [-0.001, 0, 0],
              ],
            };
            await field.fill(JSON.stringify(normal));
            await view.getByRole('button', { name: '組立解析を実行' }).click();
            await expect(view.getByText('組立解析完了')).toBeVisible();
            const data = JSON.parse(
              decodeURIComponent(
                (await view.getByRole('link').getAttribute('href'))!.split(',')[1]!,
              ),
            );
            await writeFile(test.info().outputPath('same-face.json'), JSON.stringify(data));
            const [a, b, c] = data.history;
            expect(b.normalMPa.every((p: number) => p === 0)).toBe(true);
            expect(b.opening.every((p: number) => p > 0)).toBe(true);
            expect(
              a.masterTriangles.some(
                (t: number, i: number) =>
                  t >= 0 &&
                  b.masterTriangles[i] === t &&
                  c.masterTriangles[i] === t &&
                  a.normalMPa[i] < 0 &&
                  c.normalMPa[i] < 0,
              ),
            ).toBe(true);
            await openHistory.click();
            if (process.env.CAD_FOLLOWUP)
              await (await import('./cae-followup')).inspectHistory(dialog, test.info(), 'same');
            for (const [i, title] of ['押付け・固着', '完全離間', '再接触'].entries()) {
              await dialog.getByLabel('履歴の増分').fill(String(i));
              await expect(dialog.locator('header')).toContainText(title);
              await page.screenshot({ path: test.info().outputPath('same-' + i + '.png') });
            }
            await page.keyboard.press('Escape');
            await expect(dialog).toHaveCount(0);
          }
          if (process.env.CAD_FRONT_CHECK) {
            delete config.release;
            config.substeps = 1;
            config.interfaceRefinements = 2;
            config.machineNPerMm = 0;
            config.stabilityModes = true;
            config.interfaces[0] = {
              ...config.interfaces[0],
              law: 'cohesive',
              largeSliding: false,
              crack: { center: [20, 2, 2], radius: 1.8 },
            };
            config.path = [0, 0.003, 0.007, 0.025, 0.065].map((d) => [d, 0, 0]);
            await field.fill(JSON.stringify(config));
            await view.getByRole('button', { name: '組立解析を実行' }).click();
            await expect(view.getByText('組立解析完了')).toBeVisible();
            const crack = JSON.parse(
              decodeURIComponent(
                (await view.getByRole('link').getAttribute('href'))!.split(',')[1]!,
              ),
            );
            await writeFile(test.info().outputPath('front.json'), JSON.stringify(crack));
            expect(crack.history[0].crackFront.length).toBeGreaterThan(0);
            expect(crack.history.at(-1).growthArea).toBeGreaterThan(0);
            await view.getByRole('slider').press('Home');
            await view.screenshot({ path: test.info().outputPath('front.png') });
            expect(crack.history[2].directionalWork.spectrum.status).toBe('negative witness');
            expect(crack.forceControl.unstableFractureN).toBeNull();
            expect(crack.forceControl.machine.negativeInterval).not.toBeNull();
            await view.getByRole('slider').press('ArrowRight');
            const tension = crack.history[1];
            const bonded = tension.normalMPa.flatMap((p: number, i: number) =>
              p > 0 && tension.opening[i] > 0 && tension.damage[i] === 0 ? [i] : [],
            );
            expect(bonded.length).toBeGreaterThan(0);
            for (const i of bonded) {
              await expect(
                view.locator('svg[aria-label="界面節点の等角投影"] circle').nth(i),
              ).toContainText('接合 ·');
            }
            await view.getByText('界面履歴を3Dで確認').click();
            const growth = page.getByRole('dialog', { name: '界面損傷' });
            await expect(growth).toHaveAttribute('data-step', '1');
            for (const i of bonded) {
              await growth.getByLabel('標本番号').fill(String(i + 1));
              await expect(growth.locator('p').filter({ hasText: ' · 損傷 ' })).toContainText(
                '接合 ·',
              );
            }
            for (const k of [0, 2, crack.history.length - 1]) {
              await growth.getByLabel('履歴の増分').fill(String(k));
              await expect(growth).toContainText(
                crack.history[k].growthArea.toPrecision(5) + ' mm²',
              );
              await expect
                .poll(async () => (await viewportPixels(growth.locator('canvas'))).count)
                .toBeGreaterThan(500);
              expect(
                await page
                  .locator('dialog[open] .cae-legend')
                  .evaluate((el) => el.scrollWidth <= el.clientWidth),
              ).toBe(true);
              await page.screenshot({ path: test.info().outputPath('crack-' + k + '.png') });
              if (k === crack.history.length - 1 && process.env.CAD_FOLLOWUP)
                await (await import('./cae-followup')).inspectHistory(growth, test.info(), 'crack');
            }
            await page.keyboard.press('Escape');
            await view.screenshot({ path: test.info().outputPath('work.png') });
          }
          return;
        }
        for (const [label, value] of [
          ['降伏耐力 MPa', '275'],
          ['脆性引張強度 MPa', '340'],
          ['要求安全率', '2.5'],
          ['強度の出典', 'Synthetic test data'],
          ['温度・使用条件', '20°C, static tension'],
        ])
          await panel.getByLabel(label, { exact: true }).fill(value);
        await panel.getByRole('checkbox').first().check();
        if (chain) {
          await panel.getByLabel('Soft steel 降伏耐力 MPa').fill('180');
          await panel.getByLabel('Soft steel 脆性引張強度 MPa').fill('260');
          await panel.getByLabel('Soft steel 強度の出典').fill('Synthetic soft material');
          await panel.getByLabel('Soft steel 温度・使用条件').fill('20°C tension');
          await panel.getByLabel('Soft steel 強度と適用条件を確認').check();
        }

        await panel.getByText('曲面STEPのサーバー解析').click();
        await panel.getByRole('button', { name: 'STEPを送信してNGSolveで再解析' }).click();
        await expect(panel.getByRole('status')).not.toHaveText(/^NGSolve [1-9] /, {
          timeout: 400000,
        });
        await expect(panel.getByRole('status')).toHaveText('解析完了');
        if (chain) {
          const rows = panel.locator('fieldset').filter({ hasText: '界面剥離開始' });
          await expect(rows).toHaveCount(2);
          for (const row of await rows.all()) {
            await row.getByLabel('強度データの種別').selectOption('synthetic');
            for (const [i, v] of ['0.1', '20', '15', '23', 'synthetic', 'dry'].entries())
              await row.locator('input').nth(i).fill(v);
            await row.getByRole('checkbox').check();
          }
        }
        const link = panel.getByRole('link');
        const data = JSON.parse(
          decodeURIComponent((await link.getAttribute('href'))!.split(',')[1]),
        );
        if (chain) expect(data.interfaces[0].series.at(-1).normalMPa).toBeGreaterThan(0);
        await writeFile(
          test.info().outputPath('joint-strength.json'),
          JSON.stringify(data, null, 2),
        );
        await link.scrollIntoViewIfNeeded();
        await page.screenshot({ path: test.info().outputPath('editor.png') });
        await panel.screenshot({ path: test.info().outputPath('panel.png') });
        if (chain) {
          await panel.getByText('接触・き裂の対照試験').click();
          for (const [label, pattern] of [
            ['部分接触の例', /滑り 20.00 MPa/],
            ['初期き裂の例', /進展開始倍率 4.193/],
          ] as const) {
            await panel.getByRole('button', { name: label }).click();
            await panel.getByRole('button', { name: '対照計算を実行' }).click();
            await expect(panel).toContainText(pattern);
            await page.screenshot({ path: test.info().outputPath(label + '.png') });
          }
          if (process.env.CAD_NOTCH_CHECK) {
            await panel.getByRole('button', { name: 'AS4/PEEK 層間剥離試験' }).click();
            await panel.getByRole('button', { name: '対照計算を実行' }).click();
            const region = panel.getByRole('region', { name: '層間剥離照合' });
            await expect(region).toContainText('149.73 N');
            const saved = await panel.getByText('対照条件と結果を保存').getAttribute('href');
            const comparison = JSON.parse(decodeURIComponent(saved!.split(',')[1]!));
            expect(comparison.laminate.cases).toHaveLength(5);
            for (const row of comparison.laminate.cases) {
              expect(row.converged).toBe(true);
              expect(row.safety).toBeNull();
              expect(row.levels).toHaveLength(3);
            }
            await writeFile(test.info().outputPath('laminate.json'), JSON.stringify(comparison));
            await region.scrollIntoViewIfNeeded();
            await page.screenshot({ path: test.info().outputPath('laminate.png') });
            await panel.getByRole('button', { name: 'PMMA切欠き試験' }).click();
            await panel.getByRole('button', { name: '対照計算を実行' }).click();
            const preview = panel.getByRole('region', { name: 'PMMA切欠き照合' });
            await expect(preview).toContainText('旧鋭角形状のピーク安全率は保留', {
              timeout: 400000,
            });
            const url = await panel.getByText('対照条件と結果を保存').getAttribute('href');
            const report = JSON.parse(decodeURIComponent(url!.split(',')[1]!));
            expect(report.safety).toBeNull();
            expect(report.notch.specimens).toHaveLength(10);
            expect(report.notch.dcb).toHaveLength(8);
            for (const r of report.notch.dcb) {
              expect(r.loadConverged).toBeTruthy();
              expect(r.safety).toBeNull();
            }
            await preview.getByText('DCB試験片の破壊荷重と進展開始角の照合').click();
            await expect(preview).toContainText('幅150 mm');
            for (const r of report.notch.specimens) expect(r.converged).toBeTruthy();
            await writeFile(test.info().outputPath('notch.json'), JSON.stringify(report));
            await preview.screenshot({ path: test.info().outputPath('notch.png') });
          }
          await panel.getByText('接触・き裂の対照試験').click();
          await panel.getByText('組立STEPの界面解析').click();
          await panel.getByRole('button', { name: '組立解析を実行' }).click();
          await expect(panel.getByText('組立解析完了')).toBeVisible();
          const history = JSON.parse(
            decodeURIComponent(
              (await panel.getByText('組立履歴JSON').getAttribute('href'))!.split(',')[1]!,
            ),
          );
          expect(history.history).toHaveLength(3);
          await writeFile(test.info().outputPath('assembly.json'), JSON.stringify(history));
          if (!(await panel.getByRole('img', { name: '界面節点の等角投影' }).isVisible()))
            await panel.getByText('基準配置の投影図を照合').click();
          await panel.getByRole('img', { name: '界面節点の等角投影' }).scrollIntoViewIfNeeded();
          await page.screenshot({ path: test.info().outputPath('assembly.png') });
          if (process.env.CAD_SWEEP_CHECK) {
            const field = panel.getByLabel('組立界面条件');
            const original = await field.inputValue();
            for (const mode of ['crack', 'friction']) {
              const settings = JSON.parse(original);
              if (mode === 'crack') {
                settings.interfaces[0].crack = { center: [20, 2, 2], radius: 1.8 };
                settings.path = [
                  [0.003, 0, 0],
                  [0.007, 0, 0],
                  [0.025, 0, 0],
                  [0.065, 0, 0],
                ];
              } else {
                Object.assign(settings.interfaces[0], { law: 'friction', mu: 0.01 });
                settings.path = [
                  [-0.001, 0, 0],
                  [-0.001, 0.002, 0],
                  [0.001, 0.002, 0],
                  [-0.001, 0.002, 0],
                ];
              }
              await field.fill(JSON.stringify(settings));
              await panel.getByRole('button', { name: '組立解析を実行' }).click();
              await expect(panel.getByText('組立解析完了')).toBeVisible({ timeout: 300000 });
              const historyFile = JSON.parse(
                decodeURIComponent(
                  (await panel.getByText('組立履歴JSON').getAttribute('href'))!.split(',')[1]!,
                ),
              );
              await writeFile(test.info().outputPath(mode + '.json'), JSON.stringify(historyFile));
              if (mode === 'crack') expect(historyFile.history[3].growthArea).toBeGreaterThan(0);
              else {
                expect(historyFile.history[1].slip.some(Boolean)).toBeTruthy();
                expect(Math.abs(historyFile.history[2].force[0])).toBeLessThan(0.0001);
                expect(historyFile.history[3].force[0]).toBeLessThan(0);
              }
              if (!(await panel.getByRole('img', { name: '界面節点の等角投影' }).isVisible()))
                await panel.getByText('基準配置の投影図を照合').click();
              await panel.getByRole('img', { name: '界面節点の等角投影' }).scrollIntoViewIfNeeded();
              await page.screenshot({ path: test.info().outputPath(mode + '.png') });
            }
          }
          expect(errors).toEqual([]);
          const endpoint = '**/__step-study';
          const historyLink = panel.getByText('組立履歴JSON');
          const assemble = panel.getByRole('button', { name: '組立解析を実行' });
          await page.route(endpoint, () => {});
          await assemble.click();
          await panel.getByRole('button', { name: '中止', exact: true }).click();
          await expect(assemble).toBeEnabled();
          await expect(historyLink).toHaveCount(0);
          await page.unroute(endpoint);
          await page.route(endpoint, (route) =>
            route.fulfill({ json: { history: [], points: [] } }),
          );
          await assemble.click();
          await expect(panel).toContainText('入力・支持・収束を確認してください。判定保留');
          await expect(historyLink).toHaveCount(0);
          await page.unroute(endpoint);
          await panel.getByText('組立STEPの界面解析').click();
          expect(data.holds).toEqual([]);
          expect(data.byMaterial).toHaveLength(2);
          for (const m of data.byMaterial)
            for (const k of ['bulk', 'seam']) {
              const row = m[k],
                stress = row.rows.at(-1);
              expect(row.yield.factor).toBeCloseTo((m.id === 'soft' ? 180 : 275) / stress.vm, 7);
              expect(row.brittle.factor).toBeCloseTo(
                (m.id === 'soft' ? 260 : 340) / stress.principal,
                7,
              );
            }
          if (process.env.CAD_SWEEP_CHECK) {
            await panel.getByText('曲面STEPのサーバー解析').click();
            await panel.getByText('X軸に並ぶ一定断面の接合をスイープ分割して再解析').click();
            await expect(panel.getByRole('status')).toHaveText('解析完了', { timeout: 480000 });
            const swept = JSON.parse(
              decodeURIComponent((await link.getAttribute('href'))!.split(',')[1]!),
            );
            await writeFile(test.info().outputPath('sweep.json'), JSON.stringify(swept));
            expect(swept.holds).toEqual([]);
            expect(swept.interfaces).toHaveLength(2);
            for (const i of swept.interfaces) {
              expect(i.multiplier).toBeCloseTo(20 / 7.8125, 5);
              expect(i.factor).toBeNull();
            }
            await panel
              .getByText(/標本から推定した開始安全率/)
              .first()
              .scrollIntoViewIfNeeded();
            await page.screenshot({ path: test.info().outputPath('sweep.png') });
          }
          await panel.getByLabel('Soft steel 降伏耐力 MPa').fill('170');
          const changed = JSON.parse(
            decodeURIComponent((await link.getAttribute('href'))!.split(',')[1]),
          );
          expect(changed.yield.factor).toBeUndefined();
          expect(data.joint.perBond).toHaveLength(2);
          for (const l of data.levels)
            for (const peak of l.boundaryAudit.joint.peaks) {
              expect(peak.resultant.displacementJumpMm).toBeLessThan(1e-8);
              expect(peak.resultant.tractionImbalanceN).toBeLessThan(10);
              for (const f of peak.resultant.forceN)
                expect(Math.abs(Math.abs(f[0]) - 500)).toBeLessThan(10);
            }
          for (const l of data.levels) {
            expect(l.metrics['reaction-force']).toBeCloseTo(500, 3);
            expect(l.metrics['max-displacement']).toBeCloseTo((7.8125 * 80) / 210000, 4);
          }
          const solve = panel.getByRole('button', { name: 'STEPを送信してNGSolveで再解析' });
          if (!(await solve.isVisible())) await panel.getByText('曲面STEPのサーバー解析').click();
          let level = 0;
          await page.route(endpoint, (route) =>
            ++level === 1
              ? route.continue()
              : route.fulfill({ contentType: 'text/plain', body: 'incomplete' }),
          );
          await solve.click();
          await expect(panel.getByRole('status')).toHaveText('STEP解析サービスが未設定です', {
            timeout: 120000,
          });
          expect(level).toBe(2);
          await expect(link).toHaveCount(0);
          await page.unroute(endpoint);
          await page.route(endpoint, () => {});
          await panel.getByText('曲面STEPのサーバー解析').click();
          await solve.click();
          await panel.getByRole('button', { name: '再解析を中止' }).click();
          await expect(panel.getByRole('status')).toHaveText('中止');
          await expect(link).toHaveCount(0);
          await page.unroute(endpoint);
          expect(errors).toEqual([]);
          return;
        }
        expect(data.holds).toEqual([]);
        for (const result of [data, data.joint]) {
          expect(result.yield.factor).toBeGreaterThan(30);
          expect(result.brittle.factor).toBeGreaterThan(40);
          for (const change of result.changes) expect(change).toBeLessThan(0.02);
        }
        for (const l of data.levels) {
          expect(l.metrics['reaction-force']).toBeCloseTo(500, 3);
          for (const k of ['vm', 'principal'])
            expect(Math.abs(l.boundaryAudit.joint[k] / 7.8125 - 1)).toBeLessThan(0.02);
        }
        return;
      }
      await button('Run study').click();
      const state = surface
        .getByRole('status')
        .filter({ hasText: /Level|Starting|Verified|Reference|Failed/ });
      await expect(state).toHaveText(/^(Verified|Reference only|Failed)/, { timeout: 360000 });
      const current = (await nativeArtifact(page)).draft.content as SimulationDocument;
      await writeFile(test.info().outputPath('joint.json'), JSON.stringify(current));
      await surface.getByText('応力履歴・境界誤差・材料評価', { exact: true }).click();
      await writeFile(test.info().outputPath('metrics.txt'), await surface.innerText());
      await expect(surface.locator('.simulation-strength')).toContainText('判定保留');
      await expect(surface.getByText(/接合の最大変位差成分/)).toHaveCount(2);
      await expect(surface.getByText(/界面合力 N .-?500/)).toHaveCount(4);
      await surface
        .locator('.simulation-strength')
        .screenshot({ path: test.info().outputPath('balance.png') });
      await expect(state).toHaveText(/^(Verified|Reference only)/);
      await surface
        .locator('.simulation-viewport canvas')
        .screenshot({ path: test.info().outputPath('joint.png') });
    },
  );

// #304 (docs/autonomous-design/execution-design.md §3): the requirement of the bracket is read
// from the user's text, shown beside it, completed, compared with the analysis, confirmed and
// saved; it comes back after a reload and an edit removes the confirmation.
test('read, complete and confirm the design requirement of the bracket (#304)', async ({
  page,
}) => {
  test.setTimeout(600_000);
  const { base, record } = bracketDesignFixture();
  const surface = await analysePlate(page, base.cad);
  await expect(surface.getByText('Click faces in the view to select them.')).toBeVisible({
    timeout: 90_000,
  });
  const empty = await nativeArtifact(page);
  const doc = structuredClone(base.analysis);
  doc.source = (empty.draft.content as SimulationDocument).source;
  await importJson(page, 'bracket-analysis.json', {
    ...empty,
    name: 'Bracket analysis',
    draft: { ...empty.draft, content: doc },
  });
  await expect(page.getByLabel('Artifact name')).toHaveValue('Bracket analysis');
  await save(page, 1);
  const panel = surface.locator('.design-requirement');
  // The design side is a tab of the side panel: the analysis shows first, as it always did.
  const sides = surface.getByRole('tablist', { name: 'パネルの切り替え' });
  const open = async () => {
    await expect(sides).toBeVisible({ timeout: 300_000 });
    await sides.getByRole('tab', { name: '設計' }).click();
    await expect(panel).toBeVisible();
  };
  // Until the design tab is chosen the analysis side is as before, and the requirement is away.
  await expect(sides).toBeVisible({ timeout: 300_000 });
  await expect(panel).toBeHidden();
  await expect(surface.getByText('Loads and constraints')).toBeVisible();
  await open();
  await expect(surface.getByText('Loads and constraints')).toBeHidden();
  await expect(surface.locator('.simulation-optimization').first()).toBeHidden();
  const state = panel.getByRole('status', { name: '設計要求の状態' });
  const todo = panel.getByRole('list', { name: '未確定の項目' }).getByRole('listitem');
  const confirm = panel.getByRole('button', { name: '確認して保存' });
  await expect(state).toHaveText('未確認（まだ保存していません）');
  await expect(confirm).toBeDisabled();

  // A fixture the text takes back and a bound that leaves its value out are asked, not taken.
  await panel
    .getByLabel('要求文')
    .fill(
      record.requirement.sourceText
        .replace('取付面をボルトで固定し', '取付面を固定せず')
        .replace('0.5 mm以下', '0.5 mm未満'),
    );
  await panel.getByRole('button', { name: '要求を読み取る' }).click();
  await expect(panel.getByLabel('取付1 拘束')).toHaveValue('');
  await expect(panel.getByLabel('最大変位 以下')).toHaveValue('');
  await expect(todo.filter({ hasText: '曖昧' })).toHaveText([
    /未満.*以下.*入れ直してください/,
    /「取付面を固定せず」は固定と言い切っていません/,
  ]);
  await expect(confirm).toBeDisabled();
  // Saving another version of the analysis meanwhile keeps what is being entered.
  await save(page, 2);
  await expect(panel.getByLabel('要求文')).toHaveValue(/取付面を固定せず/);
  await expect(panel.getByLabel('取付1 拘束')).toHaveValue('');
  await panel.getByLabel('要求文').fill(record.requirement.sourceText);
  await panel.getByRole('button', { name: '要求を読み取る' }).click();
  await expect(panel.getByLabel('最大変位 以下')).toHaveValue('0.5');
  await expect(panel.getByLabel('降伏安全率 以上')).toHaveValue('3');
  await expect(panel.getByLabel('荷重1 大きさ')).toHaveValue('500');
  await expect(panel.getByLabel('荷重1 向き x')).toHaveValue('1');
  await expect(panel.getByLabel('荷重1 面')).toHaveValue('load-face');
  await expect(panel.getByLabel('取付1 面（固定）')).toHaveValue('mount-face');
  await expect(panel.getByLabel('取付1 拘束')).toHaveValue('fixed');
  await expect(panel.getByRole('checkbox', { name: '目的: 質量を最小にする' })).toBeChecked();
  // The text beside the items, with the places they were read from.
  await expect(panel.getByLabel('原文').locator('mark')).toHaveText([
    '取付面をボルトで固定し',
    '+x方向500 N',
    '変位は0.5 mm以下',
    '安全率は3以上',
  ]);
  await panel.getByLabel('最大変位 以下').focus();
  await expect(panel.locator('mark.design-active')).toHaveText('変位は0.5 mm以下');
  // The material's name brings no values: they are asked for and nothing can be confirmed.
  await expect(todo).toHaveText([
    '不足 ヤング率がありません',
    '不足 ポアソン比がありません',
    '不足 密度がありません',
    '不足 降伏強さがありません',
    '不足 強度の出典がありません',
  ]);
  await expect(confirm).toBeDisabled();
  await panel.getByRole('button', { name: 'A6061-T6 相当の合成試験値を使う' }).click();
  await expect(panel.getByLabel('降伏強さ')).toHaveValue('275');
  await expect(panel.getByLabel('強度の出典')).toHaveValue(/合成試験値/);
  await expect(todo).toHaveCount(0);
  // A requirement the analysis does not carry is a contradiction.
  await panel.getByLabel('荷重1 大きさ').fill('600');
  await expect(todo).toHaveText([/^矛盾 要求の荷重.*解析版の荷重と違います$/]);
  await expect(confirm).toBeDisabled();
  await panel.getByLabel('荷重1 大きさ').fill('');
  await expect(todo).toHaveText(['不足 荷重の大きさがありません']);
  await panel.getByLabel('荷重1 大きさ').fill('500');
  await expect(todo).toHaveCount(0);
  // The variables come from the bracket's dimensions; a range that cannot be is refused.
  await panel.getByLabel('板厚 上限').fill('2');
  await expect(todo).toHaveText([/^矛盾 「板厚」の範囲/]);
  for (const v of record.variables) {
    await panel.getByLabel(`${v.name} 下限`).fill(String(v.min));
    await panel.getByLabel(`${v.name} 上限`).fill(String(v.max));
  }
  await expect(todo).toHaveCount(0);
  await confirm.click();
  await expect(state).toHaveText('確認済み（要求 REQ-1・第 1 版）');
  await expect(confirm).toBeDisabled();
  // Another part of the design side takes the requirement's place, not a place below it.
  await surface.getByRole('tab', { name: '設計履歴' }).click();
  await expect(panel).toBeHidden();
  // The part that is away takes no focus either, by the keyboard or by a script.
  const takesFocus = (selector: string) =>
    surface
      .locator(selector)
      .first()
      .evaluate((e) => {
        (e as HTMLElement).focus();
        return document.activeElement === e;
      });
  expect(await takesFocus('.design-requirement textarea')).toBe(false);
  expect(
    await takesFocus('.simulation-panel > :not(.simulation-tabs, .simulation-design-side) button'),
  ).toBe(false);
  // The tabs are one stop of the Tab key; the arrow keys move between them.
  const inner = surface.getByRole('tablist', { name: '設計の切り替え' });
  await inner.getByRole('tab', { name: '設計履歴' }).focus();
  await page.keyboard.press('Home');
  await expect(inner.getByRole('tab', { name: '設計要求' })).toBeFocused();
  await expect(inner.getByRole('tab', { name: '設計要求' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(inner.locator('[role="tab"][tabindex="0"]')).toHaveCount(1);
  await expect(panel).toBeVisible();
  expect(await takesFocus('.design-requirement textarea')).toBe(true);
  // What is typed stays while the analysis side is looked at.
  await sides.getByRole('tab', { name: '解析' }).click();
  await expect(panel).toBeHidden();
  expect(await takesFocus('.design-requirement textarea')).toBe(false);
  await expect(surface.getByText('Loads and constraints')).toBeVisible();
  await open();
  await expect(panel.getByLabel('最大変位 以下')).toHaveValue('0.5');
  await sides.evaluate((e) => e.parentElement!.scrollTo(0, 0));
  await page.screenshot({ path: test.info().outputPath('design-requirement.png') });
  await page.screenshot({
    path: test.info().outputPath('design-requirement-full.png'),
    fullPage: true,
  });
  const kept = async () =>
    (
      (await nativeArtifact(page)) as unknown as {
        designRecord: { versions: { content: typeof record }[] };
      }
    ).designRecord.versions;
  const first = await kept();
  expect(first).toHaveLength(1);
  expect(first[0].content.requirement.confirmation).not.toBeNull();
  expect(first[0].content.requirement.loadCase.loads[0].forceN).toEqual([500, 0, 0]);
  expect(first[0].content.variables.map((v) => [v.parameterId, v.min, v.max, v.initial])).toEqual([
    ['t', 3, 10, 4],
    ['rib', 2, 10, 3],
    ['r', 1, 8, 2],
  ]);

  // The confirmed requirement, its text and its items come back after a reload.
  await page.reload();
  await open();
  await expect(state).toHaveText('確認済み（要求 REQ-1・第 1 版）');
  await expect(panel.getByLabel('要求文')).toHaveValue(record.requirement.sourceText);
  await expect(panel.getByLabel('最大変位 以下')).toHaveValue('0.5');
  await expect(panel.getByLabel('材種')).toHaveValue('A6061-T6（合成試験値）');
  // The load was given by hand since: only the two constraints still point into the text.
  await expect(panel.getByLabel('原文').locator('mark')).toHaveText([
    '変位は0.5 mm以下',
    '安全率は3以上',
  ]);
  // An edit removes the confirmation at once, in the saved record too.
  await panel.getByLabel('最大変位 以下').fill('0.4');
  await expect(state).toHaveText('未確認（保存済みの要求は確認が外れています）');
  await expect(panel.getByText('編集したので確認を外しました。')).toBeVisible();
  const second = await kept();
  expect(second).toHaveLength(2);
  expect(second[1].content.requirement.confirmation).toBeNull();
  expect(second[1].content.requirement.constraints[0].value).toBe(0.5);
  await confirm.click();
  await expect(state).toHaveText('確認済み（要求 REQ-1・第 2 版）');
  const third = await kept();
  expect(third).toHaveLength(3);
  expect(third[2].content.requirement.constraints[0].value).toBe(0.4);
  expect(third[2].content.requirement.revision).toBe(2);

  // On a phone's width the text and the items stand one above the other, nothing runs off.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(state).toBeVisible();
  const boxes = await panel.locator('.design-columns > fieldset').evaluateAll((list) =>
    list.map((e) => {
      const r = e.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top };
    }),
  );
  expect(boxes).toHaveLength(4);
  expect(new Set(boxes.map((b) => Math.round(b.left))).size).toBe(1);
  expect(new Set(boxes.map((b) => Math.round(b.top))).size).toBe(4);
  expect(Math.max(...boxes.map((b) => b.right))).toBeLessThanOrEqual(390);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await expect(panel.getByLabel('最大変位 以下')).toHaveValue('0.4');
  await page.setViewportSize({ width: 390, height: 3600 });
  await page.screenshot({ path: test.info().outputPath('design-requirement-mobile.png') });
});

/** The bracket analysis, saved, with the design side open: where #304, #306 and #309 start. */
async function bracketAnalysis(page: Page, beside?: Parameters<typeof analysePlate>[2]) {
  const { base, record } = bracketDesignFixture();
  const surface = await analysePlate(page, base.cad, beside);
  await expect(surface.getByText('Click faces in the view to select them.')).toBeVisible({
    timeout: 90_000,
  });
  const empty = await nativeArtifact(page);
  const doc = structuredClone(base.analysis);
  doc.source = (empty.draft.content as SimulationDocument).source;
  await importJson(page, 'bracket-analysis.json', {
    ...empty,
    name: 'Bracket analysis',
    draft: { ...empty.draft, content: doc },
  });
  await expect(page.getByLabel('Artifact name')).toHaveValue('Bracket analysis');
  await save(page, 1);
  const sides = surface.getByRole('tablist', { name: 'パネルの切り替え' });
  await expect(sides).toBeVisible({ timeout: 300_000 });
  await sides.getByRole('tab', { name: '設計' }).click();
  return { surface, sides, record };
}
/** Reads, completes and confirms the bracket's requirement in the 設計要求 tab. */
async function confirmBracketRequirement(
  surface: Locator,
  record: DesignRecord,
  safetyFactor?: string,
  /** The reader chosen under 抽出の方法 (the rule reader when not given). */
  method?: string,
  /** The state shown once saved (the first confirmation when not given). */
  state: string | RegExp = '確認済み（要求 REQ-1・第 1 版）',
) {
  await surface.getByRole('tab', { name: '設計要求' }).click();
  const panel = surface.locator('.design-requirement');
  await panel.getByLabel('要求文').fill(record.requirement.sourceText);
  if (method) await panel.getByLabel('抽出の方法').selectOption({ label: method });
  await panel.getByRole('button', { name: '要求を読み取る' }).click();
  await panel.getByRole('button', { name: 'A6061-T6 相当の合成試験値を使う' }).click();
  for (const v of record.variables) {
    await panel.getByLabel(`${v.name} 下限`).fill(String(v.min));
    await panel.getByLabel(`${v.name} 上限`).fill(String(v.max));
  }
  if (safetyFactor !== undefined) await panel.getByLabel('降伏安全率 以上').fill(safetyFactor);
  await expect(panel.getByRole('list', { name: '未確定の項目' }).getByRole('listitem')).toHaveCount(
    0,
  );
  await panel.getByRole('button', { name: '確認して保存' }).click();
  await expect(panel.getByRole('status', { name: '設計要求の状態' })).toHaveText(state);
}

// #306 (docs/autonomous-design/execution-design.md §5): the confirmed requirement of the bracket
// is run. The first generation is made from the base CAD and solved by the analysis' own Worker;
// its values come from the run, not from the form. A generation given by hand is solved next.
// What was solved, and what stopped, is in the saved record and in the history tab.
test('run the design generations of the bracket and keep what happened (#306)', async ({
  page,
}) => {
  test.skip(!process.env.FEM_MESHER_DIST, 'needs the mesher build');
  test.setTimeout(1_200_000);
  const { surface, sides, record } = await bracketAnalysis(page);
  const run = surface.locator('.design-run');
  const state = run.getByRole('status', { name: '設計実行の状態' });
  // Nothing runs before the requirement is confirmed.
  await surface.getByRole('tab', { name: '設計実行' }).click();
  await expect(state).toContainText('設計要求がまだ保存されていません');
  await expect(run.getByRole('button', { name: '初期案を作って評価' })).toBeDisabled();
  await confirmBracketRequirement(surface, record);

  await surface.getByRole('tab', { name: '設計実行' }).click();
  await expect(state).toHaveText(/評価 0 \/ \d+ 回、世代 0 \/ \d+/);
  await run.getByRole('button', { name: '初期案を作って評価' }).click();
  await expect(run.getByRole('status', { name: '設計実行の進捗' })).toBeVisible();
  const result = run.getByRole('status', { name: '設計実行の結果' });
  await expect(result).toHaveText('実行が終わりました。', { timeout: 600_000 });
  const rows = run.getByRole('table', { name: '世代と評価' }).locator('tbody tr');
  await expect(rows).toHaveCount(1);
  // G0: the initial bracket, solved and verified, and short of the safety factor of 3.
  const cells = async (i: number) => rows.nth(i).locator('th, td').allInnerTexts();
  const g0 = await cells(0);
  expect(g0.slice(0, 4)).toEqual(['G0', '4 / 3 / 2', '評価済み', '未達']);
  expect(Number(g0[4])).toBeGreaterThan(40);
  expect(Number(g0[5])).toBeGreaterThan(0.3);
  expect(Number(g0[5])).toBeLessThan(0.35);
  expect(Number(g0[6])).toBeGreaterThan(0.9);
  expect(Number(g0[6])).toBeLessThan(1.2);
  await expect(state).toHaveText(/評価 1 \/ \d+ 回、世代 1 \/ \d+/);

  // A generation given by hand: outside the range it is refused, inside it is made and solved.
  await run.getByLabel('板厚 の寸法').fill('20');
  await run.getByLabel('リブ厚 の寸法').fill('10');
  await run.getByLabel('隅R の寸法').fill('2');
  await expect(run.getByText('寸法が設計変数の範囲の外です。')).toBeVisible();
  await expect(run.getByRole('button', { name: '世代を足す' })).toBeDisabled();
  await run.getByLabel('板厚 の寸法').fill('4');
  await run.getByRole('button', { name: '世代を足す' }).click();
  await expect(rows).toHaveCount(2, { timeout: 120_000 });
  expect((await cells(1)).slice(0, 4)).toEqual(['G1', '4 / 10 / 2', '未評価', '—']);
  await run.getByRole('button', { name: '実行・再開' }).click();
  await expect(result).toHaveText('実行が終わりました。', { timeout: 600_000 });
  // This candidate's two mesh levels do not agree on the stress (#343: its mesh passes the
  // quality check since a failing mesh is made again): held, with no safety factor made up.
  const g1 = await cells(1);
  expect(g1[2]).toContain('保留');
  expect(g1[3]).toBe('保留');
  expect(g1[6]).toBe('—');
  expect(g1.at(-1)).toBe('手入力');
  await page.screenshot({ path: test.info().outputPath('design-run.png') });

  // The record is saved: after a reload the generations and their evaluations are there, and
  // the history shows this record, not the hand-made example.
  await page.reload();
  await expect(sides).toBeVisible({ timeout: 300_000 });
  await sides.getByRole('tab', { name: '設計' }).click();
  await surface.getByRole('tab', { name: '設計実行' }).click();
  await expect(rows).toHaveCount(2);
  expect((await cells(0)).slice(0, 4)).toEqual(['G0', '4 / 3 / 2', '評価済み', '未達']);
  await expect(state).toHaveText(/評価 2 \/ \d+ 回、世代 2 \/ \d+/);
  await surface.getByRole('tab', { name: '設計履歴' }).click();
  const view = surface.getByRole('region', { name: '世代の比較' });
  await expect(view).toBeVisible();
  await expect(view.getByText('合成例')).toHaveCount(0);
  await expect(view.getByRole('rowheader', { name: 'G0' }).first()).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await surface.getByRole('tab', { name: '設計実行' }).click();
  await expect(state).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.setViewportSize({ width: 390, height: 2400 });
  await page.screenshot({ path: test.info().outputPath('design-run-mobile.png') });
});

// #307 (docs/autonomous-design/execution-design.md §6): the loop that proposes. The rule proposer
// is chosen, so no AI is called. The first generation is solved, proposals become generations
// that say where they came from, and the loop stops for a reason that is saved with the record.
// The AI proposer has no Host service here: it is offered as unavailable and nothing stands in.
test('propose and evaluate design generations until a reason to stop (#307)', async ({ page }) => {
  test.skip(!process.env.FEM_MESHER_DIST, 'needs the mesher build');
  test.setTimeout(2_400_000);
  const { surface, sides, record } = await bracketAnalysis(page);
  await confirmBracketRequirement(surface, record);
  await surface.getByRole('tab', { name: '設計実行' }).click();
  const run = surface.locator('.design-run');
  const loop = run.getByRole('button', { name: '評価して提案を続ける' });
  await run.getByLabel('提案器').selectOption({ label: 'AI' });
  await expect(run.getByText('この Host に AI を呼ぶサービスが設定されていない')).toBeVisible();
  await expect(loop).toBeDisabled();
  await run.getByLabel('提案器').selectOption({ label: '規則（AIを使わない）' });
  await loop.click();
  const stop = run.getByRole('status', { name: '停止の理由' });
  await expect(stop).toBeVisible({ timeout: 2_000_000 });
  await expect(run.getByRole('status', { name: '設計実行の結果' })).toContainText('停止しました');
  const rows = run.getByRole('table', { name: '世代と評価' }).locator('tbody tr');
  const cells = async (i: number) => rows.nth(i).locator('th, td').allInnerTexts();
  const count = await rows.count();
  expect(count).toBeGreaterThan(1);
  expect((await cells(0)).slice(0, 4)).toEqual(['G0', '4 / 3 / 2', '評価済み', '未達']);
  expect((await cells(0)).at(-1)).toBe('初期案');
  for (let i = 1; i < count; i += 1) {
    const row = await cells(i);
    expect(row.at(-1)).toBe('規則の提案');
    // Every proposed generation was evaluated or says why not: none is left waiting.
    expect(row[2]).not.toContain('未評価');
  }
  // What was proposed is shown with its parent and what changed.
  const proposal = run.getByRole('region', { name: 'G1 の提案' });
  await expect(proposal).toContainText('規則の提案・rule、親 G0');
  await expect(proposal.getByRole('listitem').first()).toContainText('→');
  const reason = await stop.innerText();
  await page.screenshot({ path: test.info().outputPath('design-loop.png'), fullPage: true });

  // The stop and the generations are in the saved record.
  await page.reload();
  await expect(sides).toBeVisible({ timeout: 300_000 });
  await sides.getByRole('tab', { name: '設計' }).click();
  await surface.getByRole('tab', { name: '設計実行' }).click();
  await expect(rows).toHaveCount(count);
  await expect(stop).toHaveText(reason);
  expect((await cells(1)).at(-1)).toBe('規則の提案');

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(stop).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.setViewportSize({ width: 390, height: 2800 });
  await page.screenshot({ path: test.info().outputPath('design-loop-mobile.png') });
});

// U1 (docs/autonomous-design/execution-design.md §6.2): the Host's AI service, as both design
// panels use it. The service is stood in for at the network here and says it is a replay, so no
// model is called: the requirement is read through it and the loop takes its proposals from it.
// What it answers is checked like any other answer; when it stops answering the loop stops and
// says so, and the rule proposer does not take over.
test('read the requirement and take proposals through the Host AI service (AI Host)', async ({
  page,
}) => {
  test.skip(!process.env.FEM_MESHER_DIST, 'needs the mesher build');
  test.setTimeout(2_400_000);
  const demo = bracketDesignFixture('demo').record;
  const asked: { task: string; input: Record<string, unknown> }[] = [];
  const service = { kind: 'recorded', provider: 'recorded', model: 'bracket-demo' };
  // The second reading waits here until the test lets it answer.
  let held: Promise<void> = Promise.resolve();
  await page.route('**/__design-ai/status', (route) =>
    route.fulfill({ json: { available: true, ...service } }),
  );
  await page.route('**/__design-ai/complete', async (route) => {
    const body = route.request().postDataJSON() as (typeof asked)[number];
    asked.push(body);
    if (body.task === 'extract') await held;
    if (body.task === 'extract')
      return route.fulfill({
        json: {
          ...service,
          output: {
            objective: { metric: 'mass', sense: 'minimize', quote: 'できるだけ軽く' },
            constraints: [
              {
                metric: 'max-displacement',
                bound: 'max',
                value: 0.5,
                unit: 'mm',
                quote: '0.5 mm以下',
              },
              { metric: 'yield-safety-factor', bound: 'min', value: 2, unit: '', quote: '2以上' },
            ],
            loads: [
              {
                role: 'load-face',
                value: 500,
                unit: 'N',
                direction: { x: 1, y: 0, z: 0 },
                quote: '500 N',
              },
            ],
            fixtures: [{ role: 'mount-face', quote: '取付面をボルトで固定し' }],
            material: {
              name: 'A6061-T6相当',
              youngsModulus: null,
              poissonsRatio: null,
              density: null,
              yield: null,
              strengthSource: null,
              conditions: null,
            },
          },
        },
      });
    if (body.input.proposalsMade === 0)
      return route.fulfill({
        json: {
          ...service,
          output: {
            parent: 'G0',
            changes: [
              {
                parameterId: demo.variables[0]!.parameterId,
                to: 6,
                reason: '安全率 1.0 が下限 2 に届かないため、板厚を増やす。',
              },
              {
                parameterId: demo.variables[1]!.parameterId,
                to: 4,
                reason: '曲げを受ける根元の剛性を上げる。',
              },
              {
                parameterId: demo.variables[2]!.parameterId,
                to: 2.5,
                reason: '隅の応力の山を下げる。',
              },
            ],
            // The model's own claim of what is unmet is not what is kept.
            unmet: ['made-up'],
            rationale: '初期案は安全率が未達なので、板厚を中心に剛性と強度を上げる。',
            predicted: { mass: 0.07, 'max-displacement': null, 'yield-safety-factor': 2.3 },
          },
        },
      });
    // The recording has no further answer.
    return route.fulfill({ json: { ...service, output: null } });
  });
  const { surface: again } = await bracketAnalysis(page);
  const replay = '記録の再生（AI を呼ばない。bracket-demo）';
  // The requirement is read through the service; the safety factor of 2 comes from the text.
  await confirmBracketRequirement(again, demo, undefined, replay);
  await expect(again.locator('.design-requirement').getByLabel('降伏安全率 以上')).toHaveValue('2');
  expect(asked.map((a) => a.task)).toEqual(['extract']);
  expect(asked[0]!.input.text).toBe(demo.requirement.sourceText);

  await again.getByRole('tab', { name: '設計実行' }).click();
  const run = again.locator('.design-run');
  await run.getByLabel('提案器').selectOption({ label: replay });
  await run.getByRole('button', { name: '評価して提案を続ける' }).click();
  const stop = run.getByRole('status', { name: '停止の理由' });
  await expect(stop).toBeVisible({ timeout: 2_000_000 });
  const rows = run.getByRole('table', { name: '世代と評価' }).locator('tbody tr');
  const cells = async (i: number) => rows.nth(i).locator('th, td').allInnerTexts();
  await expect(rows).toHaveCount(2);
  const g1 = await cells(1);
  // A replay is shown as a replay, not as an AI's proposal.
  expect([...g1.slice(0, 4), g1.at(-1)]).toEqual([
    'G1',
    '6 / 4 / 2.5',
    '評価済み',
    '適合',
    '記録の再生',
  ]);
  await expect(run.getByRole('region', { name: 'G1 の提案' })).toContainText(
    '記録の再生・recorded:bracket-demo、親 G0',
  );
  await expect(run.getByRole('region', { name: 'G1 の提案' })).toContainText(
    '板厚を中心に剛性と強度を上げる',
  );
  type Kept = { designRecord: { versions: { content: DesignRecord }[] } };
  const record = ((await nativeArtifact(page)) as unknown as Kept).designRecord.versions.at(
    -1,
  )!.content;
  // The service stopped answering: the loop stops for that reason and no rule proposal follows.
  expect(record.stop).toMatchObject({ reason: 'proposer-unavailable' });
  expect(record.generations.map((g) => [g.id, g.origin, g.values])).toEqual([
    ['G0', 'initial', [4, 3, 2]],
    ['G1', 'ai-proposal', [6, 4, 2.5]],
  ]);
  const g1Proposal = record.generations[1]!.proposal!;
  expect(g1Proposal.proposer).toBe('recorded:bracket-demo');
  expect(g1Proposal.unmet).not.toContain('made-up');
  expect(g1Proposal.unmet.length).toBeGreaterThan(0);
  expect(record.generations[1]!.evaluations.at(-1)).toMatchObject({
    status: 'evaluated',
    verdict: 'pass',
    provenance: 'solved',
  });
  // The proposer was told measured values only, and asked twice.
  const proposals = asked.filter((a) => a.task === 'propose');
  expect(proposals.map((p) => p.input.proposalsMade)).toEqual([0, 1]);
  const told = proposals[0]!.input.generations as { id: string; state: string }[];
  expect(told.map((g) => [g.id, g.state])).toEqual([['G0', 'evaluated']]);
  await page.screenshot({ path: test.info().outputPath('ai-host-run.png'), fullPage: true });

  // A reading that answers late starts from the record as it is then: a decision made while the
  // service was still reading stays, with both generations, and only the confirmation goes.
  let answer = () => {};
  held = new Promise<void>((resolve) => (answer = resolve));
  await again.getByRole('tab', { name: '設計要求' }).click();
  const requirementPanel = again.locator('.design-requirement');
  await requirementPanel.getByRole('button', { name: '要求を読み取る' }).click();
  await expect.poll(() => asked.filter((a) => a.task === 'extract').length).toBe(2);
  await again.getByRole('tab', { name: '設計履歴' }).click();
  const decisions = again
    .getByRole('region', { name: '世代の比較' })
    .getByRole('region', { name: 'この世代の操作' });
  await expect(decisions).toHaveAttribute('data-generation', 'G1');
  await decisions.getByRole('button', { name: '却下', exact: true }).click();
  await expect(
    decisions.getByRole('list', { name: 'この世代の判断の履歴' }).locator('li'),
  ).toHaveAttribute('data-action', 'rejected');
  answer();
  await again.getByRole('tab', { name: '設計要求' }).click();
  await expect(requirementPanel.getByText('確認を外しました')).toBeVisible();
  const late = ((await nativeArtifact(page)) as unknown as Kept).designRecord.versions.at(
    -1,
  )!.content;
  expect(late.requirement.confirmation).toBeFalsy();
  expect(late.generations.map((g) => g.id)).toEqual(['G0', 'G1']);
  expect(late.decisions.map((d) => [d.generationId, d.action])).toEqual([['G1', 'rejected']]);

  // A reading that answers after another record was read in belongs to the record before: the
  // imported record stays as the file has it, confirmed, and nothing of the old answer is saved.
  await confirmBracketRequirement(again, demo, undefined, replay, /^確認済み/);
  const reconfirmed = ((await nativeArtifact(page)) as unknown as Kept).designRecord.versions.at(
    -1,
  )!.content;
  expect(reconfirmed.requirement.confirmation).toBeTruthy();
  expect(reconfirmed.decisions).toHaveLength(1);
  const before = asked.filter((a) => a.task === 'extract').length;
  held = new Promise<void>((resolve) => (answer = resolve));
  await requirementPanel.getByRole('button', { name: '要求を読み取る' }).click();
  await expect.poll(() => asked.filter((a) => a.task === 'extract').length).toBe(before + 1);
  await again.getByRole('tab', { name: '設計履歴' }).click();
  // The record as it was right after the run: confirmed, both generations, no decision yet.
  const file = again.getByRole('region', { name: '設計記録のファイル' });
  await file.locator('input[type="file"]').setInputFiles({
    name: 'after-run.json',
    mimeType: 'application/json',
    buffer: Buffer.from(writeDesignRecordFile(record)),
  });
  await expect(file.locator('[data-record-file]')).toHaveAttribute('data-record-file', 'ok');
  const answered = page.waitForResponse('**/__design-ai/complete');
  answer();
  await answered;
  await again.getByRole('tab', { name: '設計要求' }).click();
  await expect(requirementPanel.getByRole('status', { name: '設計要求の状態' })).toHaveText(
    /^確認済み/,
  );
  // The late answer had time to be written, had it been taken.
  await page.waitForTimeout(1_500);
  const kept = ((await nativeArtifact(page)) as unknown as Kept).designRecord.versions.at(
    -1,
  )!.content;
  expect(kept).toEqual(record);
  await expect(requirementPanel.getByRole('status', { name: '設計要求の状態' })).toHaveText(
    /^確認済み/,
  );
});

// #310: the integration demo of the bracket in one pass, on the real kernel, mesher and solver.
// The demo's requirement (a safety factor of 2 and its ranges) is confirmed; the rule proposer
// is chosen, so no AI is called. The initial bracket falls short, the first proposal passes, and
// the loop stops for a reason that is kept. A generation by hand whose mesh levels do not agree
// is held. The history compares the initial and the passing shape with their own solved fields,
// its numbers are the saved record's, and the passing one is adopted into the CAD and recorded
// once the CAD is saved. The STEP read-back of the adopted shape is in the kernel test
// (design-runner.kernel.test.ts); the same screens are then checked at a phone's width.
test('the bracket demo from the requirement to the adopted shape (#310)', async ({ page }) => {
  test.skip(!process.env.FEM_MESHER_DIST, 'needs the mesher build');
  test.setTimeout(3_000_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const { surface, sides } = await bracketAnalysis(page);
  const demo = bracketDesignFixture('demo').record;
  await confirmBracketRequirement(surface, demo);
  await expect(surface.locator('.design-requirement').getByLabel('降伏安全率 以上')).toHaveValue(
    '2',
  );
  // The requirement as it was typed and read, once the part is drawn again after the save.
  await expect(surface.getByText('Evaluating the analysed part')).toHaveCount(0, {
    timeout: 300_000,
  });
  await surface
    .locator('.design-requirement')
    .getByLabel('要求文')
    .evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await page.screenshot({ path: test.info().outputPath('picture-requirement.png') });

  // The loop: evaluated and proposed until it stops.
  await surface.getByRole('tab', { name: '設計実行' }).click();
  const run = surface.locator('.design-run');
  await run.getByLabel('提案器').selectOption({ label: 'AI' });
  await expect(run.getByRole('button', { name: '評価して提案を続ける' })).toBeDisabled();
  await run.getByLabel('提案器').selectOption({ label: '規則（AIを使わない）' });
  await run.getByRole('button', { name: '評価して提案を続ける' }).click();
  const stop = run.getByRole('status', { name: '停止の理由' });
  await expect(stop).toContainText('世代数の上限に達しました。', { timeout: 2_400_000 });
  const rows = run.getByRole('table', { name: '世代と評価' }).locator('tbody tr');
  const cells = async (i: number) => rows.nth(i).locator('th, td').allInnerTexts();
  await expect(rows).toHaveCount(8);
  const g0 = await cells(0);
  const g1 = await cells(1);
  expect([...g0.slice(0, 4), g0.at(-1)]).toEqual(['G0', '4 / 3 / 2', '評価済み', '未達', '初期案']);
  expect([...g1.slice(0, 4), g1.at(-1)]).toEqual([
    'G1',
    '6 / 4 / 2.5',
    '評価済み',
    '適合',
    '規則の提案',
  ]);
  expect(Number(g0[6])).toBeLessThan(2);
  expect(Number(g1[6])).toBeGreaterThan(2);
  expect(Number(g1[5])).toBeLessThan(0.5);
  // G2: the two mesh levels do not agree on the stress, so it is held. G3 and G4, smaller steps
  // towards a lighter bracket, are verified and still pass (#343: their meshes pass the quality
  // check since a failing mesh is made again). G5 is held: it could not be verified, which is
  // not a step without improvement (#345), so the loop goes on. G6 and G7, shorter steps, are
  // verified and short of the safety factor. The record then has the 8 generations the
  // requirement allows, and the loop stops there.
  const held = async (i: number) => {
    const row = await cells(i);
    expect(row[2]).toContain('保留');
    expect(row[3]).toBe('保留');
    expect(row.at(-1)).toBe('規則の提案');
  };
  await held(2);
  const mass = [0, 1, 3, 4].map(async (i) => Number((await cells(i))[4]));
  for (const i of [3, 4]) {
    const row = await cells(i);
    expect([row[2], row[3], row.at(-1)]).toEqual(['評価済み', '適合', '規則の提案']);
    expect(Number(row[6])).toBeGreaterThanOrEqual(2);
  }
  const [, m1, m3, m4] = await Promise.all(mass);
  expect(m3).toBeLessThan(m1!);
  expect(m4).toBeLessThan(m3!);
  await held(5);
  for (const i of [6, 7]) {
    const row = await cells(i);
    expect([row[2], row[3], row.at(-1)]).toEqual(['評価済み', '未達', '規則の提案']);
    expect(Number(row[6])).toBeLessThan(2);
  }
  // The rule's reason for G1 is shown with the proposal, apart from what was measured.
  await expect(run.getByRole('region', { name: 'G1 の提案' })).toContainText(
    '規則の提案・rule、親 G0',
  );
  await page.screenshot({ path: test.info().outputPath('demo-run.png'), fullPage: true });

  // The saved record is what the screen says: real solves, their verdicts and the stop.
  type Kept = { designRecord: { versions: { content: DesignRecord }[] } };
  const kept = async () =>
    ((await nativeArtifact(page)) as unknown as Kept).designRecord.versions.at(-1)!.content;
  const record = await kept();
  expect(record.stop).toMatchObject({ reason: 'generation-limit' });
  expect(record.generations).toHaveLength(record.requirement.limits.generations);
  expect(record.generations.map((g) => [g.id, g.origin, g.values])).toEqual([
    ['G0', 'initial', [4, 3, 2]],
    ['G1', 'rule-proposal', [6, 4, 2.5]],
    ...[2, 3, 4, 5, 6, 7].map((i) => [`G${i}`, 'rule-proposal', record.generations[i]!.values]),
  ]);
  const last = (i: number) => record.generations[i]!.evaluations.at(-1)!;
  expect(
    record.generations.map((_, i) => [last(i).status, last(i).verdict, last(i).provenance]),
  ).toEqual([
    ['evaluated', 'fail', 'solved'],
    ['evaluated', 'pass', 'solved'],
    ['held', 'hold', 'solved'],
    ['evaluated', 'pass', 'solved'],
    ['evaluated', 'pass', 'solved'],
    ['held', 'hold', 'solved'],
    ['evaluated', 'fail', 'solved'],
    ['evaluated', 'fail', 'solved'],
  ]);
  expect(last(1).run?.status).toBe('verified');

  // The history: G0 beside G1, each with the fields of its own solve, and the record's numbers.
  await surface.getByRole('tab', { name: '設計履歴' }).click();
  const view = surface.getByRole('region', { name: '世代の比較' });
  await expect(view.getByText('合成例')).toHaveCount(0);
  await view.getByLabel('比較先の世代').selectOption('G1');
  await view.getByLabel('比較元の世代').selectOption('G0');
  const decisions = view.getByRole('region', { name: 'この世代の操作' });
  await expect(decisions).toHaveAttribute('data-generation', 'G1');
  const pane = (side: 'a' | 'b') =>
    view.getByRole('region', { name: '2世代の3D比較' }).locator(`[data-side="${side}"]`);
  await expect(pane('a')).toHaveAttribute('data-generation', 'G0');
  await expect(pane('b')).toHaveAttribute('data-generation', 'G1');
  // The Host holds the fields of the newest few solves only (#349). After the eight generations
  // of this run those of G0 and G1 are gone, and the history says so; each is shown again once
  // it is evaluated again, with the same judgement.
  for (const side of ['a', 'b'] as const)
    await expect(pane(side)).toHaveAttribute('data-missing-fields', 'no-fields');
  for (const id of ['G1', 'G0']) {
    await view.getByLabel('比較先の世代').selectOption(id);
    await expect(decisions).toHaveAttribute('data-generation', id);
    await decisions.getByRole('button', { name: '再評価', exact: true }).click();
    await expect(decisions.locator(`[data-running="${id}"]`)).toBeVisible();
    await expect(decisions.locator('[data-running]')).toHaveCount(0, { timeout: 600_000 });
  }
  await view.getByLabel('比較先の世代').selectOption('G1');
  await view.getByLabel('比較元の世代').selectOption('G0');
  await expect(decisions).toHaveAttribute('data-generation', 'G1');
  for (const side of ['a', 'b'] as const) {
    await expect(pane(side)).toHaveAttribute('data-shown', 'fields', { timeout: 120_000 });
    await expect(pane(side).locator('figcaption')).toContainText('実求解');
    await expect(pane(side).locator('figcaption')).not.toContainText('合成');
  }
  const table = view.getByRole('table', { name: '世代の一覧' });
  for (const i of [0, 1]) {
    const row = table.locator(`tr[data-generation="G${i}"]`);
    await expect(row.locator('td[data-verdict]')).toHaveAttribute('data-verdict', last(i).verdict!);
    await expect(row.locator('td[data-verdict]')).toContainText('実求解');
    for (const metric of ['mass', 'max-displacement', 'yield-safety-factor'])
      await expect(row.locator(`td[data-metric="${metric}"]`)).toHaveAttribute(
        'data-value',
        String(last(i).measures[metric as 'mass']!.value),
      );
  }
  await view.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('demo-history.png'), fullPage: true });
  // The pictures of the demo (#310): the comparison shown large, in each way of looking at it.
  const replay = view.getByRole('region', { name: '履歴の再生' });
  const pictures = async (suffix: string) => {
    await replay.getByLabel('再生する世代').selectOption('G1');
    await expect(replay.locator('.design-replay-step')).toHaveAttribute('data-generation', 'G1');
    await expect(view.getByLabel('比較元の世代')).toHaveValue('G0');
    await view.getByRole('button', { name: '大きく表示' }).click();
    await expect(view).toHaveAttribute('data-wide', 'true');
    for (const [label, shown, name] of [
      [/^形状/, 'shape', 'shape'],
      [/^応力/, 'fields', 'stress'],
      [/^変形/, 'fields', 'deformation'],
    ] as const) {
      await view.getByRole('radio', { name: label }).first().check();
      for (const side of ['a', 'b'] as const)
        await expect(pane(side)).toHaveAttribute('data-shown', shown, { timeout: 120_000 });
      await pane('a').scrollIntoViewIfNeeded();
      // The view is drawn on the frame after its data arrives.
      await page.waitForTimeout(1_000);
      await page.screenshot({ path: test.info().outputPath(`picture-${name}${suffix}.png`) });
    }
    await replay.evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await page.screenshot({ path: test.info().outputPath(`picture-replay${suffix}.png`) });
    await view
      .locator('.design-chart')
      .first()
      .evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await page.screenshot({ path: test.info().outputPath(`picture-trend${suffix}.png`) });
    await page.keyboard.press('Escape');
    await expect(view).not.toHaveAttribute('data-wide', 'true');
  };
  await pictures('');
  // The same at a phone's width, while the solved fields are still held (they are not kept
  // across the reload that follows the adoption).
  const desktop = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 844 });
  await pictures('-mobile');
  await page.setViewportSize(desktop);

  // Adoption: confirmed in the history, applied in the CAD's own review, recorded after a save.
  const button = (name: string) => decisions.getByRole('button', { name, exact: true });
  await expect(button('採用…')).toBeEnabled({ timeout: 120_000 });
  await button('採用…').click();
  const confirm = decisions.getByRole('group', { name: '採用の確認' });
  await expect(confirm.getByRole('table', { name: '変わる寸法' })).toContainText('板厚');
  await confirm.getByRole('button', { name: 'CADで確認して採用' }).click();
  await cadReady(page);
  const proposal = page.getByLabel('最適化候補', { exact: true });
  await expect(proposal).toContainText('設計記録の世代 G1');
  await proposal.getByRole('button', { name: 'CADに採用' }).click();
  await expect(proposal).toHaveCount(0, { timeout: 120_000 });
  await cadReady(page);
  const cad = (await nativeArtifact(page)).draft.content as CadDocument;
  expect(
    demo.variables.map((v) => cad.parameters.find((p) => p.id === v.parameterId)!.value),
  ).toEqual([6, 4, 2.5]);
  await save(page, 2);
  const saved = (await nativeArtifact(page)).versions.at(-1)!;
  await page.screenshot({ path: test.info().outputPath('demo-cad-adopted.png') });
  // The adopted shape in the CAD editor at a phone's width, then back.
  await page.setViewportSize({ width: 390, height: 844 });
  await cadReady(page);
  // The drawers cover the shape at this width: the picture is of the shape, in focus mode.
  const focus = page.getByRole('button', { name: 'Focus mode', exact: true });
  await focus.click();
  await expect(focus).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Fit view', exact: true }).click();
  await page.waitForTimeout(500);
  await page.screenshot({ path: test.info().outputPath('picture-cad-adopted-mobile.png') });
  await focus.click();
  await expect(focus).toHaveAttribute('aria-pressed', 'false');
  await page.setViewportSize(desktop);
  await cadReady(page);
  const nav = page.getByRole('navigation', { name: 'Artifacts', exact: true });
  if (!(await nav.isVisible()))
    await page.getByRole('button', { name: 'Toggle library', exact: true }).click();
  await nav.getByRole('button', { name: /Bracket analysis/ }).click();
  await expect(sides).toBeVisible({ timeout: 300_000 });
  await sides.getByRole('tab', { name: '設計' }).click();
  await surface.getByRole('tab', { name: '設計履歴' }).click();
  const history = decisions.getByRole('list', { name: 'この世代の判断の履歴' });
  await view.getByLabel('比較先の世代').selectOption('G1');
  await view.getByLabel('比較元の世代').selectOption('G0');
  await expect(decisions).toHaveAttribute('data-generation', 'G1');
  await expect(history.locator('li')).toHaveCount(1, { timeout: 60_000 });
  await expect(history.locator('li')).toHaveAttribute('data-action', 'adopted');
  await expect(history.locator('li')).toContainText(saved.versionId);
  await expect(decisions).toHaveAttribute('data-applied', 'true');
  const after = await kept();
  expect(after.decisions).toMatchObject([{ action: 'adopted', generationId: 'G1' }]);
  // The held generation is not offered for adoption.
  await view.getByLabel('枝').selectOption('G5');
  await view.getByLabel('比較先の世代').selectOption('G5');
  await expect(decisions).toHaveAttribute('data-generation', 'G5');
  await expect(button('採用…')).toBeDisabled();
  await view.getByLabel('比較先の世代').selectOption('G1');
  await view.getByLabel('比較元の世代').selectOption('G0');
  await expect(decisions).toHaveAttribute('data-generation', 'G1');
  await decisions.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('demo-adopted.png'), fullPage: true });

  // At a phone's width: the run, its stop and the adoption are all there, without sideways scroll.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(decisions).toHaveAttribute('data-applied', 'true');
  await expect(history.locator('li')).toHaveAttribute('data-action', 'adopted');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await surface.getByRole('tab', { name: '設計実行' }).click();
  await expect(stop).toContainText('世代数の上限に達しました。');
  await expect(rows).toHaveCount(8);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.setViewportSize({ width: 390, height: 3200 });
  await page.screenshot({ path: test.info().outputPath('demo-run-mobile.png') });
  await surface.getByRole('tab', { name: '設計履歴' }).click();
  await view.getByLabel('比較先の世代').selectOption('G1');
  await view.getByLabel('比較元の世代').selectOption('G0');
  await expect(decisions).toHaveAttribute('data-generation', 'G1');
  await expect(decisions).toHaveAttribute('data-applied', 'true');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: test.info().outputPath('demo-history-mobile.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await surface.getByRole('tab', { name: '設計要求' }).click();
  await expect(surface.locator('.design-requirement').getByLabel('要求文')).toHaveValue(
    demo.requirement.sourceText,
  );
  await surface
    .locator('.design-requirement')
    .getByLabel('要求文')
    .evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await page.screenshot({ path: test.info().outputPath('picture-requirement-mobile.png') });
  expect(errors).toEqual([]);
});

// #309 (docs/autonomous-design/comparison-history-design.md, 過去案の再評価 and 採用・却下), on
// the saved record of a real run: a generation is evaluated again under a new evaluation, a
// cancelled re-evaluation leaves the one before it current, a rejection is saved without touching
// the CAD, and a generation that does not pass is not adopted. All of it is still there after a
// reload.
test('evaluate again, cancel and reject a solved generation from the history (#309)', async ({
  page,
}) => {
  test.skip(!process.env.FEM_MESHER_DIST, 'needs the mesher build');
  test.setTimeout(1_500_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const { surface, sides, record } = await bracketAnalysis(page);
  await confirmBracketRequirement(surface, record);
  await surface.getByRole('tab', { name: '設計実行' }).click();
  const run = surface.locator('.design-run');
  const state = run.getByRole('status', { name: '設計実行の状態' });
  await run.getByRole('button', { name: '初期案を作って評価' }).click();
  await expect(run.getByRole('status', { name: '設計実行の結果' })).toHaveText(
    '実行が終わりました。',
    { timeout: 600_000 },
  );
  await expect(state).toHaveText(/評価 1 \/ \d+ 回、世代 1 \/ \d+/);
  const cadBefore = JSON.stringify((await nativeArtifact(page)).draft.content);

  await surface.getByRole('tab', { name: '設計履歴' }).click();
  const view = surface.getByRole('region', { name: '世代の比較' });
  const decisions = view.getByRole('region', { name: 'この世代の操作' });
  const step = view.locator('.design-replay-step');
  const button = (name: string) => decisions.getByRole('button', { name, exact: true });
  await expect(decisions).toHaveAttribute('data-generation', 'G0');
  await expect(decisions.locator('[data-stand-in]')).toHaveCount(0);
  // Solved and short of the safety factor: looked at and evaluated again, not adopted.
  await expect(button('採用…')).toBeDisabled();
  await expect(decisions.locator('[data-reason="not-passing"]')).toContainText('採用');
  await expect(step.locator('[data-verdict]')).toHaveAttribute('data-verdict', 'fail');
  const shown = () =>
    view.getByRole('table', { name: '世代の一覧' }).locator('tr[data-generation="G0"]').innerText();
  const first = await shown();

  // Evaluated again by the analysis' own solver: one more evaluation, the same judgement.
  await button('再評価').click();
  await expect(decisions.locator('[data-running="G0"]')).toBeVisible();
  await expect(button('却下')).toBeDisabled();
  await expect(decisions.locator('[data-notice="true"]')).toContainText('再評価が終わりました', {
    timeout: 600_000,
  });
  await expect(step.locator('[data-verdict]')).toHaveAttribute('data-verdict', 'fail');
  expect(await shown()).toBe(first);
  await surface.getByRole('tab', { name: '設計実行' }).click();
  await expect(state).toHaveText(/評価 2 \/ \d+ 回、世代 1 \/ \d+/);
  await surface.getByRole('tab', { name: '設計履歴' }).click();

  // Cancelled: the attempt is kept as cancelled; the evaluation before it stays current.
  await button('再評価').click();
  await expect(decisions.locator('[data-running="G0"]')).toBeVisible();
  await button('再評価を取消').click();
  await expect(decisions.locator('[data-notice="false"]')).toContainText('取り消しました', {
    timeout: 120_000,
  });
  await expect(step).toContainText('評価あり（再評価は取消）');
  await expect(step.locator('[data-verdict]')).toHaveAttribute('data-verdict', 'fail');
  // The same values and verdict; only the state names the cancelled attempt.
  expect((await shown()).replace('（再評価は取消）', '')).toBe(first);

  // Rejected: one decision on the current evaluation, saved with the record.
  await button('却下').click();
  await expect(decisions.locator('[data-result="true"]')).toContainText('CADは変えていません');
  const history = decisions.getByRole('list', { name: 'この世代の判断の履歴' });
  await expect(history.locator('li')).toHaveCount(1);
  await expect(history.locator('li')).toHaveAttribute('data-action', 'rejected');
  const rejected = await history.locator('li').getAttribute('data-evaluation');
  await expect(button('却下')).toBeDisabled();
  await decisions.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('design-decisions.png') });
  // The analysis' own content was not touched by any of it.
  expect(JSON.stringify((await nativeArtifact(page)).draft.content)).toBe(cadBefore);

  // Saved: after a reload the evaluations, the cancelled attempt and the rejection are there.
  await page.reload();
  await expect(sides).toBeVisible({ timeout: 300_000 });
  await sides.getByRole('tab', { name: '設計' }).click();
  await surface.getByRole('tab', { name: '設計履歴' }).click();
  await expect(decisions).toHaveAttribute('data-generation', 'G0');
  await expect(history.locator('li')).toHaveAttribute('data-evaluation', rejected!);
  await expect(step).toContainText('評価あり（再評価は取消）');
  await expect(button('却下')).toBeDisabled();
  await expect(decisions.locator('[data-reason="rejected"]')).toBeVisible();
  expect(errors).toEqual([]);
});

// #309 (comparison-history-design.md, 採用・却下 and 保存とUndo), on a record solved here: a
// generation that passes is confirmed in the history, reviewed and applied in the CAD by its
// ordinary proposal, and undone by one Undo with nothing recorded. Applied again, it is "adopted,
// unsaved" until the CAD is saved; then the adoption is recorded with that saved version, and it
// is there after a reload.
test('adopt a solved generation into the CAD, undo it, and record it once saved (#309)', async ({
  page,
}) => {
  test.skip(!process.env.FEM_MESHER_DIST, 'needs the mesher build');
  test.setTimeout(1_800_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const { surface, sides, record } = await bracketAnalysis(page);
  // A safety factor of 2: the initial bracket (about 1.0) falls short, a thicker one passes.
  await confirmBracketRequirement(surface, record, '2');
  await surface.getByRole('tab', { name: '設計実行' }).click();
  const run = surface.locator('.design-run');
  const result = run.getByRole('status', { name: '設計実行の結果' });
  await run.getByRole('button', { name: '初期案を作って評価' }).click();
  await expect(result).toHaveText('実行が終わりました。', { timeout: 600_000 });
  const rows = run.getByRole('table', { name: '世代と評価' }).locator('tbody tr');
  await run.getByLabel('板厚 の寸法').fill('6');
  await run.getByLabel('リブ厚 の寸法').fill('4');
  await run.getByLabel('隅R の寸法').fill('2');
  await run.getByRole('button', { name: '世代を足す' }).click();
  await expect(rows).toHaveCount(2, { timeout: 120_000 });
  await run.getByRole('button', { name: '実行・再開' }).click();
  await expect(rows.nth(1)).toContainText('適合', { timeout: 600_000 });
  await expect(run.getByRole('button', { name: '実行・再開' })).toBeEnabled({ timeout: 60_000 });
  expect((await rows.nth(0).locator('th, td').allInnerTexts()).slice(0, 4)).toEqual([
    'G0',
    '4 / 3 / 2',
    '評価済み',
    '未達',
  ]);

  const nav = page.getByRole('navigation', { name: 'Artifacts', exact: true });
  const open = async (name: RegExp) => {
    if (!(await nav.isVisible()))
      await page.getByRole('button', { name: 'Toggle library', exact: true }).click();
    await nav.getByRole('button', { name }).click();
  };
  const view = surface.getByRole('region', { name: '世代の比較' });
  const decisions = view.getByRole('region', { name: 'この世代の操作' });
  const history = decisions.getByRole('list', { name: 'この世代の判断の履歴' });
  const button = (name: string) => decisions.getByRole('button', { name, exact: true });
  const toHistory = async () => {
    await open(/Bracket analysis/);
    await expect(sides).toBeVisible({ timeout: 300_000 });
    await sides.getByRole('tab', { name: '設計' }).click();
    await surface.getByRole('tab', { name: '設計履歴' }).click();
    await expect(decisions).toHaveAttribute('data-generation', 'G1');
  };
  const dimensions = async () => {
    const held = ((await nativeArtifact(page)).draft.content as CadDocument).parameters;
    return record.variables.map((v) => held.find((p) => p.id === v.parameterId)!.value);
  };
  const proposal = page.getByLabel('最適化候補', { exact: true });
  /** From the history: confirm G1 and apply it in the CAD's own review. */
  const adopt = async () => {
    await expect(button('採用…')).toBeEnabled({ timeout: 120_000 });
    await button('採用…').click();
    const confirm = decisions.getByRole('group', { name: '採用の確認' });
    await expect(confirm.getByRole('table', { name: '変わる寸法' })).toContainText('板厚');
    await confirm.getByRole('button', { name: 'CADで確認して採用' }).click();
    await cadReady(page);
    await expect(proposal).toContainText('設計記録の世代 G1');
    await proposal.getByRole('button', { name: 'CADに採用' }).click();
    await expect(proposal).toHaveCount(0, { timeout: 120_000 });
    await cadReady(page);
    expect(await dimensions()).toEqual([6, 4, 2]);
  };

  await surface.getByRole('tab', { name: '設計履歴' }).click();
  await expect(decisions).toHaveAttribute('data-generation', 'G1');
  await expect(decisions).toHaveAttribute('data-applied', 'false');
  // #308: both generations were solved on this page, so their own fields are compared.
  const pane = (side: 'a' | 'b') =>
    view.getByRole('region', { name: '2世代の3D比較' }).locator(`[data-side="${side}"]`);
  await expect(pane('a')).toHaveAttribute('data-generation', 'G0');
  await expect(pane('b')).toHaveAttribute('data-generation', 'G1');
  for (const side of ['a', 'b'] as const) {
    await expect(pane(side)).toHaveAttribute('data-shown', 'fields', { timeout: 120_000 });
    await expect(pane(side)).not.toHaveAttribute('data-missing-fields');
  }
  await view.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('design-fields.png'), fullPage: true });

  // A hand edit of the draft that no generation made: nothing is adopted onto it, and the
  // history says why. One Undo in the CAD takes the edit back, and the adoption opens again.
  await expect(button('採用…')).toBeEnabled({ timeout: 120_000 });
  await open(/Plate/);
  await cadReady(page);
  const parameters = page.getByRole('list', { name: 'Parameters' });
  const elements = page.getByRole('button', { name: 'Toggle Elements', exact: true });
  if (!(await parameters.isVisible()) && (await elements.isVisible())) await elements.click();
  await parameters.getByRole('button', { name: /^隅R/ }).click();
  const value = page.locator('.cad-inspector').getByLabel(/^Value/);
  const inspector = page.getByRole('button', { name: 'Toggle Inspector', exact: true });
  if (!(await value.isVisible()) && (await inspector.isVisible())) await inspector.click();
  await value.fill('2.5');
  await value.press('Enter');
  await cadReady(page);
  expect(await dimensions()).toEqual([4, 3, 2.5]);
  await toHistory();
  await expect(button('採用…')).toBeDisabled();
  await expect(decisions.locator('[data-reason="stale"]')).toContainText(
    'CADの下書きが基準版から変更されています。',
  );
  await open(/Plate/);
  await cadReady(page);
  await undoStudyAdoption(page);
  expect(await dimensions()).toEqual([4, 3, 2]);
  await toHistory();
  await expect(decisions.locator('[data-reason="stale"]')).toHaveCount(0);

  await adopt();
  // One Undo takes the adoption back; nothing was recorded.
  await undoStudyAdoption(page);
  expect(await dimensions()).toEqual([4, 3, 2]);
  await toHistory();
  await expect(decisions.locator('[data-state="pending"]')).toHaveCount(0);
  await expect(history.locator('li')).toHaveCount(0);

  // Applied again and not saved: said so, and no second adoption starts.
  await adopt();
  await toHistory();
  await expect(decisions.locator('[data-state="pending"]')).toBeVisible();
  await expect(button('採用…')).toBeDisabled();
  await expect(history.locator('li')).toHaveCount(0);
  await decisions.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('design-adoption-pending.png') });
  // Kept over a reload: the draft is still the adopted shape, and it is still to be saved.
  await page.reload();
  await expect(sides).toBeVisible({ timeout: 300_000 });
  await sides.getByRole('tab', { name: '設計' }).click();
  await surface.getByRole('tab', { name: '設計履歴' }).click();
  await expect(decisions).toHaveAttribute('data-generation', 'G1');
  await expect(decisions.locator('[data-state="pending"]')).toBeVisible();
  await expect(history.locator('li')).toHaveCount(0);

  // The CAD is saved as its second version: the adoption is recorded with that version.
  await open(/Plate/);
  await cadReady(page);
  await save(page, 2);
  const saved = (await nativeArtifact(page)).versions.at(-1)!;
  await toHistory();
  await expect(decisions.locator('[data-notice="true"]')).toContainText('採用を記録しました');
  await expect(history.locator('li')).toHaveCount(1);
  await expect(history.locator('li')).toHaveAttribute('data-action', 'adopted');
  await expect(history.locator('li')).toContainText(saved.versionId);
  await expect(decisions).toHaveAttribute('data-applied', 'true');
  await expect(decisions.locator('[data-state="pending"]')).toHaveCount(0);
  await expect(button('採用…')).toBeDisabled();
  await decisions.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('design-adoption.png') });

  // Saved with the record: there after a reload, and the CAD still holds the adopted shape.
  await page.reload();
  await expect(sides).toBeVisible({ timeout: 300_000 });
  await sides.getByRole('tab', { name: '設計' }).click();
  await surface.getByRole('tab', { name: '設計履歴' }).click();
  await expect(decisions).toHaveAttribute('data-generation', 'G1');
  await expect(history.locator('li')).toHaveAttribute('data-action', 'adopted');
  await expect(decisions).toHaveAttribute('data-applied', 'true');
  await expect(decisions.locator('[data-state="pending"]')).toHaveCount(0);
  await expect(history.locator('li')).toHaveCount(1);
  // #373: the solved field is read back from the browser's saved results, not solved again.
  await expect(pane('b')).toHaveAttribute('data-shown', 'fields', { timeout: 120_000 });
  await expect(pane('b')).not.toHaveAttribute('data-missing-fields');
  expect(
    await page.evaluate(() =>
      Object.keys(localStorage).filter((k) => k.startsWith('design-adoption-pending')),
    ),
  ).toEqual([]);
  expect(errors).toEqual([]);
});

// #346 (#302・#309, comparison-history-design.md 保存とUndo): two generations that pass are solved
// here. A is adopted and the CAD saved, then B is adopted onto it and the CAD saved again. Undo in
// the CAD brings back A's shape and Redo B's; the history names the generation the CAD holds each
// time, and the two recorded adoptions keep the CAD versions they were saved as; it is all there
// after a reload. The whole scenario runs once per screen size, each on an analysis of its own:
// at 390 px the requirement, the solves, both adoptions and both saves are made on that screen.
async function adoptTwoGenerations(page: Page, shot: 'desktop' | 'mobile') {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const { surface, sides, record } = await bracketAnalysis(page);
  // The narrow screen from here on: the requirement, the solves, both adoptions and both saves.
  const narrow = shot === 'mobile';
  const fits = async () =>
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    ).toBe(true);
  if (narrow) await page.setViewportSize({ width: 390, height: 844 });
  // A safety factor of 2: the initial bracket (about 1.0) falls short; 6 / 4 / 2 and 7 / 4 / 3
  // are both solved, verified and above it.
  await confirmBracketRequirement(surface, record, '2');
  await surface.getByRole('tab', { name: '設計実行' }).click();
  const run = surface.locator('.design-run');
  await run.getByRole('button', { name: '初期案を作って評価' }).click();
  await expect(run.getByRole('status', { name: '設計実行の結果' })).toHaveText(
    '実行が終わりました。',
    { timeout: 600_000 },
  );
  const rows = run.getByRole('table', { name: '世代と評価' }).locator('tbody tr');
  const shapes = { G1: [6, 4, 2], G2: [7, 4, 3] } as const;
  type Id = keyof typeof shapes;
  const ids = Object.keys(shapes) as Id[];
  for (const [n, id] of ids.entries()) {
    const [t, rib, r] = shapes[id];
    await run.getByLabel('板厚 の寸法').fill(String(t));
    await run.getByLabel('リブ厚 の寸法').fill(String(rib));
    await run.getByLabel('隅R の寸法').fill(String(r));
    await run.getByRole('button', { name: '世代を足す' }).click();
    await expect(rows).toHaveCount(n + 2, { timeout: 120_000 });
    await run.getByRole('button', { name: '実行・再開' }).click();
    await expect(rows.nth(n + 1)).toContainText('適合', { timeout: 600_000 });
    await expect(run.getByRole('button', { name: '実行・再開' })).toBeEnabled({ timeout: 60_000 });
    expect(
      (
        await rows
          .nth(n + 1)
          .locator('th, td')
          .allInnerTexts()
      ).slice(0, 2),
    ).toEqual([id, shapes[id].join(' / ')]);
  }

  const nav = page.getByRole('navigation', { name: 'Artifacts', exact: true });
  const open = async (name: RegExp) => {
    if (!(await nav.isVisible()))
      await page.getByRole('button', { name: 'Toggle library', exact: true }).click();
    await nav.getByRole('button', { name }).click();
  };
  const view = surface.getByRole('region', { name: '世代の比較' });
  const decisions = view.getByRole('region', { name: 'この世代の操作' });
  const history = decisions.getByRole('list', { name: 'この世代の判断の履歴' });
  const button = (name: string) => decisions.getByRole('button', { name, exact: true });
  /** The history showing one generation: its branch first, since the two are siblings. */
  const pick = async (id: Id) => {
    const branch = view.getByLabel('枝');
    if (await branch.count()) await branch.selectOption(id);
    await view.getByLabel('比較先の世代').selectOption(id);
    await expect(decisions).toHaveAttribute('data-generation', id);
  };
  const toHistory = async () => {
    await open(/Bracket analysis/);
    await expect(sides).toBeVisible({ timeout: 300_000 });
    await sides.getByRole('tab', { name: '設計' }).click();
    // The run tab measures the shapes' volumes again in this session; the history's gates on
    // adoption wait for that.
    await surface.getByRole('tab', { name: '設計実行' }).click();
    await expect(rows).toHaveCount(3);
    await surface.getByRole('tab', { name: '設計履歴' }).click();
    await expect(view).toBeVisible();
  };
  const toCad = async () => {
    await open(/Plate/);
    await cadReady(page);
  };
  const cad = async () => {
    const held = await nativeArtifact(page);
    const parameters = (held.draft.content as CadDocument).parameters;
    return {
      dimensions: record.variables.map(
        (v) => parameters.find((p) => p.id === v.parameterId)!.value,
      ),
      versions: held.versions.map((v) => v.versionId),
    };
  };
  const proposal = page.getByLabel('最適化候補', { exact: true });
  /** From the history: confirm a generation, apply it in the CAD's review, save the CAD. */
  const adoptAndSave = async (id: Id, from: readonly number[], version: number) => {
    await pick(id);
    await expect(button('採用…')).toBeEnabled({ timeout: 120_000 });
    await button('採用…').click();
    const confirm = decisions.getByRole('group', { name: '採用の確認' });
    // The review starts from what the draft holds now: the base first, then the adopted A.
    const thickness = confirm
      .getByRole('table', { name: '変わる寸法' })
      .locator('tr', { hasText: '板厚' });
    await expect(thickness).toContainText(String(from[0]));
    await expect(thickness).toContainText(String(shapes[id][0]));
    await confirm.getByRole('button', { name: 'CADで確認して採用' }).click();
    await cadReady(page);
    await expect(proposal).toContainText(`設計記録の世代 ${id}`);
    await proposal.getByRole('button', { name: 'CADに採用' }).click();
    await expect(proposal).toHaveCount(0, { timeout: 120_000 });
    await cadReady(page);
    expect((await cad()).dimensions).toEqual([...shapes[id]]);
    await save(page, version);
    const saved = (await cad()).versions.at(-1)!;
    await toHistory();
    await pick(id);
    await expect(decisions.locator('[data-notice="true"]')).toContainText('採用を記録しました');
    await expect(history.locator('li')).toHaveCount(1);
    await expect(history.locator('li')).toHaveAttribute('data-action', 'adopted');
    await expect(history.locator('li')).toContainText(saved);
    await expect(decisions).toHaveAttribute('data-applied', 'true');
    await expect(decisions.locator('[data-state="pending"]')).toHaveCount(0);
    return saved;
  };
  /** What the history says while the CAD holds one generation's shape. */
  const holds = async (now: Id, versions: Record<Id, string>) => {
    await toHistory();
    for (const id of ids) {
      await pick(id);
      await expect(decisions).toHaveAttribute('data-applied', String(id === now));
      // Both adoptions stay recorded, each with the version it was saved as; nothing is pending.
      await expect(history.locator('li')).toHaveCount(1);
      await expect(history.locator('li')).toHaveAttribute('data-action', 'adopted');
      await expect(history.locator('li')).toContainText(versions[id]);
      await expect(decisions.locator('[data-state="pending"]')).toHaveCount(0);
      // The one the CAD holds is not adopted twice, and says so; the other one can be adopted
      // onto it, since the draft is a shape this record made.
      if (id === now) {
        await expect(decisions.locator('[data-reason="applied"]')).toBeVisible({
          timeout: 120_000,
        });
        await expect(decisions.locator('[data-reason]')).toHaveCount(1);
        await expect(button('採用…')).toBeDisabled();
      } else {
        await expect(button('採用…')).toBeEnabled({ timeout: 120_000 });
        await expect(decisions.locator('[data-reason]')).toHaveCount(0);
      }
    }
  };
  const step = async (name: 'Undo' | 'Redo') => {
    const control = page.getByRole('button', { name, exact: true });
    const narrow = !(await control.isVisible());
    if (narrow)
      await page.getByRole('button', { name: 'More artifact actions', exact: true }).click();
    await control.click();
    if (narrow) await page.keyboard.press('Escape');
    await cadReady(page);
  };

  await surface.getByRole('tab', { name: '設計履歴' }).click();
  const versions = {
    G1: await adoptAndSave('G1', [4, 3, 2], 2),
    G2: await adoptAndSave('G2', shapes.G1, 3),
  };
  expect(versions.G1).not.toBe(versions.G2);
  await holds('G2', versions);

  /** The picture of the generation the CAD holds now, not of the last one looked at. */
  const picture = async (now: Id, name: string) => {
    await pick(now);
    await expect(decisions).toHaveAttribute('data-applied', 'true');
    await decisions.scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath(`design-adoption-${name}-${shot}.png`) });
  };
  await toCad();
  const saved = (await cad()).versions;
  expect(saved).toHaveLength(3);
  expect(saved.slice(1)).toEqual([versions.G1, versions.G2]);
  /** Undo to A, Redo to B, in the CAD; the saved versions stay as they are at every step. */
  const round = async () => {
    await toCad();
    await step('Undo');
    expect(await cad()).toEqual({ dimensions: [...shapes.G1], versions: saved });
    await holds('G1', versions);
    await picture('G1', 'undo');
    // Looking at the history changed nothing in the CAD: still A, and the same saved versions.
    await toCad();
    expect(await cad()).toEqual({ dimensions: [...shapes.G1], versions: saved });
    await step('Redo');
    expect(await cad()).toEqual({ dimensions: [...shapes.G2], versions: saved });
    await holds('G2', versions);
    await picture('G2', 'redo');
  };
  await round();

  // The record: two adoptions, in order, each on the CAD version saved for it.
  type Kept = { designRecord: { versions: { content: DesignRecord }[] } };
  const kept = async () =>
    ((await nativeArtifact(page)) as unknown as Kept).designRecord.versions
      .at(-1)!
      .content.decisions.map((d) => [
        d.generationId,
        d.action,
        d.action === 'adopted' ? d.cadAfter.versionId : undefined,
      ]);
  const recorded = [
    ['G1', 'adopted', versions.G1],
    ['G2', 'adopted', versions.G2],
  ];
  expect(await kept()).toEqual(recorded);
  if (narrow) await fits();

  // After a reload: B in the CAD, both adoptions in the record.
  await page.reload();
  await expect(sides).toBeVisible({ timeout: 300_000 });
  await sides.getByRole('tab', { name: '設計' }).click();
  await surface.getByRole('tab', { name: '設計履歴' }).click();
  await holds('G2', versions);
  expect(await kept()).toEqual(recorded);
  if (narrow) await fits();
  await toCad();
  expect(await cad()).toEqual({ dimensions: [...shapes.G2], versions: saved });
  expect(errors).toEqual([]);
}
// Each screen size starts from its own new analysis and goes the whole way: nothing a wide screen
// did is left for the narrow one to find already done.
for (const shot of ['desktop', 'mobile'] as const)
  test(`adopt two solved generations one after the other and go between them by Undo and Redo (#346, ${shot})`, async ({
    page,
  }) => {
    test.skip(!process.env.FEM_MESHER_DIST, 'needs the mesher build');
    test.setTimeout(2_400_000);
    await adoptTwoGenerations(page, shot);
  });

// #344: the requirement of #302 as it was written. 500 N, 0.5 mm at most and a safety factor of 3
// at least are typed and confirmed on the screen; the rule proposer and the analysis' own solver
// go from the initial bracket (short) to one that passes, and then to a lighter one that still
// passes. The lightest passing generation is the one offered for adoption. Each screen size runs
// the whole of it from a new analysis.
async function lightenAtSafetyFactor3(page: Page, shot: 'desktop' | 'mobile') {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const { surface } = await bracketAnalysis(page);
  const narrow = shot === 'mobile';
  if (narrow) await page.setViewportSize({ width: 390, height: 844 });
  const { record: wanted } = bracketDesignFixture('safety3');
  await confirmBracketRequirement(surface, wanted);
  const requirement = surface.locator('.design-requirement');
  await expect(requirement.getByLabel('要求文')).toHaveValue(/500 N.*0\.5 mm以下.*安全率は3以上/);
  await expect(requirement.getByLabel('降伏安全率 以上')).toHaveValue('3');
  await expect(requirement.getByLabel('リブ厚 上限')).toHaveValue('4');

  await surface.getByRole('tab', { name: '設計実行' }).click();
  const run = surface.locator('.design-run');
  await run.getByLabel('提案器').selectOption({ label: '規則（AIを使わない）' });
  await run.getByRole('button', { name: '評価して提案を続ける' }).click();
  const stop = run.getByRole('status', { name: '停止の理由' });
  await expect(stop).toContainText('世代数の上限に達しました。', { timeout: 2_400_000 });
  const rows = run.getByRole('table', { name: '世代と評価' }).locator('tbody tr');
  await expect(rows).toHaveCount(8);
  // 世代, 寸法, 状態, 判定, 質量 (g), 最大変位 (mm), 降伏安全率, 出所.
  const table = await Promise.all(
    [0, 1, 2, 3, 4, 5, 6, 7].map((i) => rows.nth(i).locator('th, td').allInnerTexts()),
  );
  expect(table.map((row) => [row[0], row[2]!.split('\n')[0], row[3], row.at(-1)])).toEqual([
    ['G0', '評価済み', '未達', '初期案'],
    ['G1', '評価済み', '未達', '規則の提案'],
    ['G2', '評価済み', '適合', '規則の提案'],
    ['G3', '評価済み', '適合', '規則の提案'],
    ['G4', expect.stringContaining('保留'), '保留', '規則の提案'],
    ['G5', '評価済み', '未達', '規則の提案'],
    ['G6', expect.stringContaining('保留'), '保留', '規則の提案'],
    ['G7', '評価済み', '未達', '規則の提案'],
  ]);
  const factor = (i: number) => Number(table[i]![6]);
  const mass = (i: number) => Number(table[i]![4]);
  // Short of 3 twice, then over it, then lighter and still over it; never over 0.5 mm. The held
  // generations (G4, G6) are not steps without improvement (#345): the loop goes on from G3 by
  // shorter steps and, after two that could not be verified, by the rib alone (G7), until the
  // record has the 8 generations the requirement allows.
  expect(factor(0)).toBeLessThan(3);
  expect(factor(1)).toBeLessThan(3);
  expect(factor(2)).toBeGreaterThanOrEqual(3);
  expect(factor(3)).toBeGreaterThanOrEqual(3);
  expect(mass(3)).toBeLessThan(mass(2) * 0.95);
  expect(table[4]![6]).toBe('—');
  expect(factor(5)).toBeLessThan(3);
  expect(table[6]![6]).toBe('—');
  // G7 measures 2.996: short of 3 by the record's own number, shown as 3.00 at two decimals.
  expect(factor(7)).toBeLessThanOrEqual(3);
  expect(table[7]![1]).toBe('6.897 / 3.475 / 2.725');
  for (const i of [0, 1, 2, 3, 5, 7]) expect(Number(table[i]![5])).toBeLessThan(0.5);
  await page.screenshot({
    path: test.info().outputPath(`safety-factor-3-run-${shot}.png`),
    fullPage: true,
  });

  // The saved record: real solves on two mesh levels, the requirement of #302 and the stop.
  type Kept = { designRecord: { versions: { content: DesignRecord }[] } };
  const record = ((await nativeArtifact(page)) as unknown as Kept).designRecord.versions.at(
    -1,
  )!.content;
  expect(record.requirement.loadCase.loads[0]!.forceN).toEqual([500, 0, 0]);
  expect(record.requirement.constraints.map((c) => [c.metric, c.bound, c.value])).toEqual([
    ['max-displacement', 'max', 0.5],
    ['yield-safety-factor', 'min', 3],
  ]);
  expect(record.stop).toMatchObject({ reason: 'generation-limit' });
  const last = (i: number) => record.generations[i]!.evaluations.at(-1)!;
  expect(
    record.generations.map((_, i) => [last(i).status, last(i).verdict, last(i).provenance]),
  ).toEqual([
    ['evaluated', 'fail', 'solved'],
    ['evaluated', 'fail', 'solved'],
    ['evaluated', 'pass', 'solved'],
    ['evaluated', 'pass', 'solved'],
    ['held', 'hold', 'solved'],
    ['evaluated', 'fail', 'solved'],
    ['held', 'hold', 'solved'],
    ['evaluated', 'fail', 'solved'],
  ]);
  for (const i of [2, 3]) expect(last(i).run?.status).toBe('verified');
  expect(last(7).measures['yield-safety-factor'].value!).toBeLessThan(3);

  // The history offers the lighter passing generation for adoption, and not the held one.
  await surface.getByRole('tab', { name: '設計履歴' }).click();
  const view = surface.getByRole('region', { name: '世代の比較' });
  const decisions = view.getByRole('region', { name: 'この世代の操作' });
  const adopt = decisions.getByRole('button', { name: '採用…', exact: true });
  await view.getByLabel('比較先の世代').selectOption('G3');
  await view.getByLabel('比較元の世代').selectOption('G2');
  await expect(decisions).toHaveAttribute('data-generation', 'G3');
  await expect(adopt).toBeEnabled({ timeout: 120_000 });
  await decisions.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath(`safety-factor-3-history-${shot}.png`) });
  await view.getByLabel('枝').selectOption('G4');
  await view.getByLabel('比較先の世代').selectOption('G4');
  await expect(decisions).toHaveAttribute('data-generation', 'G4');
  await expect(adopt).toBeDisabled();
  if (narrow)
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    ).toBe(true);
  expect(errors).toEqual([]);
}
for (const shot of ['desktop', 'mobile'] as const)
  test(`reach a safety factor of 3 and then a lighter bracket that still passes (#344, ${shot})`, async ({
    page,
  }) => {
    test.skip(!process.env.FEM_MESHER_DIST, 'needs the mesher build');
    test.setTimeout(2_400_000);
    await lightenAtSafetyFactor3(page, shot);
  });

// #345: the design loop of the bracket with the Host's AI service, from the requirement text to
// the stop, at a safety factor of 3. The live run calls the model the Host is set to and is run
// by hand only (it is billed); it writes what the service answered, and the generations those
// answers led to, as a recording. The replay gives the same answers back at the network, calls
// no model, and must reach the same generations on the real solver.
const designAiRecordingPath = 'tests/e2e/fixtures/design-ai-bracket-safety3.json';
type DesignAiRecording = {
  name: string;
  /** The service that answered when this was recorded. */
  provider: string;
  model: string;
  at: string;
  extract: unknown[];
  propose: unknown[];
  /** What the answers led to: [id, origin, values, status, verdict] of each generation. */
  generations: [string, string, number[], string, string | null][];
  stop: string;
};
async function designLoopWithAi(
  page: Page,
  shot: 'desktop' | 'mobile',
  recording?: DesignAiRecording,
) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const heard: Pick<DesignAiRecording, 'extract' | 'propose'> = { extract: [], propose: [] };
  type Asked = { task: 'extract' | 'propose'; input: { proposalsMade?: number } };
  if (recording) {
    const service = { kind: 'recorded', provider: 'recorded', model: recording.name };
    await page.route('**/__design-ai/status', (route) =>
      route.fulfill({ json: { available: true, ...service } }),
    );
    await page.route('**/__design-ai/complete', (route) => {
      const { task, input } = route.request().postDataJSON() as Asked;
      // A proposal is replayed by the number of proposals made before it; a reading in order.
      const at = task === 'propose' ? (input.proposalsMade ?? 0) : heard.extract.length;
      if (task === 'extract') heard.extract.push(recording.extract[at]);
      return route.fulfill({ json: { ...service, output: recording[task][at] ?? null } });
    });
  } else
    page.on('response', (response) => {
      if (!response.url().endsWith('/__design-ai/complete')) return;
      const { task, input } = response.request().postDataJSON() as Asked;
      void response
        .json()
        .then((answer: { output?: unknown }) => {
          if (task === 'propose') heard.propose[input.proposalsMade ?? 0] = answer.output ?? null;
          else heard.extract.push(answer.output ?? null);
        })
        .catch(() => {});
    });

  const { surface } = await bracketAnalysis(page);
  const narrow = shot === 'mobile';
  if (narrow) await page.setViewportSize({ width: 390, height: 844 });
  const status = (await page.evaluate(() =>
    fetch('/__design-ai/status').then((r) => r.json()),
  )) as { available: boolean; kind?: string; provider?: string; model?: string };
  // The live run is a model's: a Host that replays, or has no service, is not what is checked.
  expect(status).toMatchObject({ available: true, kind: recording ? 'recorded' : 'ai' });
  const label = recording
    ? `記録の再生（AI を呼ばない。${recording.name}）`
    : `AI（${status.model}）`;
  const proposer = recording
    ? `recorded:${recording.name}`
    : `ai:${status.provider}/${status.model}`;
  const source = recording ? '記録の再生' : 'AI の提案';

  // The requirement of #302 is read from its text by the service; the ranges are given by hand.
  const { record: wanted } = bracketDesignFixture('safety3');
  await confirmBracketRequirement(surface, wanted, undefined, label);
  await expect(surface.locator('.design-requirement').getByLabel('降伏安全率 以上')).toHaveValue(
    '3',
  );
  await surface.getByRole('tab', { name: '設計実行' }).click();
  const run = surface.locator('.design-run');
  await run.getByLabel('提案器').selectOption({ label });
  await run.getByRole('button', { name: '評価して提案を続ける' }).click();
  const stop = run.getByRole('status', { name: '停止の理由' });
  await expect(stop).toBeVisible({ timeout: 3_000_000 });

  type Kept = { designRecord: { versions: { content: DesignRecord }[] } };
  const record = ((await nativeArtifact(page)) as unknown as Kept).designRecord.versions.at(
    -1,
  )!.content;
  const last = (i: number) => record.generations[i]!.evaluations.at(-1);
  const generations = record.generations.map(
    (g, i) =>
      [g.id, g.origin, g.values, last(i)?.status ?? 'none', last(i)?.verdict ?? null] as [
        string,
        string,
        number[],
        string,
        string | null,
      ],
  );
  if (!recording) {
    const { mkdir, writeFile } = await import('node:fs/promises');
    const out = process.env.DESIGN_AI_LIVE_OUT ?? test.info().outputPath('design-ai-live.json');
    await mkdir(test.info().outputPath(), { recursive: true });
    const made: DesignAiRecording = {
      name: 'bracket-safety3',
      provider: status.provider!,
      model: status.model!,
      at: new Date().toISOString(),
      ...heard,
      generations,
      stop: record.stop?.reason ?? 'none',
    };
    // Written before anything is judged: a run that falls short is still a record of the model.
    await writeFile(out, `${JSON.stringify(made, null, 2)}\n`);
    await writeFile(
      test.info().outputPath('design-record-live.json'),
      JSON.stringify(record, null, 2),
    );
  }
  await page.screenshot({
    path: test.info().outputPath(`design-ai-${recording ? 'replay' : 'live'}-${shot}.png`),
    fullPage: true,
  });

  // Every generation after the first is the service's proposal, solved on two mesh levels, and
  // is shown as what it is: a model's proposal, or the replay of one.
  expect(generations.length).toBeGreaterThan(1);
  expect(generations[0]!.slice(0, 2)).toEqual(['G0', 'initial']);
  const rows = run.getByRole('table', { name: '世代と評価' }).locator('tbody tr');
  await expect(rows).toHaveCount(generations.length);
  for (const [i, g] of record.generations.entries()) {
    if (i === 0) continue;
    expect([g.origin, g.proposal?.proposer]).toEqual(['ai-proposal', proposer]);
    expect((await rows.nth(i).locator('th, td').allInnerTexts()).at(-1)).toBe(source);
  }
  // At least one proposal is solved to a pass: over 3 on a verified run, within 0.5 mm.
  const passed = record.generations.filter((g, i) => i > 0 && last(i)?.verdict === 'pass');
  expect(passed.length).toBeGreaterThan(0);
  for (const g of passed) {
    const e = g.evaluations.at(-1)!;
    expect([e.status, e.provenance, e.run?.status]).toEqual(['evaluated', 'solved', 'verified']);
  }
  expect(record.requirement.constraints.map((c) => [c.metric, c.bound, c.value])).toEqual([
    ['max-displacement', 'max', 0.5],
    ['yield-safety-factor', 'min', 3],
  ]);
  expect(record.stop).toBeDefined();
  if (recording) {
    // The same answers lead to the same generations and the same stop.
    expect(generations).toEqual(recording.generations);
    expect(record.stop!.reason).toBe(recording.stop);
    expect(heard.extract).toHaveLength(1);
  }
  if (narrow)
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    ).toBe(true);
  expect(errors).toEqual([]);
}
// Billed by the provider: run by hand on a Host whose dev server has DESIGN_AI_PROVIDER and its
// key (docs/verification/autonomous-design/README.md, #345).
test('run the design loop of the bracket on the AI the Host is set to (#345, live)', async ({
  page,
}) => {
  test.skip(!process.env.DESIGN_AI_LIVE, 'calls a billed model: run by hand with DESIGN_AI_LIVE=1');
  test.skip(!process.env.FEM_MESHER_DIST, 'needs the mesher build');
  test.setTimeout(3_600_000);
  await designLoopWithAi(page, 'desktop');
});
for (const shot of ['desktop', 'mobile'] as const)
  test(`replay the recorded AI design loop of the bracket to the same generations (#345, ${shot})`, async ({
    page,
  }) => {
    test.skip(!process.env.FEM_MESHER_DIST, 'needs the mesher build');
    const file = process.env.DESIGN_AI_RECORDING ?? designAiRecordingPath;
    // The recording is kept from a live run that reached a pass; until one has, there is none.
    test.skip(!existsSync(file), 'no recording of a live run yet (#345)');
    test.setTimeout(3_600_000);
    const recording = JSON.parse(await readFile(file, 'utf8')) as DesignAiRecording;
    await designLoopWithAi(page, shot, recording);
  });

// #376 (#302・#309): candidates that fall short, pass, are held for convergence and cannot be
// evaluated at all are solved here, and the held one is rejected. Every one of them stays in the
// history with its state and reason: in the list of all generations, on its own branch, in the
// replay and in 3D. Nothing is lost by a reload, in the record file, or on a narrow screen.
test('keep unmet, held, failed and rejected candidates in the history (#376)', async ({ page }) => {
  test.skip(!process.env.FEM_MESHER_DIST, 'needs the mesher build');
  test.setTimeout(2_400_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const { surface, sides, record } = await bracketAnalysis(page);
  await confirmBracketRequirement(surface, record, '2');
  await surface.getByRole('tab', { name: '設計実行' }).click();
  const run = surface.locator('.design-run');
  await run.getByRole('button', { name: '初期案を作って評価' }).click();
  await expect(run.getByRole('status', { name: '設計実行の結果' })).toHaveText(
    '実行が終わりました。',
    { timeout: 600_000 },
  );
  const rows = run.getByRole('table', { name: '世代と評価' }).locator('tbody tr');
  // By hand, each from the initial design: one that passes, one whose two meshes do not agree,
  // one whose mesh does not pass the quality limits.
  const candidates = [
    { id: 'G1', values: [6, 4, 2], shown: '適合' },
    { id: 'G2', values: [4, 3, 3], shown: '保留' },
    { id: 'G3', values: [4, 4, 2], shown: '解析失敗' },
  ] as const;
  for (const [n, c] of candidates.entries()) {
    await run.getByLabel('板厚 の寸法').fill(String(c.values[0]));
    await run.getByLabel('リブ厚 の寸法').fill(String(c.values[1]));
    await run.getByLabel('隅R の寸法').fill(String(c.values[2]));
    await run.getByRole('button', { name: '世代を足す' }).click();
    await expect(rows).toHaveCount(n + 2, { timeout: 120_000 });
    await run.getByRole('button', { name: '実行・再開' }).click();
    await expect(rows.nth(n + 1)).toContainText(c.shown, { timeout: 600_000 });
    await expect(run.getByRole('button', { name: '実行・再開' })).toBeEnabled({ timeout: 60_000 });
  }

  await surface.getByRole('tab', { name: '設計履歴' }).click();
  const view = surface.getByRole('region', { name: '世代の比較' });
  const all = view.getByRole('table', { name: 'すべての世代' });
  const entry = (id: string) => all.locator(`tr[data-generation="${id}"]`);
  const decisions = view.getByRole('region', { name: 'この世代の操作' });
  const step = view.locator('.design-replay-step');
  const pane = view
    .getByRole('region', { name: '2世代の3D比較' })
    .locator('.design-compare-pane[data-side="b"]');
  await expect(all.locator('tbody tr')).toHaveCount(4);
  // What the record says of each, read from the list of all generations.
  const expected = {
    G0: { verdict: 'fail', state: 'evaluated', reason: undefined },
    G1: { verdict: 'pass', state: 'evaluated', reason: undefined },
    G2: { verdict: 'hold', state: 'evaluated', reason: '収束していません（convergence: ' },
    G3: { verdict: 'error', state: 'evaluated', reason: '検査を通りません（mesh-quality' },
  } as const;
  type Id = keyof typeof expected;
  const ids = Object.keys(expected) as Id[];

  // The held candidate is rejected: a decision of the record, on the evaluation it has.
  await entry('G2').getByRole('button', { name: 'G2 を表示' }).click();
  await expect(decisions).toHaveAttribute('data-generation', 'G2');
  await decisions.getByRole('button', { name: '却下', exact: true }).click();
  await expect(decisions.locator('[data-result="true"]')).toContainText('CADは変えていません');

  /** Every candidate is listed, and each can be looked at on its own branch. */
  const kept = async () => {
    await expect(all.locator('tbody tr')).toHaveCount(4);
    for (const id of ids) {
      const want = expected[id];
      const row = entry(id);
      await expect(row.locator('[data-verdict]')).toHaveAttribute('data-verdict', want.verdict);
      await expect(row.locator('[data-state]')).toHaveAttribute('data-state', want.state);
      await expect(row.locator('[data-decisions]')).toHaveAttribute(
        'data-decisions',
        id === 'G2' ? 'rejected' : '',
      );
      if (want.reason) await expect(row).toContainText(want.reason);
      if (id === 'G0') continue;
      // On its branch: the replay names its state and reason, the 3D shows the shape that was
      // made, and the operations are those of this generation.
      await row.getByRole('button', { name: `${id} を表示` }).click();
      await expect(view.getByLabel('比較先の世代')).toHaveValue(id);
      await expect(decisions).toHaveAttribute('data-generation', id);
      await expect(step).toHaveAttribute('data-generation', id);
      await expect(step.locator('[data-verdict]')).toHaveAttribute('data-verdict', want.verdict);
      if (want.reason) await expect(step).toContainText(want.reason);
      await expect(pane).toHaveAttribute('data-generation', id);
      await expect(pane).not.toHaveAttribute('data-shown', 'none', { timeout: 120_000 });
      // Only the one that passes can be adopted; the rejected one cannot be rejected twice.
      const adopt = decisions.getByRole('button', { name: '採用…', exact: true });
      if (id !== 'G1') await expect(adopt).toBeDisabled();
      if (id === 'G2') await expect(decisions.locator('[data-reason="rejected"]')).toBeVisible();
    }
    // The charts leave a gap where there is no value, and never draw another generation's.
    await entry('G3').getByRole('button', { name: 'G3 を表示' }).click();
    const gap = view.locator(
      'figure[data-metric="yield-safety-factor"] .design-chart-gap[data-generation="G3"]',
    );
    await expect(gap).toHaveAttribute('data-missing', /.+/);
  };
  const told = async () =>
    Promise.all(ids.map(async (id) => (await entry(id).innerText()).replace(/\s+/g, ' ')));
  await kept();
  const before = await told();
  await all.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('design-history-kept.png') });

  // The record itself: four generations, each with its evaluation, and the rejection.
  type Kept = { designRecord: { versions: { content: DesignRecord }[] } };
  const stored = async () =>
    ((await nativeArtifact(page)) as unknown as Kept).designRecord.versions.at(-1)!.content;
  const facts = (r: DesignRecord) => ({
    generations: r.generations.map((g) => [
      g.id,
      g.parent,
      g.values,
      g.evaluations.map((e) => [e.status, e.verdict, e.reasons]),
    ]),
    decisions: r.decisions.map((d) => [d.generationId, d.action, d.evaluationId]),
  });
  const first = facts(await stored());
  expect(first.generations.map((g) => g[0])).toEqual(ids);
  expect(first.decisions.map((d) => d.slice(0, 2))).toEqual([['G2', 'rejected']]);

  // Written to a file and read back: the same generations, evaluations and decision.
  const file = surface.getByRole('region', { name: '設計記録のファイル' });
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    file.getByRole('button', { name: '記録を書き出す（JSON）' }).click(),
  ]);
  const text = await readFile((await download.path())!, 'utf8');
  const read = readDesignRecordFile(text);
  if (!read.ok) throw new Error(`the written file does not read back: ${read.reason}`);
  expect(facts(read.record)).toEqual(first);
  await file.locator('input[type="file"]').setInputFiles({
    name: 'same.json',
    mimeType: 'application/json',
    buffer: Buffer.from(text),
  });
  await expect(file.locator('[data-record-file]')).toHaveText(
    '読み込めませんでした。保存してある設計記録と同じ内容です。書き込みはしていません。',
    { useInnerText: true },
  );

  // After a reload, and on a narrow screen: all of it is still there, told the same way.
  await page.reload();
  await expect(sides).toBeVisible({ timeout: 300_000 });
  await sides.getByRole('tab', { name: '設計' }).click();
  await surface.getByRole('tab', { name: '設計履歴' }).click();
  await kept();
  expect(await told()).toEqual(before);
  expect(facts(await stored())).toEqual(first);
  await page.setViewportSize({ width: 390, height: 844 });
  await kept();
  expect(await told()).toEqual(before);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
  ).toBe(true);
  await all.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('design-history-kept-mobile.png') });
  expect(errors).toEqual([]);
});

// #377 (comparison-history-guide.md, 記録の整合性): the saved record is read against the analysis,
// the saved CAD versions and the CAD draft each time it is shown. Solved here: the initial design
// and one that passes. It holds as made, after an adoption is saved, after a reload and at
// 390 px; a hand edit of the CAD and a read-in record whose added generation whose shape hash is wrong are each
// named by their own item, and the other items stay as they were.
test('say whether the saved design record fits the analysis and the CAD (#377)', async ({
  page,
}) => {
  test.skip(!process.env.FEM_MESHER_DIST, 'needs the mesher build');
  test.setTimeout(1_800_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const { surface, sides, record } = await bracketAnalysis(page);
  await confirmBracketRequirement(surface, record, '2');
  await surface.getByRole('tab', { name: '設計実行' }).click();
  const run = surface.locator('.design-run');
  await run.getByRole('button', { name: '初期案を作って評価' }).click();
  await expect(run.getByRole('status', { name: '設計実行の結果' })).toHaveText(
    '実行が終わりました。',
    { timeout: 600_000 },
  );
  const rows = run.getByRole('table', { name: '世代と評価' }).locator('tbody tr');
  await run.getByLabel('板厚 の寸法').fill('6');
  await run.getByLabel('リブ厚 の寸法').fill('4');
  await run.getByLabel('隅R の寸法').fill('2');
  await run.getByRole('button', { name: '世代を足す' }).click();
  await expect(rows).toHaveCount(2, { timeout: 120_000 });
  await run.getByRole('button', { name: '実行・再開' }).click();
  await expect(rows.nth(1)).toContainText('適合', { timeout: 600_000 });
  await expect(run.getByRole('button', { name: '実行・再開' })).toBeEnabled({ timeout: 60_000 });

  const nav = page.getByRole('navigation', { name: 'Artifacts', exact: true });
  const open = async (name: RegExp) => {
    if (!(await nav.isVisible()))
      await page.getByRole('button', { name: 'Toggle library', exact: true }).click();
    await nav.getByRole('button', { name }).click();
  };
  const toHistory = async () => {
    await open(/Bracket analysis/);
    await expect(sides).toBeVisible({ timeout: 300_000 });
    await sides.getByRole('tab', { name: '設計' }).click();
    await surface.getByRole('tab', { name: '設計実行' }).click();
    await expect(rows).toHaveCount(2);
    await surface.getByRole('tab', { name: '設計履歴' }).click();
  };
  const toCad = async () => {
    await open(/Plate/);
    await cadReady(page);
  };
  const reading = surface.getByRole('region', { name: '設計記録の整合性' });
  const item = (id: string) => reading.locator(`li[data-check="${id}"]`);
  const all = ['base', 'conditions', 'shapes', 'evaluations', 'adoptions', 'draft'];
  /** The items that do not hold are exactly these, each with exactly these issues. */
  const reads = async (failing: Record<string, string[]>, applied?: string) => {
    for (const id of all) {
      const issues = failing[id];
      await expect(item(id)).toHaveAttribute('data-ok', String(!issues), { timeout: 120_000 });
      expect(
        await item(id)
          .locator('li[data-issue]')
          .evaluateAll((list) =>
            list.map((li) =>
              [li.getAttribute('data-subject'), li.getAttribute('data-issue')]
                .filter(Boolean)
                .join(' '),
            ),
          ),
      ).toEqual(issues ?? []);
    }
    const failed = Object.keys(failing).length;
    await expect(reading).toHaveAttribute('data-consistent', String(!failed));
    await expect(reading.locator('[data-consistency-summary]')).toContainText(
      failed ? `${failed}項目がいまの解析や CAD と合っていません` : '合っています（6項目）',
    );
    if (applied) await expect(item('draft')).toHaveAttribute('data-applied', applied);
  };
  const details = async () => {
    if (!(await item('base').isVisible())) await reading.locator('summary').click();
    await expect(item('base')).toBeVisible();
  };

  // As made: every item holds. Both shapes are made again to their hashes; the CAD is the base.
  await surface.getByRole('tab', { name: '設計履歴' }).click();
  await reads({}, 'G0');
  await details();
  await expect(item('shapes')).toContainText('2世代の形状を作り直し');
  await expect(item('evaluations')).toContainText('いまの条件で有効な評価は2件です。');
  await expect(item('adoptions')).toContainText('採用の記録はありません');

  // G1 is adopted and the CAD saved as its second version: the adoption names a saved version,
  // and the CAD holds G1's shape.
  const view = surface.getByRole('region', { name: '世代の比較' });
  const decisions = view.getByRole('region', { name: 'この世代の操作' });
  await expect(decisions).toHaveAttribute('data-generation', 'G1');
  const adopt = decisions.getByRole('button', { name: '採用…', exact: true });
  await expect(adopt).toBeEnabled({ timeout: 120_000 });
  await adopt.click();
  await decisions
    .getByRole('group', { name: '採用の確認' })
    .getByRole('button', { name: 'CADで確認して採用' })
    .click();
  await cadReady(page);
  const proposal = page.getByLabel('最適化候補', { exact: true });
  await proposal.getByRole('button', { name: 'CADに採用' }).click();
  await expect(proposal).toHaveCount(0, { timeout: 120_000 });
  await cadReady(page);
  await save(page, 2);
  await toHistory();
  await expect(decisions.locator('[data-notice="true"]')).toContainText('採用を記録しました');
  await reads({}, 'G1');
  await details();
  await expect(item('adoptions')).toContainText('採用1件');

  // A hand edit of the CAD that no generation made: the draft item alone says so. Undo in the
  // CAD takes it back.
  await toCad();
  const parameters = page.getByRole('list', { name: 'Parameters' });
  const elements = page.getByRole('button', { name: 'Toggle Elements', exact: true });
  if (!(await parameters.isVisible()) && (await elements.isVisible())) await elements.click();
  await parameters.getByRole('button', { name: /^隅R/ }).click();
  const value = page.locator('.cad-inspector').getByLabel(/^Value/);
  const inspector = page.getByRole('button', { name: 'Toggle Inspector', exact: true });
  if (!(await value.isVisible()) && (await inspector.isVisible())) await inspector.click();
  await value.fill('2.5');
  await value.press('Enter');
  await cadReady(page);
  await toHistory();
  await reads({ draft: ['unrelated-edit'] });
  await expect(item('draft')).toContainText('手で編集されています');
  await reading.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('design-consistency-edited.png') });
  await toCad();
  await undoStudyAdoption(page);
  await toHistory();
  await reads({}, 'G1');

  // A record read from a file that holds one more generation, never evaluated, whose shape hash
  // is not the hash of the shape its dimensions make (the file itself whole, its own hash right):
  // it is saved as read, and the shapes item names that generation. Reading the record written
  // before puts it right.
  const file = surface.getByRole('region', { name: '設計記録のファイル' });
  const message = file.locator('[data-record-file]');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    file.getByRole('button', { name: '記録を書き出す（JSON）' }).click(),
  ]);
  const text = await readFile((await download.path())!, 'utf8');
  const read = readDesignRecordFile(text);
  if (!read.ok) throw new Error(`the written file does not read back: ${read.reason}`);
  const give = (name: string, content: string) =>
    file.locator('input[type="file"]').setInputFiles({
      name,
      mimeType: 'application/json',
      buffer: Buffer.from(content),
    });
  const changed = structuredClone(read.record);
  const g1 = changed.generations.find((g) => g.id === 'G1')!;
  const digit = g1.cadContentHash.search(/[0-9a-f]/);
  changed.generations.push({
    ...structuredClone(g1),
    id: 'X1',
    parent: 'G1',
    origin: 'manual',
    evaluations: [],
    changes: [],
    cadContentHash:
      g1.cadContentHash.slice(0, digit) +
      (g1.cadContentHash[digit] === '0' ? '1' : '0') +
      g1.cadContentHash.slice(digit + 1),
  });
  await give('changed.json', writeDesignRecordFile(changed));
  await expect(message).toContainText('読み込んで、新しい版として保存しました');
  await reads({ shapes: ['X1 not-reproduced'] });
  await expect(item('shapes')).toContainText(
    'X1: 作り直した形状が、記録のハッシュと一致しません。',
  );
  await reading.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('design-consistency-shape.png') });
  await give('before.json', text);
  await expect(message).toContainText('読み込んで、新しい版として保存しました');
  await reads({}, 'G1');

  // After a reload, and on a narrow screen.
  await page.reload();
  await expect(sides).toBeVisible({ timeout: 300_000 });
  await sides.getByRole('tab', { name: '設計' }).click();
  await surface.getByRole('tab', { name: '設計履歴' }).click();
  await reads({}, 'G1');
  await details();
  await expect(item('adoptions')).toContainText('採用1件');
  await reading.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('design-consistency.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await reads({}, 'G1');
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
  ).toBe(true);
  await reading.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('design-consistency-mobile.png') });
  expect(errors).toEqual([]);
});

// #375 (comparison-history-guide.md, 1つの3Dで再生): the branch solved here is replayed in one 3D
// view: the initial design (unmet), the improved one (passes) and one that cannot be evaluated
// (mesh quality). Each frame is a recorded generation with its own shape, field, values, verdict
// and reasons; the camera and the colour range are the same in every frame, also after the user
// turned the view. Replay writes nothing. The same at 390 px.
test('replay the solved branch in one 3D view, a frame per generation (#375)', async ({ page }) => {
  test.skip(!process.env.FEM_MESHER_DIST, 'needs the mesher build');
  test.setTimeout(1_800_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const { surface, record } = await bracketAnalysis(page);
  await confirmBracketRequirement(surface, record, '2');
  await surface.getByRole('tab', { name: '設計実行' }).click();
  const run = surface.locator('.design-run');
  await run.getByRole('button', { name: '初期案を作って評価' }).click();
  await expect(run.getByRole('status', { name: '設計実行の結果' })).toHaveText(
    '実行が終わりました。',
    { timeout: 600_000 },
  );
  const rows = run.getByRole('table', { name: '世代と評価' }).locator('tbody tr');
  // G1 passes; G2 stops at the mesh-quality check and has no values.
  const added = [
    { id: 'G1', shape: [6, 4, 2], verdict: '適合' },
    { id: 'G2', shape: [4, 4, 2], verdict: '解析失敗' },
  ];
  for (const [n, g] of added.entries()) {
    await run.getByLabel('板厚 の寸法').fill(String(g.shape[0]));
    await run.getByLabel('リブ厚 の寸法').fill(String(g.shape[1]));
    await run.getByLabel('隅R の寸法').fill(String(g.shape[2]));
    await run.getByRole('button', { name: '世代を足す' }).click();
    await expect(rows).toHaveCount(n + 2, { timeout: 120_000 });
    await run.getByRole('button', { name: '実行・再開' }).click();
    await expect(rows.nth(n + 1)).toContainText(g.verdict, { timeout: 600_000 });
    await expect(run.getByRole('button', { name: '実行・再開' })).toBeEnabled({ timeout: 60_000 });
  }
  type Kept = { designRecord: { versions: { content: DesignRecord }[] } };
  const stored = async () => {
    const held = (await nativeArtifact(page)) as unknown as Kept;
    return {
      versions: held.designRecord.versions.length,
      record: held.designRecord.versions.at(-1)!.content,
    };
  };
  const before = await stored();
  const measured = (id: string, metric: 'mass' | 'max-displacement' | 'yield-safety-factor') =>
    before.record.generations.find((g) => g.id === id)!.evaluations.at(-1)!.measures[metric].value;

  await surface.getByRole('tab', { name: '設計履歴' }).click();
  const view = surface.getByRole('region', { name: '世代の比較' });
  await view.getByRole('radio', { name: '1つの3Dで再生' }).check();
  const replay3d = view.getByRole('region', { name: '1つの3Dでの再生' });
  const frame = replay3d.locator('.design-replay-frame');
  const viewport = frame.locator('.simulation-viewport');
  const controls = view.getByRole('region', { name: '履歴の再生' });
  const step = controls.locator('.design-replay-step');
  const legend = replay3d.locator('.design-compare-legend');
  // The two panes are gone: one view holds the branch.
  await expect(view.getByRole('region', { name: '2世代の3D比較' })).toHaveCount(0);
  await expect(replay3d).toHaveAttribute('data-frames', '3');
  await expect(replay3d).toHaveAttribute('data-ready', 'true', { timeout: 300_000 });

  const camera = async () => ({
    position: await viewport.getAttribute('data-view-position'),
    target: await viewport.getAttribute('data-view-target'),
    scale: Number(await viewport.getAttribute('data-px-per-mm')),
  });
  const range = async () => [
    await legend.locator('[data-range-lo]').getAttribute('data-range-lo'),
    await legend.locator('[data-range-hi]').getAttribute('data-range-hi'),
  ];
  /** One frame: the generation, what is drawn, its values as recorded, its reasons beside it. */
  const shows = async (index: number, id: string, verdict: string, shown: 'fields' | 'shape') => {
    await expect(replay3d).toHaveAttribute('data-index', String(index));
    await expect(frame).toHaveAttribute('data-generation', id);
    await expect(frame.locator('[data-frame]')).toHaveText(`コマ ${index + 1}/3`);
    await expect(frame.locator('[data-verdict]')).toHaveAttribute('data-verdict', verdict);
    await expect(frame).toHaveAttribute('data-shown', shown, { timeout: 120_000 });
    for (const metric of ['mass', 'max-displacement', 'yield-safety-factor'] as const) {
      const value = measured(id, metric);
      const cell = frame.locator(`[data-measure="${metric}"]`);
      if (value === null) {
        await expect(cell).not.toHaveAttribute('data-value');
        await expect(cell.locator('dd')).toHaveText('—');
      } else await expect(cell).toHaveAttribute('data-value', String(value));
    }
    // The replay's own step, the selectors and the 3D are on the same generation.
    await expect(step).toHaveAttribute('data-generation', id);
    await expect(view.getByLabel('比較先の世代')).toHaveValue(id);
  };
  const picture = async () =>
    (await viewport.locator('canvas').first().screenshot()).toString('base64');

  // From the first frame, by hand.
  await controls.getByLabel('再生する世代').selectOption('G0');
  await shows(0, 'G0', 'fail', 'fields');
  await expect(legend).toHaveAttribute('data-scalar', /.+/);
  await expect.poll(async () => (await camera()).scale).toBeGreaterThan(0);
  const fitted = await camera();
  const colours = await range();
  const first = await picture();
  await controls.getByRole('button', { name: '次のコマ' }).click();
  await shows(1, 'G1', 'pass', 'fields');
  // The improved design: its changed dimensions and their reasons, beside its shape.
  const changes = step.getByRole('table', { name: '変更した寸法' });
  await expect(changes.locator('tr', { hasText: '板厚' })).toContainText('6');
  await expect(changes.locator('tr', { hasText: 'リブ厚' })).toContainText('4');
  // Another shape under the same camera and the same colours.
  expect(await camera()).toEqual(fitted);
  expect(await range()).toEqual(colours);
  await expect.poll(picture).not.toBe(first);
  await controls.getByRole('button', { name: '次のコマ' }).click();
  // The one that could not be evaluated is a frame too: its shape, and why there is no result.
  await shows(2, 'G2', 'error', 'shape');
  await expect(step.locator('[data-field="reasons"]')).toContainText('メッシュ');
  expect(await camera()).toEqual(fitted);
  expect(await range()).toEqual(colours);

  // The user's own view is kept through steps and play.
  await viewport.scrollIntoViewIfNeeded();
  const box = (await viewport.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2 + 25, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await camera()).position).not.toBe(fitted.position);
  const turned = await camera();
  await controls.getByRole('button', { name: '前のコマ' }).click();
  await shows(1, 'G1', 'pass', 'fields');
  expect(await camera()).toEqual(turned);

  // Played from the root at four times the speed: every generation is passed in order, and it
  // stops on the last one. The frames are kept as pictures (for the PR, not for Git).
  await controls.getByLabel('再生する世代').selectOption('G0');
  await shows(0, 'G0', 'fail', 'fields');
  // The transport is the shared result timeline's: its slider moves the same frame.
  await expect(controls.locator('.result-transport')).toHaveCount(1);
  await controls.getByLabel('世代の位置').fill('1');
  await expect(frame).toHaveAttribute('data-generation', 'G1');
  await controls.getByLabel('再生する世代').selectOption('G0');
  await controls.getByLabel('再生速度').selectOption('4');
  await replay3d.scrollIntoViewIfNeeded();
  const seen: string[] = [];
  const shot = async (name: string) => {
    seen.push((await frame.getAttribute('data-generation'))!);
    await replay3d.screenshot({ path: test.info().outputPath(`replay-${name}.png`) });
  };
  await shot('0');
  await controls.getByRole('button', { name: '再生', exact: true }).click();
  await expect(controls).toHaveAttribute('data-playing', 'true');
  await expect(frame).toHaveAttribute('data-generation', 'G1', { timeout: 10_000 });
  await shot('1');
  await expect(frame).toHaveAttribute('data-generation', 'G2', { timeout: 10_000 });
  await shot('2');
  await expect(controls).toHaveAttribute('data-playing', 'false');
  expect(seen).toEqual(['G0', 'G1', 'G2']);
  await shows(2, 'G2', 'error', 'shape');
  expect(await camera()).toEqual(turned);
  expect(await range()).toEqual(colours);

  // Replay wrote nothing: the record is the version it was, with the same content.
  expect(await stored()).toEqual(before);

  // Shown large, and on a narrow screen.
  await controls.getByLabel('再生する世代').selectOption('G1');
  await view.getByRole('button', { name: '大きく表示' }).click();
  await expect(view).toHaveAttribute('data-wide', 'true');
  await shows(1, 'G1', 'pass', 'fields');
  await page.screenshot({ path: test.info().outputPath('design-replay-3d-wide.png') });
  await page.setViewportSize({ width: 390, height: 844 });
  await shows(1, 'G1', 'pass', 'fields');
  await controls.getByRole('button', { name: '前のコマ' }).click();
  await shows(0, 'G0', 'fail', 'fields');
  await controls.getByRole('button', { name: '次のコマ' }).click();
  await shows(1, 'G1', 'pass', 'fields');
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
  ).toBe(true);
  await view.evaluate((el) => el.scrollTo(0, 0));
  await page.screenshot({ path: test.info().outputPath('design-replay-3d-wide-mobile.png') });
  await view.getByRole('button', { name: '元の大きさに戻す' }).click();
  await replay3d.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('design-replay-3d-mobile.png') });
  expect(await stored()).toEqual(before);
  expect(errors).toEqual([]);
});

// #374 (comparison-history-guide.md, 変えた寸法と動いた面): the improved bracket changes all three
// dimensions. Each row of the changes marks, on both compared shapes, the faces that dimension
// moves; a face picked on a shape names the dimensions that changed it. The faces are found by
// comparing shapes made again from the CAD definition, so nothing here knows the bracket.
test('show the faces each changed dimension moves, and the dimensions of a picked face (#374)', async ({
  page,
}) => {
  test.skip(!process.env.FEM_MESHER_DIST, 'needs the mesher build');
  test.setTimeout(1_800_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const { surface, record } = await bracketAnalysis(page);
  await confirmBracketRequirement(surface, record, '2');
  await surface.getByRole('tab', { name: '設計実行' }).click();
  const run = surface.locator('.design-run');
  await run.getByRole('button', { name: '初期案を作って評価' }).click();
  await expect(run.getByRole('status', { name: '設計実行の結果' })).toHaveText(
    '実行が終わりました。',
    { timeout: 600_000 },
  );
  const rows = run.getByRole('table', { name: '世代と評価' }).locator('tbody tr');
  await run.getByLabel('板厚 の寸法').fill('6');
  await run.getByLabel('リブ厚 の寸法').fill('4');
  await run.getByLabel('隅R の寸法').fill('2.5');
  await run.getByRole('button', { name: '世代を足す' }).click();
  await expect(rows).toHaveCount(2, { timeout: 120_000 });
  await run.getByRole('button', { name: '実行・再開' }).click();
  await expect(run.getByRole('button', { name: '実行・再開' })).toBeEnabled({ timeout: 600_000 });
  await expect(rows.nth(1)).toContainText('適合', { timeout: 600_000 });
  type Kept = { designRecord: { versions: { content: DesignRecord }[] } };
  const stored = async () =>
    ((await nativeArtifact(page)) as unknown as Kept).designRecord.versions.map((v) => v.content);
  const before = await stored();

  await surface.getByRole('tab', { name: '設計履歴' }).click();
  const view = surface.getByRole('region', { name: '世代の比較' });
  const compare = view.getByRole('region', { name: '2世代の3D比較' });
  const pane = (side: 'a' | 'b') => compare.locator(`.design-compare-pane[data-side="${side}"]`);
  const controls = view.getByRole('region', { name: '履歴の再生' });
  const changes = controls.getByRole('table', { name: '変更した寸法' });
  const row = (parameterId: string) => changes.locator(`tr[data-parameter="${parameterId}"]`);
  const status = compare.locator('.design-change-faces');
  await expect(pane('a')).toHaveAttribute('data-generation', 'G0');
  await expect(pane('b')).toHaveAttribute('data-generation', 'G1');
  for (const side of ['a', 'b'] as const)
    await expect(pane(side)).toHaveAttribute('data-shown', 'fields', { timeout: 120_000 });
  /** Pixels of the mark colours in one pane's canvas (the shapes themselves are grey). */
  const marked = async (side: 'a' | 'b') => {
    const png = (await pane(side).locator('canvas').first().screenshot({ scale: 'css' })).toString(
      'base64',
    );
    return page.evaluate(async (data) => {
      const image = await createImageBitmap(
        new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: 'image/png' }),
      );
      const ctx = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
      ctx.drawImage(image, 0, 0);
      const rgba = ctx.getImageData(0, 0, image.width, image.height).data;
      let orange = 0;
      let yellow = 0;
      for (let i = 0; i < rgba.length; i += 4) {
        const [r, g, b] = [rgba[i], rgba[i + 1], rgba[i + 2]];
        if (r > 150 && r - b > 90 && r - g > 50) orange++;
        else if (r > 150 && g > 140 && r - b > 60) yellow++;
      }
      return { orange, yellow };
    }, png);
  };
  // What each dimension changes on this bracket, as the kernel made it: the corner radius reshapes
  // the fillet alone; the rib thickness its two sides (and the fillet it cuts); the plate
  // thickness the top of the base, the inside of the wall, the rib and the holes.
  const expected = [
    { parameterId: 'r', name: '隅R', reshaped: 1, trimmed: 6, faces: 8, orange: 100 },
    { parameterId: 'rib', name: 'リブ厚', reshaped: 3, trimmed: 3, faces: 7, orange: 500 },
    { parameterId: 't', name: '板厚', reshaped: 6, trimmed: 6, faces: 13, orange: 2000 },
  ];
  const shows = async (
    { parameterId, name, reshaped, trimmed, faces, orange }: (typeof expected)[number],
    shot?: string,
  ) => {
    await expect(row(parameterId)).toHaveAttribute('data-focus', 'true');
    await expect(changes.locator('tr[data-focus]')).toHaveCount(1);
    await expect(status).toHaveAttribute('data-change-focus', parameterId);
    await expect(status).toHaveAttribute('data-state', 'shown', { timeout: 180_000 });
    await expect(status).toContainText(`${name} を変えると変わる面を強調しています`);
    await expect(status).toHaveAttribute('data-reshaped', String(reshaped));
    await expect(status).toHaveAttribute('data-trimmed', String(trimmed));
    // The shapes themselves, marked on both sides with the same faces: G0 is G1's parent. A
    // name the model split is several faces, so the marks are more than the names.
    for (const side of ['a', 'b'] as const) {
      await expect(pane(side)).toHaveAttribute('data-shown', 'shape');
      await expect(pane(side)).toHaveAttribute('data-marked', String(faces));
      await expect
        .poll(async () => (await marked(side)).orange, { timeout: 30_000 })
        .toBeGreaterThan(shot === 'mobile' ? 30 : orange);
    }
    if (shot) {
      await compare.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: test.info().outputPath(`design-change-faces-${parameterId}-${shot}.png`),
      });
    }
  };
  const choose = (x: (typeof expected)[number]) =>
    row(x.parameterId)
      .getByRole('button', { name: `${x.name} が動かす面を3Dで示す` })
      .click();
  for (const x of expected) {
    await choose(x);
    await shows(x, 'desktop');
  }
  // The shapes with their marks are shown, not the results: no colour scale beside them.
  await expect(compare.locator('.design-compare-legend')).toHaveCount(0);
  // More orange for the thickness than for the radius: other faces, not one mark for all.
  const stillThickness = (await marked('b')).orange;
  await choose(expected[0]);
  await shows(expected[0]);
  expect((await marked('b')).orange).toBeLessThan(stillThickness / 4);

  // No dimension chosen: the results are shown again, unmarked.
  await status.getByRole('button', { name: '強調をやめる' }).click();
  await expect(changes.locator('tr[data-focus]')).toHaveCount(0);
  await expect(compare.locator('.design-compare-legend')).toHaveCount(1);
  for (const side of ['a', 'b'] as const) {
    await expect(pane(side)).toHaveAttribute('data-shown', 'fields');
    await expect(pane(side)).not.toHaveAttribute('data-marked');
  }

  // From a face to its dimensions: in the shape display nothing is marked, and a face of G1 is
  // picked. Here it is the inside of the wall: the thickness moved it, the rib and the corner
  // radius moved its border. All three rows say so, and the one that moved it is shown.
  await compare.getByRole('radio', { name: '形状' }).check();
  await expect(status).toContainText('面を選ぶと');
  for (const side of ['a', 'b'] as const) {
    await expect(pane(side)).toHaveAttribute('data-shown', 'shape');
    expect((await marked(side)).orange).toBeLessThan(40);
  }
  const canvas = pane('b').locator('canvas').first();
  await canvas.scrollIntoViewIfNeeded();
  const box = (await canvas.boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.45);
  await expect(changes.locator('tr[data-affecting]')).toHaveCount(3);
  await shows(expected[2]);
  await page.screenshot({ path: test.info().outputPath('design-change-faces-picked.png') });

  // Shown large, then on a narrow screen: the same faces by the same rows.
  await view.getByRole('button', { name: '大きく表示' }).click();
  await expect(view).toHaveAttribute('data-wide', 'true');
  await choose(expected[1]);
  await shows(expected[1]);
  await page.screenshot({ path: test.info().outputPath('design-change-faces-wide.png') });
  await view.getByRole('button', { name: '元の大きさに戻す' }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await shows(expected[1], 'mobile');
  await choose(expected[0]);
  await shows(expected[0], 'mobile');
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
  ).toBe(true);
  // Every dimension was compared here: nothing is reported as unknown.
  await expect(view.locator('[data-change-unknown]')).toHaveCount(0);
  // Looking changed nothing: the record is the versions it was.
  expect(await stored()).toEqual(before);
  expect(errors).toEqual([]);
});

// #373 (comparison-history-guide.md, 解いた結果の保存): three generations are solved (unmet,
// passing, passing). Whichever is looked at, its shape, mass, largest stress, largest
// displacement, safety factor and verdict are those of one evaluation, and the 3D shows that
// evaluation's field. After going to the CAD and back, after a reload and at 390 px the fields
// are shown again from the browser's saved results without solving, and adoption opens from the
// history alone. A stored entry that was damaged is not used, and no other one stands in.
test('show each generation with the values and the field of one evaluation, also after a reload (#373)', async ({
  page,
}) => {
  test.skip(!process.env.FEM_MESHER_DIST, 'needs the mesher build');
  test.setTimeout(2_400_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const wide = page.viewportSize()!;
  const { surface, sides, record } = await bracketAnalysis(page);
  await confirmBracketRequirement(surface, record, '2');
  await surface.getByRole('tab', { name: '設計実行' }).click();
  const run = surface.locator('.design-run');
  await run.getByRole('button', { name: '初期案を作って評価' }).click();
  await expect(run.getByRole('status', { name: '設計実行の結果' })).toHaveText(
    '実行が終わりました。',
    { timeout: 600_000 },
  );
  const rows = run.getByRole('table', { name: '世代と評価' }).locator('tbody tr');
  for (const [n, shape] of [
    [6, 4, 2],
    [7, 4, 3],
  ].entries()) {
    await run.getByLabel('板厚 の寸法').fill(String(shape[0]));
    await run.getByLabel('リブ厚 の寸法').fill(String(shape[1]));
    await run.getByLabel('隅R の寸法').fill(String(shape[2]));
    await run.getByRole('button', { name: '世代を足す' }).click();
    await expect(rows).toHaveCount(n + 2, { timeout: 120_000 });
    await run.getByRole('button', { name: '実行・再開' }).click();
    await expect(rows.nth(n + 1)).toContainText('適合', { timeout: 600_000 });
    await expect(run.getByRole('button', { name: '実行・再開' })).toBeEnabled({ timeout: 60_000 });
  }
  type Kept = { designRecord: { versions: { content: DesignRecord }[] } };
  const stored = async () =>
    ((await nativeArtifact(page)) as unknown as Kept).designRecord.versions.map((v) => v.content);
  const before = await stored();
  const solved = before.at(-1)!;
  expect(solved.generations.map((g) => [g.id, g.evaluations.length])).toEqual([
    ['G0', 1],
    ['G1', 1],
    ['G2', 1],
  ]);

  const nav = page.getByRole('navigation', { name: 'Artifacts', exact: true });
  const open = async (name: RegExp) => {
    if (!(await nav.isVisible()))
      await page.getByRole('button', { name: 'Toggle library', exact: true }).click();
    await nav.getByRole('button', { name }).click();
  };
  const view = surface.getByRole('region', { name: '世代の比較' });
  const compare = view.getByRole('region', { name: '2世代の3D比較' });
  const pane = compare.locator('.design-compare-pane[data-side="b"]');
  const decisions = view.getByRole('region', { name: 'この世代の操作' });
  const list = view.getByRole('table', { name: '世代の一覧' });
  const diff = view.getByRole('table', { name: '2世代の差' });
  const metrics = ['mass', 'max-von-mises', 'max-displacement', 'yield-safety-factor'] as const;
  /** One generation looked at: everything shown is of its one evaluation. */
  const aligned = async (id: string, field: 'fields' | 'no-fields' = 'fields') => {
    const g = solved.generations.find((x) => x.id === id)!;
    const e = g.evaluations[0];
    await view.getByLabel('比較先の世代').selectOption(id);
    await expect(decisions).toHaveAttribute('data-generation', id);
    // The shape: the generation's own dimensions.
    for (const [n, v] of solved.variables.entries())
      await expect(diff.locator(`tr[data-parameter="${v.parameterId}"] td`).nth(1)).toHaveAttribute(
        'data-value',
        String(g.values[n]),
      );
    // Mass, largest stress, largest displacement and safety factor: the evaluation's values.
    for (const metric of metrics)
      await expect(diff.locator(`tr[data-metric="${metric}"] td`).nth(1)).toHaveAttribute(
        'data-value',
        String(e.measures[metric].value),
      );
    await expect(list.locator(`tr[data-generation="${id}"] [data-verdict]`)).toHaveAttribute(
      'data-verdict',
      e.verdict ?? 'none',
    );
    // The 3D: that generation, that evaluation, and its own field (or the reason for none).
    await expect(pane).toHaveAttribute('data-generation', id);
    await expect(pane).toHaveAttribute('data-evaluation', e.id);
    if (field === 'fields') {
      await expect(pane).toHaveAttribute('data-shown', 'fields', { timeout: 120_000 });
      await expect(pane).not.toHaveAttribute('data-missing-fields');
    } else {
      await expect(pane).toHaveAttribute('data-shown', 'shape', { timeout: 120_000 });
      await expect(pane).toHaveAttribute('data-missing-fields', 'no-fields');
    }
  };
  const all = async () => {
    for (const id of ['G0', 'G1', 'G2']) await aligned(id);
  };
  /** The colour range of the legend while G2 is beside G1: of those two fields. */
  const legend = compare.locator('.design-compare-legend');
  const range = async () => [
    await legend.locator('[data-range-lo]').getAttribute('data-range-lo'),
    await legend.locator('[data-range-hi]').getAttribute('data-range-hi'),
  ];

  await surface.getByRole('tab', { name: '設計履歴' }).click();
  await all();
  const colours = await range();
  // The three solved fields are in the browser's saved results, one entry per evaluation.
  const entries = () =>
    page.evaluate(async () => {
      const cache = await caches.open('cae-results-v1');
      return (await cache.keys())
        .map((r) => decodeURIComponent(new URL(r.url).pathname))
        .filter((p) => p.startsWith('/__design-fields/'))
        .map((p) => p.split('/').at(-1)!)
        .sort();
    });
  const ids = solved.generations.map((g) => g.evaluations[0].id).sort();
  await expect.poll(entries, { timeout: 60_000 }).toEqual(ids);
  await compare.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('design-fields-solved.png') });

  // To the CAD and back, straight to the history: the fields are shown without solving, with
  // the same colours, and the passing generation can be adopted without opening the run tab.
  const back = async () => {
    await open(/Bracket analysis/);
    await expect(sides).toBeVisible({ timeout: 300_000 });
    await sides.getByRole('tab', { name: '設計' }).click();
    await surface.getByRole('tab', { name: '設計履歴' }).click();
    await expect(view).toBeVisible();
  };
  await open(/Plate/);
  await cadReady(page);
  await back();
  await all();
  expect(await range()).toEqual(colours);
  const adopt = decisions.getByRole('button', { name: '採用…', exact: true });
  await expect(adopt).toBeEnabled({ timeout: 180_000 });
  await expect(decisions.locator('[data-reason]')).toHaveCount(0);
  await compare.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('design-fields-restored.png') });

  // After a reload too, and on a narrow screen.
  const reloaded = async () => {
    await page.reload();
    await expect(sides).toBeVisible({ timeout: 300_000 });
    await sides.getByRole('tab', { name: '設計' }).click();
    await surface.getByRole('tab', { name: '設計履歴' }).click();
  };
  await reloaded();
  await all();
  expect(await range()).toEqual(colours);
  await expect(adopt).toBeEnabled({ timeout: 180_000 });
  await page.setViewportSize({ width: 390, height: 844 });
  await all();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
  ).toBe(true);
  await compare.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('design-fields-restored-mobile.png') });
  await page.setViewportSize(wide);

  // Nothing was solved again or written: the record is the versions it was, one evaluation each.
  expect(await stored()).toEqual(before);
  expect(await entries()).toEqual(ids);

  // G1's stored entry is damaged (other bytes under the same headers). After a reload G1 shows
  // its shape and says it has no field; G0 and G2 still show their own. The bad entry is gone.
  const g1 = solved.generations[1].evaluations[0].id;
  await page.evaluate(async (evaluationId) => {
    const cache = await caches.open('cae-results-v1');
    const request = (await cache.keys()).find((r) =>
      decodeURIComponent(new URL(r.url).pathname).endsWith(`/${evaluationId}`),
    )!;
    const held = (await cache.match(request))!;
    await cache.put(request, new Response('{"version":1}', { headers: held.headers }));
  }, g1);
  await reloaded();
  await aligned('G0');
  await aligned('G1', 'no-fields');
  await aligned('G2');
  await expect.poll(entries).toEqual(ids.filter((id) => id !== g1));
  expect(await stored()).toEqual(before);
  expect(errors).toEqual([]);
});

// #310 (comparison-history-guide.md, 記録を書き出す・読み込む): the record solved here is written
// to a file and read back. The same file changes nothing, a file whose content was changed is
// refused, and a record of 66 generations is saved as the next version: the list holds all of
// them, the charts say which 64 they draw, and it is all there after a reload, at 390 px too.
test('write the design record to a file, read it back, and show 66 generations (#310)', async ({
  page,
}) => {
  test.skip(!process.env.FEM_MESHER_DIST, 'needs the mesher build');
  test.setTimeout(1_200_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const { surface, sides, record } = await bracketAnalysis(page);
  await confirmBracketRequirement(surface, record);
  await surface.getByRole('tab', { name: '設計実行' }).click();
  const run = surface.locator('.design-run');
  await run.getByRole('button', { name: '初期案を作って評価' }).click();
  await expect(run.getByRole('status', { name: '設計実行の結果' })).toHaveText(
    '実行が終わりました。',
    { timeout: 600_000 },
  );
  await surface.getByRole('tab', { name: '設計履歴' }).click();
  const file = surface.getByRole('region', { name: '設計記録のファイル' });
  const message = file.locator('[data-record-file]');
  const view = surface.getByRole('region', { name: '世代の比較' });
  const list = view.getByRole('table', { name: '世代の一覧' }).locator('tr[data-generation]');
  await expect(list).toHaveCount(1);
  const first = await list.first().innerText();

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    file.getByRole('button', { name: '記録を書き出す（JSON）' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/^design-record-.+\.json$/);
  await expect(message).toHaveAttribute('data-record-file', 'ok');
  const text = await readFile((await download.path())!, 'utf8');
  const read = readDesignRecordFile(text);
  if (!read.ok) throw new Error(`the written file does not read back: ${read.reason}`);
  expect(read.record.generations.map((g) => g.id)).toEqual(['G0']);
  expect(read.record.generations[0].evaluations).toHaveLength(1);

  const give = (name: string, content: string) =>
    file.locator('input[type="file"]').setInputFiles({
      name,
      mimeType: 'application/json',
      buffer: Buffer.from(content),
    });
  // Each refusal is told apart by its own reason: the message of the file before stays while
  // the next one is read, so "refused" alone would pass before this file was looked at.
  const refused = async (reason: string) => {
    await expect(message).toHaveText(`読み込めませんでした。${reason}`, { useInnerText: true });
    await expect(message).toHaveAttribute('data-record-file', 'refused');
    await expect(list).toHaveCount(1);
  };
  // The same file: nothing to save.
  await give('same.json', text);
  await refused('保存してある設計記録と同じ内容です。書き込みはしていません。');
  // The file's hash no longer names its record (one digit of it changed, the record whole and
  // consistent): the hash check itself refuses it.
  const file1 = JSON.parse(text) as { recordHash: string; record: DesignRecord };
  const digit = file1.recordHash.search(/[0-9a-f]/);
  expect(digit).toBeGreaterThanOrEqual(0);
  const other = file1.recordHash[digit] === '0' ? '1' : '0';
  const rehashed = {
    ...file1,
    recordHash: file1.recordHash.slice(0, digit) + other + file1.recordHash.slice(digit + 1),
  };
  expect(readDesignRecordFile(JSON.stringify(rehashed))).toEqual({ ok: false, reason: 'hash' });
  await give('rehashed.json', JSON.stringify(rehashed));
  await refused('書き出した後に内容が変わっています。');
  // A value of the record changed: the mass no longer follows from the volume and the density,
  // so the record's own checks refuse it before the hash is compared.
  const changed = structuredClone(file1);
  changed.record.generations[0].evaluations[0].measures.mass.value! *= 0.5;
  expect(readDesignRecordFile(JSON.stringify(changed))).toMatchObject({
    ok: false,
    reason: 'record',
  });
  await give('changed.json', JSON.stringify(changed));
  await expect(message).toContainText('読み込めませんでした。設計記録の内容に誤りがあります。');
  await expect(list).toHaveCount(1);
  // Not JSON at all: text is data. Its own refusal is waited for, then nothing has run.
  await give('other.json', '<script>window.__read = true</script>');
  await refused('JSON として読めません。');
  expect(await page.evaluate(() => '__read' in window)).toBe(false);

  // 66 generations on one branch: G0 as solved here, then 65 more that were never evaluated.
  const long = structuredClone(read.record);
  for (let i = 1; i <= 65; i++)
    long.generations.push({
      ...structuredClone(read.record.generations[0]),
      id: `L${i}`,
      parent: i === 1 ? 'G0' : `L${i - 1}`,
      origin: 'manual',
      evaluations: [],
      changes: [],
    });
  await give('long.json', writeDesignRecordFile(long));
  await expect(message).toHaveAttribute('data-record-file', 'ok');
  await expect(message).toContainText('66世代');
  await expect(message).toContainText('この環境では解き直していません');
  const shown = async () => {
    await expect(list).toHaveCount(66);
    // The solved generation is as it was; the charts draw 64 of the 66 and say which.
    expect(await list.first().innerText()).toBe(first);
    const note = view.locator('.design-chart-window').first();
    await expect(note).toHaveAttribute('data-total', '66');
    // The window holds the compared generation, the last one: L2 to L65.
    await expect(view.getByLabel('比較先の世代')).toHaveValue('L65');
    await expect(note).toHaveAttribute('data-from', 'L2');
    await expect(note).toHaveAttribute('data-to', 'L65');
    await expect(note).toContainText('64世代まで');
    await expect(view.getByLabel('比較先の世代').locator('option')).toHaveCount(66);
  };
  await shown();
  await view.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('design-record-long.png') });

  // Saved as the record's next version: there after a reload, and it fits a narrow screen.
  await page.reload();
  await expect(sides).toBeVisible({ timeout: 300_000 });
  await sides.getByRole('tab', { name: '設計' }).click();
  await surface.getByRole('tab', { name: '設計履歴' }).click();
  await shown();
  await page.setViewportSize({ width: 390, height: 844 });
  await shown();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
  ).toBe(true);
  await view.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('design-record-long-mobile.png') });
  expect(errors).toEqual([]);
});

// #308 with #306 (comparison-history-design.md, 形状の出どころ): the base CAD also holds a body
// read from a STEP file, whose bytes live with the stored record. The design run and the
// history's shapes are made from that CAD by kernels of their own, so the Host hands them those
// bytes: the generations are solved, and after a reload their shapes are made again.
test('a base CAD with an imported body is run and shown from the bytes the Host holds (#308)', async ({
  page,
}) => {
  test.skip(!process.env.FEM_MESHER_DIST, 'needs the mesher build');
  test.setTimeout(1_800_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  const step = new URL(
    '../../packages/cad-kernel-occt/fixtures/f07/normal-mm-plate.step',
    import.meta.url,
  ).pathname;
  const { surface, sides, record } = await bracketAnalysis(page, { step, part: /bracket/ });
  // The analysis is of the bracket, and its source carries the imported body's file.
  const analysis = await nativeArtifact(page);
  expect((analysis.draft.content as SimulationDocument).source.bodyId).toBe('bracket');
  expect(analysis.cadResources?.length).toBeGreaterThan(0);

  await confirmBracketRequirement(surface, record, '2');
  await surface.getByRole('tab', { name: '設計実行' }).click();
  const run = surface.locator('.design-run');
  const result = run.getByRole('status', { name: '設計実行の結果' });
  await run.getByRole('button', { name: '初期案を作って評価' }).click();
  await expect(result).toHaveText('実行が終わりました。', { timeout: 600_000 });
  const rows = run.getByRole('table', { name: '世代と評価' }).locator('tbody tr');
  await expect(rows.nth(0)).toContainText('評価済み');
  await run.getByLabel('板厚 の寸法').fill('6');
  await run.getByLabel('リブ厚 の寸法').fill('4');
  await run.getByLabel('隅R の寸法').fill('2');
  await run.getByRole('button', { name: '世代を足す' }).click();
  await expect(rows).toHaveCount(2, { timeout: 120_000 });
  await run.getByRole('button', { name: '実行・再開' }).click();
  await expect(rows.nth(1)).toContainText('評価済み', { timeout: 600_000 });
  await expect(run.getByRole('button', { name: '実行・再開' })).toBeEnabled({ timeout: 60_000 });

  await surface.getByRole('tab', { name: '設計履歴' }).click();
  const view = surface.getByRole('region', { name: '世代の比較' });
  const pane = (side: 'a' | 'b') =>
    view.getByRole('region', { name: '2世代の3D比較' }).locator(`[data-side="${side}"]`);
  await expect(pane('a')).toHaveAttribute('data-generation', 'G0');
  await expect(pane('b')).toHaveAttribute('data-generation', 'G1');
  for (const side of ['a', 'b'] as const)
    await expect(pane(side)).toHaveAttribute('data-shown', 'fields', { timeout: 120_000 });

  // After a reload nothing is left in memory. The solved fields are read back from the
  // browser's saved results (#373), without solving again.
  await page.reload();
  await expect(sides).toBeVisible({ timeout: 300_000 });
  await sides.getByRole('tab', { name: '設計' }).click();
  await surface.getByRole('tab', { name: '設計履歴' }).click();
  for (const side of ['a', 'b'] as const) {
    await expect(pane(side)).toHaveAttribute('data-shown', 'fields', { timeout: 180_000 });
    await expect(pane(side)).not.toHaveAttribute('data-missing-fields');
  }
  // Each generation's shape is made again from the record and the stored bytes. A shape that
  // could not be made would say so instead.
  await view.getByRole('radio', { name: '形状' }).check();
  for (const side of ['a', 'b'] as const) {
    await expect(pane(side)).toHaveAttribute('data-shown', 'shape', { timeout: 180_000 });
    await expect(pane(side).locator('canvas')).toBeVisible();
  }
  await view.scrollIntoViewIfNeeded();
  await page.screenshot({ path: test.info().outputPath('design-imported.png'), fullPage: true });
  expect(errors).toEqual([]);
});

for (const [name, lower, upper] of [
  ['offset', 0, 0],
  ['saddle0', 1.5999, 1.61],
  ['saddle1', 0.64, 0.7],
  ['affine293', 0.25, 0.25001],
  ['curved293', 0.25, 0.25001],
  ['high293', 1.99, 2.01],
  ['warp293', 1.99, 2.01],
  ['diagonal293', 1.99, 2.01],
  ['parabola293', 1.98, 2.01],
  ['shift293', 1.99, 2.01],
  ['splitB293', 0.19999, 0.2],
  ['placement293', 0.2, 0.20001],
  ['split293', 0.62499, 0.62501],
  ['maxDegree293', 1.99, 2.01],
] as const) {
  test('trimmed wall assessment ' + name, async ({ page }) => {
    const affine = name === 'affine293' || name === 'curved293';
    const dir = name.endsWith('293')
      ? process.env.CAD_AFFINE_WALL_DIR
      : process.env.CAD_TRIM_WALL_DIR;
    test.skip(!dir, 'Saddle STEP fixtures required');
    test.setTimeout(600000);
    const { writeFile } = await import('node:fs/promises');
    const sourceDir = name === 'offset' ? await offsetStep(dir!, test.info()) : dir!;
    await openRoundedStudy(page, sourceDir, name);
    const empty = await nativeArtifact(page);
    const { doc } = optimizationFixture();
    doc.source = (empty.draft.content as SimulationDocument).source;
    const surface = await saveEndStudy(page, doc, empty);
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
      await checkRotation(view, dir!, test.info());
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
        const [a, b] =
          value < lower ? [-3.96, -3.8] : value === lower ? [-3.75, -3.25] : [-4, -3.75];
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
          const [n, d] = data.exactWitness.lengthMm.split('/').map(BigInt);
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
            const [n, d] = hit.contactRange[i].split('/').map(BigInt);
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
          expect(wires.every((w: { orderStatus: string }) => w.orderStatus === 'matched')).toBe(
            true,
          );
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
          await expect(view).toContainText(
            'トリム端点の接続 ' + data.proof.guardedTrimJoins + ' 件',
          );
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
  });
}
