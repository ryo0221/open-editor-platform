# 固定した両 core で fixture を再検証する

対象は [fixture](enterprise-fixture.json) と [確認版](README.md)。同じ一時ディレクトリに #123 と #122 の固定 head からそれぞれ `packages/business-process-core` と `packages/business-finance-core` を配置する。`artifact-core`／`editor-core`／`calculation-core` は確認版の main を使う。既存のパッケージと同じパスに配置し、可能なら各取得ファイルを Git blob hash で照合する。fixture を `docs/verification/enterprise-editors/enterprise-fixture.json` に置く。Node 24、Vitest 4.1.12 を利用できる環境で以下の2ファイルを一時ディレクトリ直下に置く。

`vitest.config.mjs`

```js
import { fileURLToPath } from "node:url";

const packages = ["artifact-core", "editor-core", "calculation-core"];
export default {
  resolve: {
    alias: Object.fromEntries(
      packages.map((name) => [
        "@editor-platform/" + name,
        fileURLToPath(
          new URL("./packages/" + name + "/src/index.ts", import.meta.url),
        ),
      ]),
    ),
  },
  test: { environment: "node" },
};
```

`enterprise-fixture.test.ts`

```ts
import { describe, expect, it } from "vitest";
import fixture from "./docs/verification/enterprise-editors/enterprise-fixture.json";
import {
  expenseProcessExample,
  prepareProcessComparison,
  readProcessMetric,
} from "./packages/business-process-core/src/index";
import { evaluateInvestment } from "./packages/business-finance-core/src/index";

describe("expense comparison feeding Finance investment arithmetic", () => {
  it.each(fixture.cases)(
    "$id",
    async ({ claims, avoidance, operatingYen, expected }) => {
      const model = expenseProcessExample(claims, avoidance);
      model.comparisons[0].inputs.additionalOperatingCost = {
        state: "observed",
        decimal: operatingYen,
      };
      const { comparisonId, caseSet, periodKey, horizonMonths } =
        fixture.process;
      expect(model.comparisons[0].cohortId).toBe(caseSet);
      const saved = JSON.parse(
        JSON.stringify(await prepareProcessComparison(model, comparisonId)),
      );
      const target = { comparisonId, periodKey };
      const hours = await readProcessMetric(saved, {
        ...target,
        metricId: "saved-labor-hours",
      });
      const gross = await readProcessMetric(saved, {
        ...target,
        metricId: "avoidable-labor-cost",
      });
      const cost = await readProcessMetric(saved, {
        ...target,
        metricId: "incremental-operating-cost",
      });
      const investment = await readProcessMetric(saved, {
        ...target,
        metricId: "one-off-investment",
      });

      expect(hours).toMatchObject({
        decimal: expected.savedHumanHours,
        unit: "person-hour",
        state: "observed",
      });
      expect(gross).toMatchObject({
        decimal: expected.grossYen,
        unit: "currency:JPY:0",
        state: "estimated",
      });
      expect(cost).toMatchObject({
        decimal: operatingYen,
        unit: "currency:JPY:0",
      });
      expect(investment).toMatchObject({
        decimal: fixture.process.initialInvestmentYen,
        unit: "currency:JPY:0",
      });
      for (const metric of [hours, gross, cost, investment]) {
        expect(metric.basisHash).toBe(saved.basisHash);
      }
      await expect(
        readProcessMetric(saved, {
          ...target,
          periodKey: "2026-07",
          metricId: gross.metricId,
        }),
      ).rejects.toThrow("missing-metric-target");

      // Supply declared constant forecast inputs for arithmetic only.
      // The production typed forecast conversion is a separate implementation.
      expect(
        evaluateInvestment(
          investment.decimal,
          Array.from({ length: horizonMonths }, () => ({
            savings: gross.decimal,
            operatingCost: cost.decimal,
          })),
        ),
      ).toMatchObject({
        roiPercent: expected.roiPercent,
        paybackMonths: expected.paybackMonth,
      });
    },
  );
});
```

一時ディレクトリで利用可能な `vitest` を実行する。

```sh
vitest run packages/business-process-core packages/business-finance-core packages/calculation-core enterprise-fixture.test.ts
```

この試験の境界は固定比較の JSON 往復から選択した純粋 core の算術まで。結合後は両パッケージを含む正式 workspace lock を使い、共有 fixture を読む tracked test を追加する。型付き binding、明示的な予測変換、費目重複、依存辺、権限、実績と予測の境界を統合経路で検査する。
