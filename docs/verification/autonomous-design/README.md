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

## B3: ブラケットの生成と形状検査（#305）

対象: `packages/simulation-core/src/design-bracket-cad.ts`（`lBracketCad`）、`packages/simulation-core/src/design-bracket-fixture.ts`（`bracketDesignFixture`）、
`packages/simulation-core/src/design-geometry.ts`（`inspectDesignGeometry`）、`ProtectedRef.expect.areaMm2` の追加。

- 保護するもの: 取付面（面積 60 × 40 − 穴2つ）、穴1・穴2（直径 7 mm、中心 (45, 10)・(45, 30)）、荷重面（立ち板の上面）。
- 設計変数: 板厚 `t` 3〜10 mm、リブ厚 `rib` 2〜10 mm、隅R `r` 1〜8 mm（単位は mm のみ。範囲外は `optimization-range`、mm 以外は読み込みで拒否）。
- 材料は A6061-T6 相当の合成試験値（68,900 MPa、0.33、2,700 kg/m³、降伏 275 MPa）。実材の保証値ではない。

実カーネル（`cad-kernel-443e3d7b6a1c`）での結果（`packages/simulation/src/design-bracket.kernel.test.ts`）:

| 案（t, rib, r）mm | 結果 | 体積 mm³（カーネル） | 質量 g（体積 × 2,700 kg/m³） |
| ----------------- | ---- | -------------------- | ---------------------------- |
| 4, 3, 2（初期）   | 成立 | 17,621.4             | 47.58                        |
| 3, 2, 1（最小）   | 成立 | 13,242.2             | 35.75                        |
| 6.5, 6, 4.5       | 成立 | 手計算と一致         | 体積から計算                 |
| 10, 10, 8（最大） | 成立 | 42,767.3             | 115.47                       |
| 3, 10, 8          | 成立 | 手計算と一致         | 体積から計算                 |
| 10, 2, 1          | 成立 | 手計算と一致         | 体積から計算                 |

6案とも、閉じた単一の立体で、体積は手計算（底板＋立ち板＋リブの三角柱＋隅Rの埋め分−穴2つ）と6桁で一致し、
保護する4面は保存（JSON に書いて読み直し）の後の再評価でも同じ位置・同じ面積の面へ一意に解決した。

| 反例                                                 | 理由コード                        | 解決できない保護面 |
| ---------------------------------------------------- | --------------------------------- | ------------------ |
| 穴をリブの下へ動かす（`holeX: 20, holeY: [17, 30]`） | `protected-changed`、`hole-moved` | 穴1、穴2           |
| 取付面を横切る溝（`slot: true`）                     | `face-ambiguous`                  | 取付面             |
| 隅R 45 mm（範囲の外。穴に掛かる）                    | 不成立（穴1を含む）               | 穴1 ほか           |

不成立の候補は体積を持たず（`volumeMm3: null`）、質量を計算しない。`geometry.status: 'rejected'` の世代を解析に出さないことは、実行（#306）で確かめる。

### 結果

| 確認                                                                             | 結果                                    |
| -------------------------------------------------------------------------------- | --------------------------------------- |
| `vitest run packages/simulation-core/src/design-geometry.test.ts`                | PASS（7件）                             |
| `vitest run packages/simulation-core/src/design-record.test.ts`                  | PASS（25件）                            |
| `vitest run packages/simulation/src/design-bracket.kernel.test.ts`（実カーネル） | PASS（2件）                             |
| `npm run typecheck`                                                              | PASS                                    |
| `eslint`（変更したファイル）                                                     | PASS                                    |
| `npm run check:files`・`npm run check:areas`                                     | PASS                                    |
| 解析での確認（初期案が未達、範囲内に適合案がある）                               | NOT RUN（メッシャーと解法が要る。#306） |
| 全体の単体試験・全E2E・build                                                     | NOT RUN（PRごとには流さない取り決め）   |

画面の変更は無い。

Codex のレビュー（`52eaaee`）の1件を反映した: 穴の縁2本が、それぞれ別の、縁の先へ続く面に開いていることを確かめる。
途中で止まる穴（底が円板1枚の面になる）は `protected-changed` で不成立にする（試験あり）。

Codex のレビュー（`6048851`）の1件を反映した: 文書の指定するカーネル版が無いときの代替版による評価（`reference: true`、表示専用）は、
形状の根拠にしない。`kernel-failed` で不成立にし、体積もカーネル版も記録しない（試験あり）。

## B2: 要求の抽出と確認（#304）

対象: `packages/simulation-core/src/design-requirement.ts`（下書き、検査、単位換算、規則の抽出器）、
`apps/playground/src/simulation/design-requirement.ts`・`design-requirement-panel.tsx`（保持と「設計要求」パネル）、`StoredArtifact.designRecord`。

- 例文（取付面を固定、荷重面に +x 方向 500 N、最大変位 0.5 mm 以下、降伏安全率 3 以上、軽量化、A6061-T6）から、目的・制約2件・荷重・取付を読み、原文の該当箇所を示す。
  材種の名前だけでは物性値を補わないので、ヤング率・ポアソン比・密度・降伏強さ・強度の出典は「不足」になり、埋めるまで確認できない。
