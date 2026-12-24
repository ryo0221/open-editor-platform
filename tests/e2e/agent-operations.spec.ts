import { createArtifact } from '@editor-platform/artifact-core';
import { createDesign, insertElement, type DesignContent } from '@editor-platform/design/model';
import { businessFinanceKind } from '@editor-platform/business-finance/kind';
import { businessProcessKind } from '@editor-platform/business-process/kind';
import { documentKind } from '@editor-platform/document/kind';
import { kpiTreeKind } from '@editor-platform/kpi-tree/kind';
import { researchKind } from '@editor-platform/research/kind';
import { bimKind } from '@editor-platform/bim/kind';
import { pcbKind } from '@editor-platform/pcb/kind';
import { schematicKind } from '@editor-platform/schematic/kind';
import { factoryKind } from '@editor-platform/factory/kind';
import { ladderKind } from '@editor-platform/ladder/kind';
import { cosimKind } from '@editor-platform/cosim/kind';
import { drawingKind } from '@editor-platform/drawing/kind';
import { geoKind } from '@editor-platform/geo-inspector/kind';
import { animationKind } from '@editor-platform/animation/kind';
import { analysisKind } from '@editor-platform/analysis/kind';
import { estimateKind } from '@editor-platform/estimate/kind';
import { fictionMapKind } from '@editor-platform/fiction-map/kind';
import { scheduleKind } from '@editor-platform/schedule/kind';
import { slideKind } from '@editor-platform/slide/kind';
import { createMindmap, type MindmapContent } from '@editor-platform/mindmap-core';
import { createRelationGraph, type GraphDocument } from '@editor-platform/structured-graph/model';
import type { Page } from '@playwright/test';
import { create, test, expect, nativeArtifact, save } from './fixtures';
import {
  addElement,
  hostJson,
  openWorkflowHost,
  workflowTab,
} from './workflow-definition-fixtures';

// docs/agent-operations-design.md O2: the External proposal demo goes through the kind's declared
// operations. The review shows the checked result (shared structural diff when the kind has no
// domain diff), applying gives exactly that result, and one Undo returns to the source.
async function open(page: Page, kind: string, name: string, content: unknown) {
  await page.goto('/');
  await page.getByLabel('Import artifact', { exact: true }).setInputFiles({
    name: `${name}.json`,
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({ ...createArtifact(kind, name, content as never), annotations: [] }),
    ),
  });
  await expect(page.getByLabel('Artifact name')).toHaveValue(name);
  await save(page, 1);
}
async function propose(page: Page) {
  await page.getByRole('button', { name: 'More artifact actions', exact: true }).click();
  await page.getByRole('button', { name: 'External proposal demo', exact: true }).click();
  return page.getByRole('dialog', { name: 'External proposal preview' });
}
const changes = (page: Page) =>
  page
    .getByRole('region', { name: 'Proposed changes' })
    .locator('li')
    .evaluateAll((items) =>
      items.map((li) => [
        li.getAttribute('data-element-id'),
        li.getAttribute('data-kind'),
        li.getAttribute('data-units'),
        li.querySelector('.proposal-place')?.textContent,
      ]),
    );

