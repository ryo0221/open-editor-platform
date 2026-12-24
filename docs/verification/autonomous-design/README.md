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
| `vitest run packages/simulation-core/src/design-record.test.ts` | PASS（25件）                          |
| `vitest run packages/simulation-core/src/optimization.test.ts`  | PASS（6件。公開名の変更の影響なし）   |
| `npm run typecheck`                                             | PASS                                  |
| `eslint packages/simulation-core/src/`                          | PASS                                  |
| `npm run check:files`・`npm run check:areas`                    | PASS                                  |
| `test:e2e:affected`（11 spec）                                  | 下記                                  |
| 全体の単体試験・全E2E・build                                    | NOT RUN（PRごとには流さない取り決め） |

関わるE2E（`node scripts/e2e/affected.mjs --run`、Chromium、デスクトップ幅とモバイル幅）:

- 10 spec は PASS（150件）。うち `native-domain-collaboration.spec.ts` の cad・simulation・construction の3件は、CADカーネルを取得していない状態で落ち（種類の選択肢が出ない）、
  `npm run cad:kernel:fetch` の後にその3件だけ再実行して通った。
- `simulation-playground.spec.ts` はCADカーネルが無いと62件が skip になる。カーネルを入れて流し直したところ、この環境では2件 PASS、1件（VS9b、シールの計測）が5分の時間切れで FAIL、
  残りは NOT RUN で打ち切った。今回の変更は公開関数の追加だけで、Playground からはまだ呼んでいない。
- VS9b は、同じ環境・同じカーネル（`cad-kernel-443e3d7b6a1c`）で、PR（`a4688c5`）と基準 main（`57f662c`）をそれぞれ単独で実行した
  （`playwright test tests/e2e/simulation-playground.spec.ts --project=desktop -g "VS9b"`）。どちらも同じ箇所（954行、「Run study」のボタンが無効のまま）で5分の時間切れになった。
  main でも同じ結果なので、この失敗は今回の変更によるものではない。この環境でボタンが有効にならない理由は調べていない。

Codex のレビュー（`71f79ed`）の3件を反映した: 検証済みの実行記録に失敗した検査・欠けた検査・理由があれば読み込みで拒否する。保護参照は面の `CadTopologyRef` の形を全部確かめる。
世代がある記録では設計変数の構成と順序を変えられない（`design-variables-fixed`）。

Codex のレビュー（`88a8bec`）の1件を反映した: 候補の解析は基準の解析の写しなので、要求の材料・荷重・拘束が基準の解析版と合わないとき（`designConditionsIssue`）は、
実行記録を要求の証拠として扱わない。推薦・採用・Studyへの写しは `conditions` で拒否する。

レビュー（`88a8bec`）の P1 を反映した: 条件の照合を候補生成（`designCandidate`）に入れ、解析に出す前と推薦・採用の前で同じものを使う。
要求を 500 N から 600 N に変えると、解析版が 500 N のままでは候補が作られず、推薦も採用もできない。解析版を 600 N に揃えて解き直した評価だけが現在の評価になる（試験あり）。

Codex のレビュー（`8a00fc3`）の2件を反映した: 保護参照の面が解決できていない形状を「成立」とした記録は読み込みで拒否し、要求の保護参照が全て解決済みでない世代は推薦・採用の対象外（`faces`）。
対象Studyの収束指標に最大変位と最大ミーゼス応力の両方が無い基準は、制約が変位だけでも `conditions` で対象外。

試験が検査を実際に見ていることは、検査を1つずつ外して確かめた（13件のうち12件で試験が落ちる。残る1件は `adoptableGeneration` の合成の拒否で、
同じ拒否を `designEvaluationIssue` も行うため結果が変わらない）。