- 換算: `0.5 kN`→500 N、`0.05 cm`・`500 µm`→0.5 mm、`0.275 GPa`・`275 N/mm²`→275 MPa、`2.7 g/cm³`→2,700 kg/m³。
  `kgf`・`kg`（荷重）・`lbf`・`in`・`psi`・単位なし・「約」「程度」・安全率の「未満」は換算せず「曖昧」。値を手で入れると解消する。
- 不足・矛盾: 目的、制約、荷重の大きさ・向き・面、取付面、材料の各値、設計変数（範囲が成り立たない、初期値が範囲外、寸法がCADに無い）、同じ項目に2つの値、
  解析版と違う荷重・拘束・材料。1件でもあれば確認できず、未確認の記録は実行の入口（`confirmDesignRequirement`、`isDesignRequirementConfirmed`）で拒否される。
- 抽出器の出力: 未知のキー、型違い、数値でない値、原文の外の位置は全体を拒否して手入力に切り替える。原文に無い数値（500 N を 600 と返す）は「矛盾」にして値を捨てる。
- 画面: 右側のパネルを「解析」「設計」のタブに分けた（`SimulationSurface` の `designPanel`、Playground の `design-tabs.tsx`）。「解析」の中身と既定の表示は変えていない。E2E で、既定では設計要求が隠れていること、「設計」で解析側の欄が隠れること、行き来しても入力が残ることを確かめる。
- AI の抽出器はまだ無い（U1 の経路は #307）。この段で使えるのは規則の抽出器だけで、画面にも「規則（AIを使わない）」と出る。
- 設計記録は解析の書き出しに含まれるが、読み込みではまだ引き継がない（#310 の受け入れPRで足す）。
- 穴の保護（`hole-1`・`hole-2`）を画面から足す手段はまだ無い。画面で作った記録が保護するのは荷重面と取付面で、穴は `bracketDesignFixture()` の記録だけが持つ。#306 で扱う。

### 結果

| 確認                                                                                       | 結果                                  |
| ------------------------------------------------------------------------------------------ | ------------------------------------- |
| `vitest run packages/simulation-core/src/design-requirement.test.ts`                       | PASS（21件）                          |
| `vitest run apps/playground/src/simulation/design-requirement.test.ts`                     | PASS（5件）                           |
| `vitest run packages/simulation-core/src/design-record.test.ts`・`design-geometry.test.ts` | PASS（25件・7件）                     |
| `npm run typecheck`、`eslint`（変更ファイル）、`check:files`、`check:areas`                | PASS                                  |
| E2E `simulation-playground.spec.ts -g "#304"`（実カーネル、デスクトップ）                  | PASS（1件）                           |
| `test:e2e:affected`                                                                        | 下記                                  |
| 実AIでの抽出                                                                               | NOT RUN（AI の抽出器は #307）         |
| 全体の単体試験・全E2E・build                                                               | NOT RUN（PRごとには流さない取り決め） |

E2E（#304）は、ブラケットのCADと解析を読み込み、要求文の読み取り、原文との対比（該当箇所の強調）、不足の表示、合成試験値での補完、
解析版と違う荷重（600 N）の矛盾表示、設計変数の成り立たない範囲の拒否、確認して保存、再読込後の復元、編集で確認が外れること（保存済みの記録でも）、
再確認で第2版になることを通す。同じ試験の最後に幅 390 px にして、4つの欄が縦1列に並び横にはみ出さないことを確かめる。
この spec は `mobile` プロジェクトの対象外（`*mobile.spec.ts` だけが対象）なので、モバイル幅は画面幅の切り替えで確かめた。画面写真はデスクトップ幅と 390 px 幅を目で確認した。

`test:e2e:affected` のうち `simulation-playground.spec.ts` 以外の 10 spec は、タブに分ける前の木（`2e25690`）で実カーネルありで流し、149 件 PASS、1 件 FAIL
（`editor-collaboration.spec.ts` の R5-02 design。単独の再実行で PASS。今回の変更と関係のない画面）だった。

タブに分けた後（`ec2b65c`）は、`simulation-playground.spec.ts` の全体をデスクトップで、実カーネルと実メッシャ（`FEM_MESHER_DIST`）ありで流した。
32 件 PASS、29 件 skip、2 件 FAIL。FAIL の 2 件（FE70 と FE90）は「Run on Reference Host」のボタンを待つ箇所で、計算用 Host がこの環境に無いためで、
右側のパネルの変更とは関係しない。既存の最適化の試験と VS9b は PASS した（VS9b が以前この環境で時間切れになったのは、メッシャを置いていなかったため）。
設計履歴の E2E（デスクトップとモバイル）は、タブを開く操作に直して PASS。Codex の指摘を直した後（このコミット）は、#304 と設計履歴の E2E 3 件と関わる単体試験だけを流し直した。

Codex の指摘で直したこと（回帰試験は `design-requirement.test.ts` の「what the review of #304 found」）:

- 原文が曖昧・矛盾とした材料値に、前に入れた値を引き継がない。
- 制約・荷重・取付を消すと、未確定の一覧の番号も付け替える（`removeDraftItem`）。
- 保存済みの荷重ベクトルと制約の ID は、下書きを経ても変わらない（`[100, 200, 300]` N がそのまま戻る）。
- 材料値が原文に2回あって違えば「矛盾」。「程度」「約」や範囲（`3〜4`）は「曖昧」。
- 1文に荷重が2つあるとき、向きはそれぞれの値のすぐ前か後ろの語から読む。どちらの荷重のものか決まらない向きは読まない。
- 抽出器が返した単位が原文のその箇所に無ければ「矛盾」（`275 MPa` を `GPa` と返す、`0.5 kN` を `N` と返す）。
- 抽出器が位置を示さない数値は受け取らない。材料値と荷重の「以下」「未満」「以上」は1つの値ではないので「曖昧」。
- 版を作る非同期の処理の後、書き込みの直前に編集権限を確かめ直す。
- 「設計」の中で選んでいない部分は隠す（`hidden` が grid の指定に負けていた）。

Ryo のレビュー（`ec2b65c`）で直したこと。直した後は、関わる単体試験（最終 26 件）と、#304 と設計履歴の E2E 3 件（実カーネル）だけを流し直して PASS:

- P1: 「取付面を固定せず」が固定として確認できた。取付は根拠の節を `span` に持ち、節が否定・解除・条件付きなら種類を未確定にして確認を止める。
  AI が同じ節や「固定」の語だけを `span` にして `fixed` と返しても、同じ照合で止まる（位置を示さない取付、固定の語が無い節も止まる）。
- P2: 「0.5 mm未満」「安全率3超」が「以下」「以上」になった。境界を含まない比較は未確定にして値を空にし、入れ直しを求める。
  `span` が数値だけでも、直後の「未満」を読んで止める。
- 原文照合を `parseRequirementDraft` に集め、短い `span` の周囲（「約」、単位、比較の語）と、荷重・取付の文にある面の語・向きを確かめる。
- 下書き: 再読込の引き継ぎを `mergeExtractedDraft` に移した。取付の削除で未確定の番号を付け替えること、読み直し、編集なしの再確認で
  要求（制約の ID、荷重ベクトル）が同じに戻ることを試験した。
- 保存: Host の `saveDesignRecord` 1か所にし、版を作った後・書き込みの直前に編集権限と対象の記録を確かめ直す（要求と設計実行の両方が使う）。
  途中で読み取り専用になった、記録が入れ替わった、記録が無くなった、の3つで書き込まないことを試験した。
- タブ: 「解析／設計」と「設計」の中の切り替えを、共通の部品（`packages/simulation/src/tabs.tsx`）にした。選んでいない部分は `hidden` と `inert` で、
  E2E でスクリプトからもフォーカスが入らないことと、タブが矢印キー・Home で動きタブ移動の止まりが1つであることを確かめた。

その後の Codex の指摘 3 件（単体試験だけ流し直した。画面の変更は無い）:

- 「固定する。…固定しない。」と同じ面に食い違う記述があると、先の1件だけ残って確認できた。面ごとに1件にまとめるのは照合の後にし、食い違えば未確定を残す。
- `1e1` の `1` だけのように、数値の途中で切れた `span` は受け取らない。
- ポアソン比は解析と記録と同じ `-1 < ν < 0.5` を受け付ける（0 や負の値で確認できなかった）。
- 保存済みの設計変数と保護面は、保存した順のまま開き直す（CAD の寸法順や役割順に並べ替えると、世代のある記録が「構成が違う」となり、判定条件のハッシュも動いた）。
- 規則の抽出器は指数表記（`1e3 N`、`1e1`）を数値全体として読み、数値の途中から始まる `span` は受け取らない。
- 要求の入力中に解析の版を保存しても、入力は消えない（版の ID をパネルのキーから外した。#304 の E2E で確認）。

## B4: 連続実行（#306）

対象: `packages/simulation-core/src/design-run.ts`（記録の遷移）、`packages/simulation/src/design-candidate.ts`（1候補の評価）、
`apps/playground/src/simulation/design-runner.ts`（実行の順序づけ、中止、時間と回数の上限、再開・再評価）、`design-run-panel.tsx`（「設計実行」タブ）。

### 実カーネル・実メッシャ・実解法での結果

`apps/playground/src/simulation/design-runner.kernel.test.ts`（カーネル `cad-kernel-443e3d7b6a1c`、メッシャ `fem-mesher-4cad8e8476e3`、約 2 分）。
例題の3世代（板厚・リブ厚・隅R）を実行の本体に通した。

| 世代 | 値 (mm)  | 結果                                                                                                 |
| ---- | -------- | ---------------------------------------------------------------------------------------------------- |
| G0   | 4, 3, 2  | 評価済み・検証済み（2段、10,365 と 15,882 節点）。変位 0.3259 mm、応力 271.6 MPa、安全率 1.01 で未達 |
| G1   | 4, 10, 2 | 解析不成立（`mesh-quality`）。値は記録しない                                                         |
| G2   | 6, 5, 3  | 解析不成立（`mesh-quality`）。値は記録しない                                                         |