test('Graph: the structural diff shows before/after places and unknown units, then one Undo', async ({
  page,
}, info) => {
  const graph = createRelationGraph();
  await open(page, 'structured-graph', 'Agent graph', graph);
  const dialog = await propose(page);
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await expect(dialog.getByLabel('Prepared operations')).toContainText('graph.intents@1.0.0');
  expect(await changes(page)).toEqual([
    ['agent-node-1', 'added', 'unknown', 'after /nodes/2'],
    [graph.id, 'added', 'unknown', 'after /presentation/nodes/agent-node-1'],
  ]);
  await expect(dialog.locator('li[data-units="unknown"]').first()).toContainText('units unknown');
  await page.screenshot({ path: info.outputPath('graph-agent-proposal.png') });
  await dialog.getByRole('button', { name: 'Apply proposal', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const applied = (await nativeArtifact(page)).draft.content as GraphDocument;
  expect(applied.nodes.map((n) => n.id)).toEqual([...graph.nodes.map((n) => n.id), 'agent-node-1']);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  expect(((await nativeArtifact(page)).draft.content as GraphDocument).nodes).toEqual(graph.nodes);
});

test('Design: declared operations are reviewed with the Design diff and applied as checked', async ({
  page,
}, info) => {
  const design = insertElement('rectangle', { id: 'box' }).apply(createDesign()) as DesignContent;
  await open(page, 'design', 'Agent design', design);
  const dialog = await propose(page);
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await expect(dialog.getByLabel('Prepared operations')).toContainText('design.intents@1.0.0');
  // The Design domain diff shows the move in design px; the name has no Design field view, so it
  // is listed as JSON (never hidden).
  expect(await changes(page)).toEqual([
    ['creative-design:[null,null,"box"]', 'move', 'design-px', 'bounds'],
  ]);
  await expect(dialog.getByRole('group', { name: 'JSON without a semantic diff' })).toBeVisible();
  await page.screenshot({ path: info.outputPath('design-agent-proposal.png') });
  await dialog.getByRole('button', { name: 'Apply proposal', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const applied = (await nativeArtifact(page)).draft.content as DesignContent;
  const before = design.elements[0];
  expect(applied.elements[0]).toMatchObject({
    bounds: { ...before.bounds, x: before.bounds.x + 40 },
    name: `${before.name} (agent)`,
  });
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  expect(((await nativeArtifact(page)).draft.content as DesignContent).elements).toEqual(
    design.elements,
  );
});

test('Mind Map: edit-branch is reviewed with the shared structural diff, then one Undo', async ({
  page,
}, info) => {
  const map = createMindmap('Plan');
  await open(page, 'mindmap', 'Agent map', map);
  const dialog = await propose(page);
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await expect(dialog.getByLabel('Prepared operations')).toContainText('edit-branch@1.1.0');
  const listed = await changes(page);
  expect(listed.length).toBeGreaterThan(0);
  expect(listed.every(([, kind]) => kind === 'added' || kind === 'changed')).toBe(true);
  await page.screenshot({ path: info.outputPath('mindmap-agent-proposal.png') });
  await dialog.getByRole('button', { name: 'Apply proposal', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const applied = (await nativeArtifact(page)).draft.content as MindmapContent;
  const added = Object.values(applied.nodes).filter((n) => !map.nodes[n.id]);
  expect(added.map((n) => n.text)).toEqual(['Next idea']);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  expect(((await nativeArtifact(page)).draft.content as MindmapContent).nodes).toEqual(map.nodes);
});

// O3b/O3c/O4: Document, Slide Deck, Schedule and the model edit batches go through their declared operations the same way.
for (const [label, kind, content, operation, check] of [
  [
    'Document',
    'document',
    documentKind.operations!.conformance!.content(),
    'text.replace@1.0.0',
    (c: unknown) => (c as { blocks: { text: string }[] }).blocks[0].text === 'PLAN',
  ],
  [
    'Slide Deck',
    'slide',
    slideKind.operations!.conformance!.content(),
    'object.move@1.0.0',
    (c: unknown) =>
      (c as { slides: { objects: { bounds: { x: number } }[] }[] }).slides[0].objects[0].bounds
        .x === 105,
  ],
  [
    'Schedule',
    'schedule',
    scheduleKind(() => 'Asia/Tokyo').operations!.conformance!.content(),
    'event.move@1.0.0',
    (c: unknown) =>
      (c as { events: { time: { startLocal: string } }[] }).events[0].time.startLocal ===
      '2026-12-15T10:00',
  ],
  [
    '業務プロセス',
    'business-process',
    businessProcessKind.operations!.conformance!.content(),
    'process.edits@1.0.0',
    (c: unknown) =>
      JSON.stringify(c) !== JSON.stringify(businessProcessKind.operations!.conformance!.content()),
  ],
  [
    '事業収支',
    'business-finance',
    businessFinanceKind.operations!.conformance!.content(),
    'finance.edits@1.0.0',
    (c: unknown) =>
      JSON.stringify(c) !== JSON.stringify(businessFinanceKind.operations!.conformance!.content()),
  ],
  [
    'KPIツリー',
    'kpi-tree',
    kpiTreeKind.operations!.conformance!.content(),
    'kpi.edits@1.0.0',
    (c: unknown) =>
      JSON.stringify(c) !== JSON.stringify(kpiTreeKind.operations!.conformance!.content()),
  ],
  [
    'リサーチ',
    'research',
    researchKind.operations!.conformance!.content(),
    'research.edits@1.0.0',
    (c: unknown) =>
      (c as { findings: { qualification: string }[] }).findings[0]!.qualification.endsWith(
        '(agent)',
      ),
  ],
  [
    '見積・積算',
    'estimate',
    estimateKind.operations!.conformance!.content(),
    'content.patch@1.0.0',
    (c: unknown) => (c as { quantities: { value: string }[] }).quantities[0].value === '2',
  ],
  [
    '計算・分析ノート',
    'analysis',
    analysisKind.operations!.conformance!.content(),
    'content.patch@1.0.0',
    (c: unknown) =>
      (c as { scenarios: { parameterValues: { factor: string } }[] }).scenarios[0].parameterValues
        .factor === '2',
  ],
  [
    'Fiction Map',
    'fiction-map',
    JSON.parse(JSON.stringify(fictionMapKind.operations!.conformance!.content())) as unknown,
    'map.change@1.0.0',
    (c: unknown) => (c as { features: { name: string }[] }).features[0].name === '港 (agent)',
  ],
  [
    'Building',
    'bim',
    bimKind.operations!.conformance!.content(),
    'bim.edits@1.0.0',
    (c: unknown) =>
      JSON.stringify(c) !== JSON.stringify(bimKind.operations!.conformance!.content()),
  ],
  [
    'Circuit board',
    'pcb',
    pcbKind.operations!.conformance!.content(),
    'pcb.edits@1.0.0',
    (c: unknown) =>
      JSON.stringify(c) !== JSON.stringify(pcbKind.operations!.conformance!.content()),
  ],
  [
    'Schematic',
    'schematic',
    schematicKind.operations!.conformance!.content(),
    'schematic.edits@1.0.0',
    (c: unknown) =>
      JSON.stringify(c) !== JSON.stringify(schematicKind.operations!.conformance!.content()),
  ],
  [
    'Factory',
    'factory',
    factoryKind.operations!.conformance!.content(),
    'factory.edits@1.0.0',
    (c: unknown) =>
      JSON.stringify(c) !== JSON.stringify(factoryKind.operations!.conformance!.content()),
  ],
  [
    'Ladder',
    'ladder',
    ladderKind.operations!.conformance!.content(),
    'ladder.edits@1.0.0',
    (c: unknown) =>
      JSON.stringify(c) !== JSON.stringify(ladderKind.operations!.conformance!.content()),
  ],
  [
    'Co-simulation',
    'cosim',
    cosimKind.operations!.conformance!.content(),
    'content.patch@1.0.0',
    (c: unknown) =>
      JSON.stringify(c) !== JSON.stringify(cosimKind.operations!.conformance!.content()),
  ],
  [
    'Drawing',
    'drawing',
    drawingKind.operations!.conformance!.content(),
    'drawing.edits@1.0.0',
    (c: unknown) =>
      JSON.stringify(c) !== JSON.stringify(drawingKind.operations!.conformance!.content()),
  ],
  [
    'Geo',
    'geo',
    geoKind.operations!.conformance!.content(),
    'geo.edits@1.0.0',
    (c: unknown) =>
      JSON.stringify(c) !== JSON.stringify(geoKind.operations!.conformance!.content()),
  ],
  [
    'Animation',
    'animation',
    animationKind.operations!.conformance!.content(),
    'animation.edits@1.0.0',
    (c: unknown) =>
      JSON.stringify(c) !== JSON.stringify(animationKind.operations!.conformance!.content()),
  ],
] as const) {
  test(`${label}: declared operations are prepared, applied as checked, then one Undo`, async ({
    page,
  }, info) => {
    await open(page, kind, `Agent ${label}`, content);
    const dialog = await propose(page);
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await expect(dialog.getByLabel('Prepared operations')).toContainText(operation);
    expect((await changes(page)).length).toBeGreaterThan(0);
    await page.screenshot({ path: info.outputPath(`${kind}-agent-proposal.png`) });
    await dialog.getByRole('button', { name: 'Apply proposal', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(check((await nativeArtifact(page)).draft.content)).toBe(true);
    await page.keyboard.press('Escape');
    await page.getByTitle('Undo · Ctrl/⌘ Z', { exact: true }).click();
    expect((await nativeArtifact(page)).draft.content).toEqual(JSON.parse(JSON.stringify(content)));
  });
}

test('React UI: the edit batch on the Host starter is prepared, applied as checked, then one Undo', async ({
  page,
}, info) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'New React UI', exact: true }).click();
  await save(page, 1);
  const content = (await nativeArtifact(page)).draft.content;
  const dialog = await propose(page);
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await expect(dialog.getByLabel('Prepared operations')).toContainText('ui.edits@1.0.0');
  expect((await changes(page)).length).toBeGreaterThan(0);
  await page.screenshot({ path: info.outputPath('react-ui-agent-proposal.png') });
  await dialog.getByRole('button', { name: 'Apply proposal', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect((await nativeArtifact(page)).draft.content).not.toEqual(content);
  await page.keyboard.press('Escape');
  await page.getByTitle('Undo · Ctrl/⌘ Z', { exact: true }).click();
  expect((await nativeArtifact(page)).draft.content).toEqual(content);
});

test('Character: a part rename is prepared, applied as checked, then one Undo', async ({
  page,
}, info) => {
  await page.goto('/');
  await create(page, 'character');
  await expect(page.getByTestId('character-view-state')).toHaveText('Ready');
  await save(page, 1);
  const content = (await nativeArtifact(page)).draft.content;
  const dialog = await propose(page);
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await expect(dialog.getByLabel('Prepared operations')).toContainText('character.edits@1.0.0');
  expect((await changes(page)).length).toBeGreaterThan(0);
  await page.screenshot({ path: info.outputPath('character-agent-proposal.png') });
  await dialog.getByRole('button', { name: 'Apply proposal', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const applied = (await nativeArtifact(page)).draft.content as { parts: { name: string }[] };
  expect(applied.parts[0].name.endsWith(' (agent)')).toBe(true);
  await page.keyboard.press('Escape');
  await page.getByTitle('Undo · Ctrl/⌘ Z', { exact: true }).click();
  expect((await nativeArtifact(page)).draft.content).toEqual(content);
});

test('Workflow Definition: an agent gate proposal applies only as the checked result', async ({
  page,
}, info) => {
  await openWorkflowHost(page);
  const gates = (await hostJson(page)).gates ?? [];
  await page.getByRole('button', { name: 'Agent proposal', exact: true }).click();
  await expect(page.getByLabel('Host status')).toContainText('Prepared ');
  const proposal = page.getByRole('region', { name: 'Proposal' });
  await expect(proposal).toContainText('typecheck');
  // Nothing enters the definition until a person applies it.
  expect((await hostJson(page)).gates ?? []).toEqual(gates);
  await page.screenshot({ path: info.outputPath('workflow-definition-agent-proposal.png') });
  await proposal.getByRole('button', { name: '提案を適用' }).click();
  await expect(page.getByLabel('Host status')).toHaveText(
    'Proposal applied · matches the prepared result',
  );
  expect(((await hostJson(page)).gates ?? []).map((g) => g.name)).toContain('typecheck');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  expect((await hostJson(page)).gates ?? []).toEqual(gates);
});

test('Workflow Definition: a pending recheck never adopts after reject or a later edit', async ({
  page,
}) => {
  await openWorkflowHost(page);
  const before = await hostJson(page);
  const proposal = page.getByRole('region', { name: 'Proposal' });
  await page.getByLabel('Hold recheck').check();
  // Rejected while the check is pending: the check's end adopts nothing.
  await page.getByRole('button', { name: 'Agent proposal', exact: true }).click();
  await proposal.getByRole('button', { name: '提案を適用' }).click();
  await expect(proposal.getByRole('button', { name: '提案を適用' })).toBeDisabled();
  await proposal.getByRole('button', { name: '提案を断る' }).click();
  await page.getByRole('button', { name: 'Release recheck', exact: true }).click();
  await expect(page.getByLabel('Host status')).toHaveText('Proposal rejected');
  expect((await hostJson(page)).gates ?? []).toEqual(before.gates ?? []);
  // The definition is edited while the check is pending: the proposal's base no longer holds.
  await page.getByRole('button', { name: 'Agent proposal', exact: true }).click();
  await proposal.getByRole('button', { name: '提案を適用' }).click();
  await workflowTab(page, '一覧');
  await addElement(page, '達成条件', 'agent.race', '途中の変更');
  await page.getByRole('button', { name: 'Release recheck', exact: true }).click();
  await expect(proposal.getByRole('alert').first()).toBeVisible();
  const after = await hostJson(page);
  expect(after.acceptance.map((a) => a.id)).toContain('agent.race');
  expect(after.gates ?? []).toEqual(before.gates ?? []);
});
