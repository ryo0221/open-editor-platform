# AI自律設計デモ 検証記録

設計は [設計記録の共通仕様と設計実行の設計](../../autonomous-design/execution-design.md)。段ごとに、確かめた範囲と確かめていない範囲を書く。

## B1 設計記録の型・検証・判定・合成例（#303）

2026-12-24 JST。基準 main `57f662ced0168190d8248761f6e468279019b107`。

### 入れたもの

- `packages/simulation-core/src/design-record.ts`: 型、`judgingItems`・`judgingHash`・`requirementHash`・`conditionsHash`、要求の変更と確認、判定（`judgeDesignMeasures`・`designEvaluation`）、
  使った評価回数、読み込み `parseDesignRecord`。
- `packages/simulation-core/src/design-adoption.ts`: `ResolvedDesignInputs`、`evaluationHistory`、`verifiedDesignEvaluation`、`adoptableGeneration`、`recommendDesign`、
  `toOptimizationStudy`・`studyPointIndex`、`adoptionBasis`、`prepareDesignAdoption`。
- `packages/simulation-core/src/design-record-fixture.ts`: 合成例 `designRecordFixtures` と `createDesignRecordArtifact`。
- 既存の `optimization.ts` は、内部関数 `verified` を `verifiedOptimizationRun` として公開しただけで、動作は変えていない。

### まだ入れていないもの

- 記録の遷移（`nextDesignWork`・`beginDesignAttempt`・`finishDesignAttempt`）は B4、提案の検証と停止の判定は B5。
- 要求と解析版の突き合わせ（材料の密度、収束指標、荷重と面の対応）は B2 の確認で行う。B1 の読み込みは記録の中の整合だけを確かめる。
- 合成例は既存の平板の上に置いた。ブラケットのフィクスチャは B3。
- 画面は無い。実カーネル・実解法での確認は B3・B4 で行う。`designRecordFixtures({ solved: true })` の実行記録は作り物で、解析の証拠ではない。

### 結果

| 確認                                                            | 結果                                  |
| --------------------------------------------------------------- | ------------------------------------- |
| `vitest run packages/simulation-core/src/design-record.test.ts` | PASS（21件）                          |
| `vitest run packages/simulation-core/src/optimization.test.ts`  | PASS（6件。公開名の変更の影響なし）   |
| `npm run typecheck`                                             | PASS                                  |
| `eslint packages/simulation-core/src/`                          | PASS                                  |
| `npm run check:files`・`npm run check:areas`                    | PASS                                  |
| 全体の単体試験・全E2E・build                                    | NOT RUN（PRごとには流さない取り決め） |

試験が検査を実際に見ていることは、検査を1つずつ外して確かめた（13件のうち12件で試験が落ちる。残る1件は `adoptableGeneration` の合成の拒否で、
同じ拒否を `designEvaluationIssue` も行うため結果が変わらない）。