- G0 の変位と応力は、同じCAD・同じ条件を手で `runStudy` に通した結果と一致する。2段の差は変位 0.43%、応力 1.47%（許容 2%）。
- G1・G2 は推奨にも採用にもならず（`recommendDesign` は「適合なし」）、基準CADのハッシュは実行の前後で変わらない。やることが残っていない依頼は何も評価しない。

### レビューで直したこと

Ryo のレビュー（`ed11009`）と Codex の指摘。直した後は、関わる単体試験（`design-run.test.ts` 8件、`design-runner.test.ts` 13件）、実カーネルの試験、
E2E 4件（#306、#304、設計履歴の C2・C3。デスクトップ）を流し直して PASS。`test:e2e:affected` 全体は `ed11009` で流した結果（187 件 PASS、29 件 skip、4 件 FAIL）で、
FAIL は計算用 Host が無い FE70・FE90 と、統合ブランチ側で開き方が古かった設計履歴の C4（デスクトップとモバイル。PR 321 で修正）。

- P1: 採用の判定が使う体積を、検証される記録そのものから読んでいた。Host のカーネルが測った体積を、候補CADのハッシュとカーネルのビルドに結び付けて
  記録の外（`designVolumes`）に持つ。体積と質量を半分に書き換えた記録は `volume` で拒否し、再読込の直後は測るまで `volume-unverified` で採用できない。
  再読込後は `reinspectDesignVolumes` がカーネルで測り直す（実カーネルの試験で確認）。記録が名指すビルドと違うビルドで測った体積は使わない。
- P2: 形状検査に通った世代を Worker が作り直せなかったとき、`geometry-rejected` にして保存に失敗し、`started` が残った。
  解析失敗（`solve-failed`、理由 `candidate-geometry`）として保存し、次の候補へ進む。保存・読み直し・継続を試験した。変換は `designThrownOutcome` の1か所。
- 収束の変化率を、解析の判定と同じ計算（大きい方の値で割る）にそろえた（`convergenceChange`）。
- 形状を調べている間に記録が変わっていたら、世代を書き込まない。候補の解析は、画面で選んだ study ではなく記録の study で行う。
- 世代を作った後に解析を編集していたら（候補を基準から作れない）、評価の枠を使う前に実行を断る（理由 `base`）。

### 未解決: 適合する候補をまだ実解法で示せていない

初期案以外の候補は、メッシュに品質の限界を下回る要素が1つでも出ると解析が止まる。メッシュの寸法・最小寸法・成長率・段数と、小さい穴を無視する前処理の組み合わせを
約 40 通り試したが、候補の 3〜6 割が止まり、設計変数の範囲全体で通る設定は見つかっていない。細かくすると3万節点の上限を超える。
`[6, 5, 3]` は粗い段だけなら変位 0.099 mm、応力 約 91 MPa（安全率 約 3.0）と出るが、段によって 88〜108 MPa と動き、検証済みにはなっていない。
したがって「範囲内に適合案がある」（§4.1）は未確認で、#310 の前に例題かメッシュの扱いを直す必要がある。実行の機構は、止まった候補を止まったまま記録する。

#310 での扱い: 安全率 3 の要求はそのままでは示せないので、統合デモは安全率 2 の例題にした（下の「#310」）。安全率 3 でメッシュ品質の検査に止まることは既知の制限として残る。

## B5: AIによる寸法変更の提案と再設計（#307）

設計は [execution-design.md](../../autonomous-design/execution-design.md) §6。統合ブランチ `feat/autonomous-design` 向けの段階 PR。

### 入れたもの

- `packages/simulation-core/src/design-proposal.ts`: 提案器の口（`DesignProposer`、`proposerInput`）、提案の検証（`validateProposal`）、拒否の記録、停止の理由（`designStopReason`、`stopDesignRun`）、規則の提案器、記録再生の提案器。
- `apps/playground/src/simulation/design-runner.ts`: 反復 `runDesignLoop`。評価 → 停止の判定 → 提案 → 検証 → 形状検査つきの世代追加、を理由が付くまで繰り返す。提案器の失敗や「提案なし」は `proposer-unavailable` で止まり、別の提案器に切り替えない。
- 「設計実行」タブ: 提案器の選択、「評価して提案を続ける」、世代の出所、提案の理由と寸法の変更、予測と実測、停止の理由、受け付けなかった提案の件数と理由。

### まだ入れていないもの

- AI の提案器の実体。Playground に AI を呼ぶ Host サービスが無いので、画面では「使えない」と示して実行できない。実 AI での確認は NOT RUN。
- 実解法で適合に至る反復。B4 の「未解決」と同じ理由で、ブラケットの改善案はメッシュ品質の検査で止まる。

### 結果（head はこの PR、基準は `feat/autonomous-design`）

