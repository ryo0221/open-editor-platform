import { type Amount, type ProcessContent, type ProcessVariant } from './model';

const observed = (value: string): Amount => ({
  state: 'observed',
  decimal: value,
  evidence: 'Synthetic expense approval manual',
});

function variant(id: string, title: string, minutes: string): ProcessVariant {
  return {
    id,
    title,
    lanes: [{ id: `${id}-accounting`, title: 'Accounting' }],
    nodes: [
      { id: `${id}-start`, lineageId: 'start', title: 'Start', kind: 'start' },
      {
        id: `${id}-check`,
        lineageId: 'receipt-check',
        title: 'Check receipts',
        kind: 'task',
        laneId: `${id}-accounting`,
        activity: {
          elapsedMinutes: observed(minutes),
          waitMinutes: observed('0'),
          variableCost: observed('0'),
          resources: [
            {
              resourceId: 'accounting',
              kind: 'human',
              count: 1,
              activeMinutes: observed(minutes),
              hourlyRate: observed('3000'),
            },
          ],
        },
      },
      { id: `${id}-end`, lineageId: 'end', title: 'End', kind: 'end' },
    ],
    edges: [
      { id: `${id}-enter`, from: `${id}-start`, to: `${id}-check`, kind: 'normal' },
      { id: `${id}-exit`, from: `${id}-check`, to: `${id}-end`, kind: 'normal' },
    ],
    routes: [{ id: `${id}-route`, steps: [{ edgeId: `${id}-enter` }, { edgeId: `${id}-exit` }] }],
  };
}

export function expenseProcessExample(cases = 600, share = '1'): ProcessContent {
  return {
    schemaVersion: 1,
    id: 'expense-process',
    money: { currency: 'JPY', minorScale: 0, rounding: 'half-even' },
    variants: [
      variant('as-is', 'As-Is', '12'),
      { ...variant('to-be', 'To-Be', '7'), derivedFrom: 'as-is' },
    ],
    comparisons: [
      {
        id: 'expense-comparison',
        baselineVariantId: 'as-is',
        candidateVariantId: 'to-be',
        mode: 'normalized',
        cohortId: 'expense-claims',
        inputs: {
          baseline: {
            periodKey: '2026-06',
            cohortId: 'expense-claims',
            totalCases: cases,
            counts: [{ routeId: 'as-is-route', cases }],
          },
          candidate: {
            periodKey: '2026-06',
            cohortId: 'expense-claims',
            totalCases: cases,
            counts: [{ routeId: 'to-be-route', cases }],
          },
          avoidance: {
            state: 'confirmed',
            hourlyRate: '3000',
            share,
            effectiveMonth: '2026-06',
            evidence: 'Synthetic staffing assumptions',
            condition: 'The specified share of casual staffing hours is avoidable.',
          },
          additionalOperatingCost: observed('0'),
          initialInvestment: observed('600000'),
        },
      },
    ],
    retiredIds: [],
  };
}
