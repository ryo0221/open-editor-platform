import { canonicalJson } from '@editor-platform/artifact-core';
import { businessFinanceKind } from '@editor-platform/business-finance/kind';
import { prepareFinanceEdit, type FinanceContent } from '@editor-platform/business-finance-core';
import { businessProcessKind } from '@editor-platform/business-process/kind';
import { prepareProcessEdit, type ProcessContent } from '@editor-platform/business-process-core';
import type {
  EditorCommand,
  ProposalDiffAdapter,
  SemanticChange,
} from '@editor-platform/editor-core';
import type { Content } from '../model';

type Entry = { id: string; label: string; properties: Record<string, unknown> };

const entry = <T extends { id: string }>(label: string, item: T): Entry => ({
  id: item.id,
  label,
  properties: Object.fromEntries(Object.entries(item).filter(([key]) => key !== 'id')),
});

function processEntries(content: ProcessContent): Entry[] {
  return [
    {
      id: '',
      label: '業務プロセス',
      properties: {
        money: content.money,
        retiredIds: content.retiredIds,
        order: [content.variants, content.comparisons].map((items) => items.map(({ id }) => id)),
      },
    },
    ...content.variants.flatMap((variant) => [
      entry(variant.title, {
        id: variant.id,
        title: variant.title,
        ...(variant.derivedFrom ? { derivedFrom: variant.derivedFrom } : {}),
        order: [variant.lanes, variant.nodes, variant.edges, variant.routes].map((items) =>
          items.map(({ id }) => id),
        ),
      }),
      ...variant.lanes.map((lane) => entry(lane.title, lane)),
      ...variant.nodes.map((node) => entry(node.title, node)),
      ...variant.edges.map((edge) => entry('接続', edge)),
      ...variant.routes.map((route) => entry('経路', route)),
    ]),
    ...content.comparisons.map((comparison) => entry('比較', comparison)),
  ];
}

function financeEntries(content: FinanceContent): Entry[] {
  const {
    drivers,
    formulas,
    scenarios,
    accounts,
    timing,
    openingSettlements,
    capitalEvents,
    ...settings
  } = content;
  const collections = [drivers, formulas, scenarios, accounts, openingSettlements, capitalEvents];
  return [
    {
      id: '',
      label: '事業収支',
      properties: {
        ...settings,
        timing,
        order: collections.map((items) => items.map(({ id }) => id)),
      },
    },
    ...collections.flatMap((items) => items.map((item) => entry(item.id, item))),
  ];
}

function enterpriseDiff<T>(
  domain: string,
  entries: (content: T) => Entry[],
): ProposalDiffAdapter<T> {
  return {
    domain,
    has: (content, id) => entries(content).some((item) => item.id === id),
    diff(before, after) {
      const prev = new Map(entries(before).map((item) => [item.id, item]));
      const next = new Map(entries(after).map((item) => [item.id, item]));
      const changes: SemanticChange[] = [];
      for (const id of new Set([...prev.keys(), ...next.keys()])) {
        const earlier = prev.get(id);
        const later = next.get(id);
        const element = earlier ?? later!;
        const address = { domain, elementId: id, elementLabel: element.label };
        if (!earlier || !later) {
          changes.push({
            ...address,
            property: element.label,
            kind: earlier ? 'removed' : 'added',
            before: earlier?.properties,
            after: later?.properties,
          });
          continue;
        }
        for (const property of new Set([
          ...Object.keys(earlier.properties),
          ...Object.keys(later.properties),
        ])) {
          const a = earlier.properties[property];
          const b = later.properties[property];
          if (
            a !== b &&
            (a === undefined || b === undefined || canonicalJson(a) !== canonicalJson(b))
          )
            changes.push({ ...address, property, kind: 'property', before: a, after: b });
        }
      }
      return { changes, view: [], fallback: [] };
    },
  };
}

const processDiff = enterpriseDiff('business-process', processEntries);
const financeDiff = enterpriseDiff('business-finance', financeEntries);

export function enterpriseProposalAdapter(
  content: Content,
): ProposalDiffAdapter<Content> | undefined {
  if ('variants' in content && 'money' in content && businessProcessKind.validate(content))
    return processDiff as ProposalDiffAdapter<Content>;
  if ('drivers' in content && 'money' in content && businessFinanceKind.validate(content))
    return financeDiff as ProposalDiffAdapter<Content>;
}

/** Local fixture for the same data-only commands a connected Host can prepare. */
export function mockEnterpriseEdit(
  content: Content,
  selection: string[],
): { summary: string; command: EditorCommand<Content> } | undefined {
  if ('variants' in content && 'money' in content && businessProcessKind.validate(content)) {
    const variant =
      content.variants.find((item) =>
        item.nodes.some((node) => selection.includes(node.id) && node.activity),
      ) ?? content.variants.find((item) => item.nodes.some((node) => node.activity));
    const node =
      variant?.nodes.find((item) => selection.includes(item.id) && item.activity) ??
      variant?.nodes.find((item) => item.activity);
    if (!variant || !node || !node.activity)
      throw new Error('時間を設定できる作業を選んでください。');
    const elapsedMinutes = {
      state: 'estimated' as const,
      decimal:
        'decimal' in node.activity.elapsedMinutes && node.activity.elapsedMinutes.decimal === '8'
          ? '9'
          : '8',
    };
    const activity = { ...node.activity, elapsedMinutes };
    const command = prepareProcessEdit(content, [
      {
        type: 'putVariant',
        variant: {
          ...variant,
          nodes: variant.nodes.map((item) => (item.id === node.id ? { ...node, activity } : item)),
        },
      },
    ]);
    return {
      summary: `${node.title}の経過時間を${elapsedMinutes.decimal}分として試算する`,
      command: command as EditorCommand<Content>,
    };
  }
  if ('drivers' in content && 'money' in content && businessFinanceKind.validate(content)) {
    const driver = content.drivers.find((item) => item.id === 'quantity') ?? content.drivers[0];
    if (!driver) throw new Error('収支の前提を設定してください。');
    const periodKey = driver.kind === 'constant' ? '*' : content.calendar.startMonth;
    const old = driver.inputs.find((item) => item.periodKey === periodKey)?.value;
    const value = {
      state: 'estimated' as const,
      decimal: old && 'decimal' in old && old.decimal === '110' ? '120' : '110',
    };
    const command = prepareFinanceEdit(content, [
      { type: 'setInput', driverId: driver.id, periodKey, value },
    ]);
    return {
      summary: `基準の前提 ${driver.id} を ${value.decimal} ${driver.unit} として試算する`,
      command: command as EditorCommand<Content>,
    };
  }
}