| 確認                                                                                 | 結果                                                                                                                                                         |
| ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 単体 `design-proposal.test.ts`（9 件）、`design-runner.test.ts`（16 件）             | PASS                                                                                                                                                         |
| 実カーネル・実メッシャ・実解法 `design-runner.kernel.test.ts` の #307                | PASS。G0 は未達、範囲外の提案は拒否として記録、提案 [6, 5, 3] は G1（形状 ok）になり解法は `mesh-quality` で失敗、提案が尽きて `proposer-unavailable` で停止 |
| E2E `simulation-playground.spec.ts -g "#307"`（デスクトップ、390 px 幅の確認を含む） | PASS                                                                                                                                                         |
| 型検査、lint、整形、`check:files`、`check:areas`                                     | PASS                                                                                                                                                         |
| `e2e:affected`                                                                       | 下の PR コメントに記録                                                                                                                                       |
| 実 AI での提案                                                                       | NOT RUN（Host サービスなし）                                                                                                                                 |

## C: 設計世代の比較・履歴・採用（#308・#309）

設計は [comparison-history-design.md](../../autonomous-design/comparison-history-design.md)、使い方は
[利用ガイド](../../autonomous-design/comparison-history-guide.md)。統合ブランチ `feat/autonomous-design` 向けの段階 PR
（C1 #314、C2 #316、C3 #318、C4 #319、C5 #321・#322・#324・#326、C6 はこの記録の PR）。件数と結果は、各 PR の head で
流したときのもの。実行環境は開発用のクラウド環境（カーネル `cad-kernel-443e3d7b6a1c`、メッシャ `fem-mesher-4cad8e8476e3`、
ブラウザー内の解法、Chromium）。

### 入れたもの

| 段階 | 置き場                                                                                                                                                                                                                                  | 内容                                                                                       |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| C1   | `packages/simulation-core/src/design-history.ts`                                                                                                                                                                                        | 世代の状態、枝、系列、要求の線、2世代の比較、採用可否、再生、世代の CAD の再現             |
| C2   | `packages/simulation/src/design-chart.ts`・`design-compare.tsx`                                                                                                                                                                         | 世代の一覧、グラフ、比較元・比較先の選択                                                   |
| C3   | `packages/simulation/src/design-view.ts`・`design-compare-3d.tsx`、`apps/playground/src/simulation/design-view-source.ts`・`source-kernel.ts`                                                                                           | 2世代の 3D 比較（視点・縮尺・色の範囲・変形倍率の共有）、Host のカーネルでの形状の再現     |
| C4   | `packages/simulation/src/design-replay.tsx`                                                                                                                                                                                             | 履歴の再生、変更寸法と提案理由                                                             |
| C5   | `packages/simulation-core/src/design-decision.ts`、`packages/simulation/src/design-decision.tsx`、`apps/playground/src/simulation/design-decisions-host.ts`・`design-adoption-host.ts`・`design-fields.ts`・`design-history-stored.tsx` | 再評価・取消・却下、採用の確認、CAD の提案への受け渡し、保存後の採用の記録、解いた場の保持 |

### 設計との違い

- 系列（`metricSeries`）は条件ごとの組を返さず、1つの枝・1つの荷重条件を描き、ほかの条件の評価は別に数える。
- 3D の視点の共有は解析側の `viewport.tsx` に入れ、CAD の viewport は変えていない。
- 採用は2段になる。履歴の確認で「CADで確認して採用」を押すと CAD が開き、既存の「最適化候補」の「CADに採用」で適用する
  （CAD の適用は CAD の画面のカーネルが行うため）。適用直前の検査は、記録側の `confirmAdoption` と既存の提案の検査の両方。
- 適用済みで未記録の採用は、ページのメモリとブラウザーの保存領域にデータとして持つ（操作は入れない）。保存済みと扱う CAD の版と、
  記録済みと扱う設計記録は、保存が確定したものに限る（Codex の指摘による）。
- 世代の形状は、CAD 全体を作れたときだけ表示する（一部の形状要素が失敗した CAD の立体は出さない）。

### 結果

| 確認                                                                                                                                                                                       | 結果                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| 単体 `design-history`・`design-decision`（simulation-core）、`design-chart`・`design-view`（simulation）、`design-stand-in`・`design-decisions-host`・`design-adoption-host`（Playground） | PASS（7 ファイル、79 件）                                                                                           |
| E2E 合成例 `design-history-playground.spec.ts` と `-mobile`（C2 一覧とグラフ、C3 3D 比較、C4 再生、C5 再評価・取消・却下）                                                                 | PASS（デスクトップ 4 件、モバイル相当 4 件）。ブラウザーのエラーなし                                                |
| E2E 実解析 `simulation-playground.spec.ts -g "#309"` 再評価・取消・却下・再読込                                                                                                            | PASS                                                                                                                |
| E2E 実解析 `simulation-playground.spec.ts -g "#309"` 採用・Undo・未保存の表示・再読込・保存後の記録                                                                                        | PASS                                                                                                                |
| E2E 実解析 `-g "#308"` 取り込んだ立体を含む CAD での実行と、再読込後の形状の再現                                                                                                           | PASS。Host が履歴へ実体を渡さないように変えると FAIL になることも確認                                               |
| lint、型検査、整形、`check:files`、`check:areas`、build                                                                                                                                    | PASS（各 PR）                                                                                                       |
| `e2e:affected`                                                                                                                                                                             | 各 PR のコメントに記録。FAIL は FE70（R3g-2）と FE90（R3i-5）だけで、この環境に CalculiX が無いため（基準でも同じ） |
| `cad-playground.spec.ts`（#324 で CAD の Host を3行変えたため選ばれた）                                                                                                                    | NOT RUN（全体で約2時間。夜間の定期試験に任せた）                                                                    |
| `test:tooling`                                                                                                                                                                             | NOT RUN（この環境では基準でも同じ 6 件が落ちる）                                                                    |
| 実機・実 OS のモバイル、性能の受け入れ                                                                                                                                                     | NOT RUN                                                                                                             |

