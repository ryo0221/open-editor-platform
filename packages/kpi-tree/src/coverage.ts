import type { KpiContent, KpiCoverage } from '@editor-platform/kpi-tree-core';

export interface CoverageOption {
  key: string;
  full: boolean;
  label: string;
}

function describesWhole(coverage: KpiCoverage, leaves: string[]) {
  const covered = new Set(coverage.leafIds);
  return covered.size === leaves.length && leaves.every((leaf) => covered.has(leaf));
}

export function kpiCoverageByPopulation(
  content: Pick<KpiContent, 'populations' | 'coverages'>,
  selected: ReadonlyMap<string, string>,
) {
  const byPopulation = new Map<string, CoverageOption[]>();
  for (const population of content.populations) byPopulation.set(population.id, []);
  const leaves = new Map(content.populations.map(({ id, leafIds }) => [id, leafIds]));
  for (const coverage of content.coverages) {
    const population = leaves.get(coverage.populationId);
    if (!population) continue;
    const full = describesWhole(coverage, population);
    const name = full && coverage.key === 'company' ? '全社' : coverage.key;
    const group = full ? '全体' : '部分集計';
    byPopulation.get(coverage.populationId)!.push({
      key: coverage.key,
      full,
      label: `${name}（${group}）`,
    });
  }
  return new Map(
    [...byPopulation].map(([id, choices]) => {
      const options = choices.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
      const full = options.filter((option) => option.full);
      const selectedKey = selected.get(id);
      return [
        id,
        {
          options,
          selected:
            selectedKey === undefined
              ? full.length === 1
                ? full[0]
                : undefined
              : options.find(({ key }) => key === selectedKey),
        },
      ];
    }),
  );
}