### 実解析で採用まで通した例

ブラケットの例題で、要求の安全率を 2 にすると、初期案 4 / 3 / 2（板厚・リブ厚・隅R、mm）は安全率 約 1.0 で未達、手で足した
6 / 4 / 2 は検証済みの run で安全率 約 2.4、変位 約 0.11 mm の適合になる。採用の E2E はこの2世代を使う。同じ条件で 5 / 3 / 2、
4 / 4 / 2、5 / 5 / 3、8 / 6 / 4 は `mesh-quality` で解析不成立、4 / 3 / 3 は収束（応力の変化 3.59%、許容 2%）で保留だった。
例題の要求（安全率 3）で適合する候補は、B4 の「未解決」のとおり、まだ示せていない。

### 設計書の C5 の試験項目と、確かめた段

| 項目                                                   | 確かめた段                                                                                               |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| 確認後の採用、Undo、Undo 後の再採用、保存後の再読込    | E2E（実解析）                                                                                            |
| 却下で CAD 不変                                        | E2E（実解析・合成例）                                                                                    |
| 未達の採用拒否、合成の採用拒否                         | E2E（未達は実解析、合成は合成例）                                                                        |
| 保留の採用拒否、範囲外、要求の未確認                   | 単体（`design-decision`・`design-history`）。E2E は NOT RUN                                              |
| 確認中に評価が変わった例・下書きが変わった例の拒否     | 単体（`confirmAdoption`、`designAdoptionProposal` の適用直前の検査）。E2E は NOT RUN                     |
| 基準版変更時の拒否、無関係な手編集で不可・Undo で可    | 単体（`decisionGates`、`adoptionCheck`）。E2E は NOT RUN                                                 |
| 保存失敗時に採用を記録しない                           | 単体（`settleAdoption`、`writeAdoption`）。E2E は NOT RUN                                                |
| 保存済み2世代間の Undo・Redo と適用中の表示            | 単体（`appliedGeneration`、保存済みの版からの再採用）。E2E は NOT RUN（実解析で適合する世代が1つのため） |
| 初回取消は判定なし、条件変更後の取消は失効、表示の区別 | 単体（`generationState`）。E2E は「評価あり（再評価は取消）」の表示まで                                  |
| 遅れて届いた形状・場の破棄                             | 単体（`design-view`）                                                                                    |

### レビューで直したこと

- #314（Ryo）: 要求の線が最初の制約だけを見ていた。最も厳しい制約を描く（C2 で修正）。
- #318（Ryo・Codex）: 記録を読み直したときに古い形状と新しい値が混ざった。表示の依頼に出どころの同一性を持たせ、古い答えを捨てる。
  解析の形状と世代の形状は同じ `source-kernel.ts` を通す。
- #321（Ryo・Codex）: 確認に出す「変更前」の寸法を CAD の下書きから読む。手で世代を選ぶか確認を開くと再生を止める。
  画面・押下・適用直前の検査を `confirmAdoption` の1つにまとめる。
- #324（Codex）: 適用済みの採用を再読込後も覚える。保存が確定した版・記録だけを保存済み・記録済みと扱う。記録の保存失敗後にやり直す。

### #310 で足したこと（C の分）

Ryo の指示（#310 は PR 328 と連携し、デモを重ねて作らない）に沿って、統合デモ本体（例題・通し試験・E2E）は B の PR 328 に任せ、
C は次の 3 つを共通の仕組みとして足した。

- **65 世代以上の記録**（#316 のレビューの P2）: `historyPath` は長さで失敗しなくなり、失敗するのは親の欠落と循環だけ。
  描く範囲は `historyWindow` が決める。一覧・枝の選択・比較・再生は全世代で使え、グラフだけが比較先を含む 64 世代に限られ、
  その理由と範囲を画面に出す。長い枝の名前は両端と世代数で示し、横軸の世代名と欠測の語は混み合うと間引く。
- **設計記録の書き出し・再読込**: 「設計履歴」タブの「記録を書き出す（JSON）」「記録を読み込む（JSON）」。
  ファイルは記録とその SHA-256 を持つ（`design-record-file.ts`）。読み込みは `parseDesignRecord` の検査、ハッシュの照合、
  解析・解析ケース・CAD・基準の版の照合（`designRecordFileFits`）を通ったものだけを、Host の保存の入口（`saveDesignRecord`）で
  次の版として保存する。前の版は残る。読み取り専用、実行中、採用済み・未保存の世代がある間は読み込まない。
  読み込んだ評価はこの環境で解き直していないことを画面に出す。ファイルの中身はデータとして扱い、何も実行しない。
- **画面文言の表**: `packages/simulation/src/design-words.ts`。判定、出所、指標、評価の状態、実求解と合成、停止の理由、
  結果の理由、記録ファイルの拒否理由を 1 か所に置いた。履歴・比較・再生・3D はこの表を引く。
  同じ出所が「初期 / 初期形状 / 初期案」のようにパネルごとに違っていたのをそろえた。結果の理由は言葉と符号を並べて出す。
  B のパネル（設計要求・設計実行）の置き換えは PR 328 の後に行う。同じ package の以前の画面（英語）は対象にしていない。

| 確認                                                                                                                                      | 結果                                                                                       |
| ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| 単体（`design-history` 24、`design-record-file` 3、`design-chart` 13、`design-compare` 3 ほか、9 ファイル 90 件）                         | PASS                                                                                       |
| 型検査、lint、整形、`check:files`、`check:areas`                                                                                          | PASS                                                                                       |
| 画面での通し（ブラケット、実解法で G0 を評価 → 書き出し → 同じファイル → 値を変えたファイル → 66 世代の記録 → 再読込、1280 px と 390 px） | PASS（手元の一時的な試験。リポジトリには入れていない）                                     |
| 上の通しを E2E として残すこと                                                                                                             | NOT RUN（共有の `simulation-playground.spec.ts` を PR 328 が変更中のため、328 の後に足す） |
| `e2e:affected`                                                                                                                            | PR に書く                                                                                  |

### 残っていること

- 記録ファイルと 65 世代以上の記録の E2E（PR 328 の後）。B のパネルの文言の置き換え（同じく 328 の後）。
- 上の表で E2E を NOT RUN とした項目。実解析で適合する世代が複数できる例題になれば、2世代間の Undo・Redo を E2E にできる。
- 設計実行の表は質量を kg、履歴は g で出している。単位の表示をそろえるかは B と決める。

## #310: B・C 統合デモ（軽量ブラケット、実カーネル・実メッシャ・実解法）

対象: 確認済みの要求から、初期案 → 規則の提案 → 適合 → 停止 → 履歴での比較 → CAD への採用 → 保存後の記録までを、合成例を使わずに 1 本で通す。
統合ブランチ `feat/autonomous-design` 向けの段階 PR。

### 例題と入力条件

- 形状: `lBracketCad()`（底板 60 × 40 mm、壁の高さ 50 mm、取付穴 φ7 が (45, 10)・(45, 30)）。設計変数は板厚・リブ厚・隅R。
- 荷重と拘束: 取付面を固定、壁の上面に +x 方向 500 N。線形静解析、収束確認は 2 段（変位と応力、許容 2%）。メッシュ寸法 10 mm、最小 4 mm、成長率 2。
- 材料: A6061-T6 相当の合成試験値（ヤング率 68,900 MPa、ポアソン比 0.33、密度 2,700 kg/m³、降伏 275 MPa）。実材の保証値ではない。
- 要求（`bracketDesignFixture('demo')`）: 最大変位 0.5 mm 以下、**降伏安全率 2 以上**、質量最小。範囲は板厚 3〜11、リブ厚 2〜6、隅R 1〜3 mm。上限は 8 世代・評価 16 回・1 評価 300 秒。
- 提案器: 規則（AI を使わない）。初期案が未達なら各変数を範囲の 25% 増やし、適合したら軽くする向きに動かす。

### 結果（`design-runner.kernel.test.ts` の #310、約 2 分半）

| 世代 | 出所       | 板厚 / リブ厚 / 隅R (mm) | 状態と判定                                         | 質量 (kg) | 変位 (mm) | 応力 (MPa) | 安全率 |
| ---- | ---------- | ------------------------ | -------------------------------------------------- | --------- | --------- | ---------- | ------ |
| G0   | 初期案     | 4 / 3 / 2                | 評価済み・検証済み、未達                           | 0.0476    | 0.3259    | 271.6      | 1.01   |
| G1   | 規則の提案 | 6 / 4 / 2.5              | 評価済み・検証済み、適合                           | 0.0697    | 0.1080    | 113.0      | 2.43   |
| G2   | 規則の提案 | 5.53 / 3.765 / 2.382     | 解析失敗（`mesh-quality`）。値は記録しない         | —         | —         | —          | —      |
| G3   | 規則の提案 | 5.765 / 3.882 / 2.441    | 解析失敗（`mesh-quality`）。値は記録しない         | —         | —         | —          | —      |
| G4   | 手入力     | 6 / 5 / 2                | 保留（2 段で応力が 10.17% 変わり、許容 2% を超過） | —         | —         | —          | —      |

- 反復は G0〜G3 を評価し、`no-improvement`（2 世代続けて改善なし）で止まる。理由は記録に残る。拒否した提案は 0 件。
- 推奨は G1。採用できるのは G1 だけで、未達の G0 と保留の G4 は採用できない。
- 全ての評価は `provenance: solved`（実求解）。合成例の再生は、この流れのどこにも入らない。画面は世代ごとに「実求解」「合成」を表示し、合成例には「合成例です」の注記が出る（C の E2E）。E2E では保存された記録の JSON と、履歴の表の質量・変位・安全率の属性値が一致することを確かめる。
- STEP 再読込: G1 の CAD を STEP に書き出し、エディタの STEP 読込（`importStep`）で読み直した。体積は記録の体積と相対差 1e-6 未満、外形は (0, 0, 0)〜(60, 40, 50) mm。読み直した立体を CAD のボディとして評価し、取付面（z = 0 の面）の面積が 60 × 40 − 2 × π × 3.5² mm² と 1e-3 mm² 以内、取付穴 2 つの縁（z = 0 と z = 板厚）が中心 (45, 10)・(45, 30)、周長 π × 7 mm と 1e-3 mm 以内で一致する。

### E2E（`simulation-playground.spec.ts -g "#310"`）

1 本の試験で、要求の読み取りと確認 → AI の提案器が使えないことの表示 → 規則の提案器で「評価して提案を続ける」→ 停止の理由 → 手入力の保留世代 → 保存された記録の JSON との照合 →
「設計履歴」で G0 と G1 をそれぞれの求解の場で並べる → 「採用…」→ CAD の確認画面で「CADに採用」→ CAD の寸法が 6 / 4 / 2.5 → CAD を第 2 版として保存 → 採用が版の ID とともに記録される → 保留の G4 は採用できない、まで進む。
続けて同じページを 390 px 幅（モバイル相当）にし、採用の記録・停止の理由・世代の一覧が見え、横スクロールが出ないことを確かめる。実機での確認は #301。

### 確認の一覧（head はこの PR）

| 確認                                                                                            | 結果                                                 |
| ----------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| 実カーネル・実メッシャ・実解法 `design-runner.kernel.test.ts`（#306、#307、#310）               | PASS                                                 |
| E2E `simulation-playground.spec.ts -g "#310"`（デスクトップ、続けて 390 px 幅）                 | PASS                                                 |
| 関わる単体試験（`simulation-core` の design-\*、`apps/playground/src/simulation` の design-\*） | PASS                                                 |
| 型検査、lint、整形、`check:files`、`check:areas`                                                | PASS                                                 |
| `e2e:affected`                                                                                  | PR コメントに記録                                    |
| 実 AI での提案                                                                                  | NOT RUN（Playground に AI を呼ぶ Host サービスなし） |
| 実機（スマートフォン）での確認                                                                  | NOT RUN（#301）                                      |

### 計算環境

クラウドの Linux コンテナ（Ubuntu 24.04、4 コア、メモリ 15 GB）、Node.js 22.24、Playwright の Chromium（ビルド 1243、ヘッドレス）。
カーネル `cad-kernel-443e3d7b6a1c`、メッシャ `fem-mesher-4cad8e8476e3`、解法はブラウザ内の `geometry-fem`（Worker）。CI は止めているので、上はローカルで流した結果。

### 実行手順

```sh
npm run cad:kernel:fetch                      # work/cad-kernel
sh scripts/fem-mesher/build.sh work/fem-mesher # または配布済みのメッシャを work/fem-mesher に置く
export CAD_OCCT_DIST=$PWD/work/cad-kernel FEM_MESHER_DIST=$PWD/work/fem-mesher
npx vitest run apps/playground/src/simulation/design-runner.kernel.test.ts -t "demo requirement"
npx playwright test tests/e2e/simulation-playground.spec.ts -g "#310" --trace off
```

画面で試すときは、Playground で解析を開き、「設計」→「設計要求」に上の要求文を入れて確認し、「設計実行」で提案器「規則（AIを使わない）」を選んで「評価して提案を続ける」を押す。

### 既知の制限

- **安全率 3 の要求は示せていない。** 安全率 3 に届く厚さの候補（例 6 / 5 / 3、8 / 6 / 4）は、ブラウザで解ける寸法のメッシュで品質の限界を下回る要素が出て、解析が `mesh-quality` で止まる（B4「未解決」）。そのためデモの要求を安全率 2 にした。
- **軽量化の反復は 1 歩で止まる。** G1 より軽い提案（G2・G3）も同じ検査で止まるので、「適合した後にさらに軽くする」並びは実解法では示せていない。適合する世代が 1 つなので、2 世代間の採用の Undo・Redo も E2E にしていない。
- **AI の経路は未提供。** 提案器「AI」は、AI を呼ぶ Host サービスが無いので選んでも実行できない。別の提案器に黙って切り替えることはない。「AI による変更理由」は、このデモでは規則の提案器が記録した理由（親、変えた寸法、理由文）で追跡する。
- モバイル相当は、同じページを 390 px 幅にした確認。タッチ操作と実機は #301。
- 設計記録はアーティファクトの書き出し・読み込みに乗らない（解析と同じ保存先にだけ残る）。穴の保護は画面から設定できず、例題の定義で持つ。
- 世代が多い記録の表示上限、画面の文言が日本語であること（同じ package の以前の画面は英語）は C の「残っていること」のまま。
