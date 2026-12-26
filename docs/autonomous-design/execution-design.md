# AI自律設計デモ：設計記録の共通仕様と設計実行（トラックB）の設計

設計の版 6（Codexレビュー4回と Ryo の設計レビュー3回を反映）、2026-12-24 JST。元の main は `ca0d5fb`。対象は #302 のうち #303（B・C共通）と #304〜#307（トラックB）。
この文書は提案段階で、実装はまだ無い。採用後の約束は実装の段ごとに契約文書へ移す。
比較表示・履歴再生・採用（#308・#309、トラックC）は 同じディレクトリの `comparison-history-design.md`、通しの検証（#310）は別の作業。

## 0. 何を作るか

例題は、アルミ製のL字ブラケットに静荷重 500 N をかけ、変位 0.5 mm 以下・降伏安全率 3 以上のまま質量を最小にする。

1. 利用者が書いた要求文から、目的・制約・材料・荷重・拘束・設計範囲を取り出し、原文と並べて確認する（#304）。
2. 板厚・リブ・隅Rを変えられるブラケットを既存のCAD操作で作り、取付面・穴・荷重面を保護する（#305）。
3. 確認済みの条件で、候補ごとにCAD再生成・メッシュ・求解・検査・判定を続けて実行する（#306）。
4. 解析結果を根拠にAIが次の寸法案を出し、検証してから再解析する。適合した案のうち最軽量を推薦する（#307）。
5. 以上の入力・版・結果を、1つの版付きJSON「設計記録」に残す（#303）。トラックCはこれを読む。

守ること（[AGENTS.md](../../AGENTS.md)）: AIの呼び出し・プロンプト・実行の順序づけはHostに置く。package は純粋なモデル・検証・判定だけを持つ。
外から来るJSON（AIの出力を含む）はデータで、検証を通ったものだけが既存のCAD操作になる。試験材料での線形静解析に限り、疲労・き裂・座屈・実部品の安全認証は対象外。

## 1. 今あるもの（main `ca0d5fb`）と足りないもの

| もの                   | 場所                                                                                                                                                                                         | この設計での使い方                                                                  |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| 寸法を変えた候補の生成 | `simulation-core` の `optimizationCandidate(plan, base, values)`（`setDimensions`、基準版の照合、候補のCADハッシュ）                                                                         | そのまま使う。元のCADは複製に適用し、基準版は変えない                               |
| 候補の実解析           | `simulation` の `runStudy`（面・辺の再解決、荷重、品質、解法、釣り合い、収束）。既存の `evaluateOptimizationCandidate` はこれを呼び、検証済み以外を `unavailable` にまとめて実行結果を捨てる | `runStudy` を同じ引数で直接呼ぶ（§5.1）。`evaluateOptimizationCandidate` は変えない |
| 検証済みかの確認       | `optimizeCad` 内の `verified`、`SimulationRunRecord`（入力ハッシュ、各段の値、検査、`verified`/`reference`）                                                                                 | 実行記録をそのまま設計記録に入れる                                                  |
| 採用                   | `prepareOptimization` → `CadCoordinator.apply`（基準版の照合、通常のUndo 1回）                                                                                                               | トラックCがそのまま使う。§2.7 の写しを渡す                                          |
| 質量                   | `cad-core` の `bodyMass`（OCCTの体積×密度、kg）                                                                                                                                              | 候補ごとにHostが評価して記録する                                                    |
| 安全率                 | `simulation` の `assessment.ts`・`independent.ts`（強度の出典・適用条件、保留理由）                                                                                                          | 降伏安全率の式と保留の考え方を合わせる                                              |

足りないもの:

- 要求（目的・制約・材料強度・設計範囲）を保存する形が無い。Studyの `limits` は上限値だけで、出典や原文を持たない。
- 質量はStudyの指標に無い（`minimize` は変位・応力・反力だけ）。安全率もStudyに残らない。
- 候補の親子関係、変更理由、AIの予測が残らない。
- 評価できなかった理由が `unavailable` にまとまっていて、保留・求解失敗・計算上限・条件変更を区別できない。

既存の解析エンジンと `OptimizationPlan` の型は変えない（#302「既存の解析エンジンの変更は別作業」）。足りない分は設計記録の側に持つ。

## 2. 設計記録（#303、B・C共通）

### 2.1 置き場所と名前

- 型・検証・判定・合成例: `packages/simulation-core/src/design-record.ts`（Reactなし）。`@editor-platform/simulation-core` から公開する。
- 成果物の種類: `cad-design-record`。既存の `cad-study` と同じく `createArtifact`・`commitVersion` で不変の版にする。保存先と権限はHost。
- 単位系は解析と同じ `mm-N-MPa-t-s`。ただし質量は kg、密度は kg/m³（`bodyMass` と同じ）で持ち、解析材料の密度（t/mm³）と 1e-12 倍の関係で照合する。

### 2.2 全体の形

```ts
interface DesignRecord {
  format: 'cad-design-record';
  schemaVersion: 1;
  units: 'mm-N-MPa-t-s';
  requirement: DesignRequirement; // §2.3
  base: {
    // 既存の OptimizationPlan と同じ3点
    cad: Version; // { artifactId, versionId, contentHash }
    analysis: Version;
    studyId: string;
  };
  variables: DesignVariable[]; // §2.4
  protectedRefs: ProtectedRef[]; // §2.4
  generations: DesignGeneration[]; // §2.5（追記のみ。並びは作成順）
  decisions: DesignDecision[]; // §2.8（トラックCが書く）
  rejectedProposals: RejectedProposal[]; // §6.1（追記のみ）
  stop?: { reason: StopReason; at: string }; // §6.3
}
```

未知の `format`・`schemaVersion`、未知のキー、`units` の不一致は読み込みで拒否する（黙って読み飛ばさない）。
`parseDesignRecord(json)` は問題の一覧を返し、1件でもあれば記録を返さない。JSONに書いて読み戻した結果は元と深く等しい。

### 2.3 要求

```ts
interface DesignRequirement {
  id: string; // 要求ID。例 'REQ-bracket-1'
  revision: number; // 判定項目（下記）が変わるたびに +1
  sourceText: string; // 利用者の原文（そのまま）
  objective: { metric: 'mass'; sense: 'minimize' };
  constraints: {
    id: string; // 例 'C-disp'
    metric: 'max-displacement' | 'yield-safety-factor';
    bound: 'max' | 'min';
    value: number;
    unit: 'mm' | '1';
    span?: [number, number]; // 原文中の位置（コードポイント）。対比表示用
  }[];
  loadCase: {
    id: string;
    loads: { role: string; forceN: [number, number, number]; span?: [number, number] }[];
    fixtures: { role: string; kind: 'fixed' }[];
  };
  material: {
    name: string; // 例 'A6061-T6（合成試験値）'
    youngsModulusMPa: number;
    poissonsRatio: number;
    densityKgM3: number;
    yieldMPa: number;
    strengthSource: string; // 強度の出典。空は不可
    conditions: string; // 温度・使用条件
  };
  limits: { generations: number; evaluations: number; secondsPerEvaluation: number };
  open: { field: string; kind: 'missing' | 'conflict' | 'ambiguous'; detail: string }[];
  confirmation: { actor: string | null; at: string; requirementHash: string } | null;
}
```

- ハッシュは2つ（どちらも既存の内容ハッシュと同じ方式）。
  - `requirementHash`: `confirmation` を除いた要求の全部と `variables`・`protectedRefs`。利用者が確認した内容を表す。実行上限（`limits`）も含む。
  - `judgingHash`: 判定項目と `revision` の内容ハッシュ。解析結果と判定に効く内容だけを表し、評価の失効の判定に使う。
- **判定項目**は共通関数 `judgingItems(record)` が明示的に列挙して返す。これ以外は判定項目ではない。
  - 目的（`metric`・`sense`）。制約の `id`・`metric`・`bound`・`value`・`unit`。
  - 荷重条件の `id`、各荷重の `role`・`forceN`、各拘束の `role`・`kind`。
  - 材料の `youngsModulusMPa`・`poissonsRatio`・`densityKgM3`・`yieldMPa`。
  - 設計変数の `parameterId`・`unit`・`min`・`max`。保護参照の `role`・`kind`・`ref`・`expect`。
  - 含めないもの: 原文 `sourceText` と各 `span`、要求の `id`、材料の `name`・`strengthSource`・`conditions`、変数の `name`・`initial`、実行上限 `limits`、`open`、`confirmation`、`revision` 自体。
- 要求を変える入口は1つ（`updateDesignRequirement(record, next)`）で、順序を固定する。(1) 変更前後の `judgingItems` を比べ、差があれば `revision` を +1 する。差が無ければ変えない。
  (2) 判定項目と確定した `revision` から `judgingHash` を作る。(3) `requirementHash` を作り直し、確認を外す。
- 世代が1つでもある記録では、設計変数の構成と順序（`parameterId` の並び）を変えられない（`design-variables-fixed`）。世代の `values` は設計変数と同順で、`changes` は `parameterId` を指すため。名前・範囲・初期値は変えられる。
- 原文の誤字の修正、出典の文の修正、実行上限の変更では、`revision` も `judgingHash` も変わらない。確認は外れる（確認し直す）が、終わった評価は現在の評価のままで、使った評価回数も変わらない。
- 条件を A→B→A と戻すと、`revision` は 1→2→3 と進む。`judgingHash` は `revision` を含むので、最初のAの評価は今のAの `inputHash` と一致せず、失効した履歴として読み込める（現在の評価にはならない）。
- 読み込みでは、保存された `revision`・`judgingHash` が判定項目からの再計算と合うことを確かめる。
- 「確認済み」は `open` が空で、`confirmation.requirementHash` が今の内容と一致するときだけ。内容を変えると確認は外れる。
- 制約の向きは指標ごとに固定する。最大変位は上限（`max`、mm）、降伏安全率は下限（`min`、単位なし）で、それ以外の組み合わせは読み込みで拒否する。
- 荷重・拘束の `role` は §2.4 の保護参照の役割名を指す。実際の面は解析版の荷重・拘束と保護参照で決まり、両者が合わなければ `conflict`。

### 2.4 設計変数と保護参照

```ts
interface DesignVariable {
  parameterId: string; // CADの直接値の長さ
  name: string; // 例 '板厚'
  unit: 'mm';
  min: number;
  max: number; // 0 < min < max
  initial: number;
}
interface ProtectedRef {
  role: string; // 'mount-face' | 'hole-1' | 'hole-2' | 'load-face' など
  kind: 'face';
  ref: CadTopologyRef;
  // 穴は直径と軸上の1点、平面は面積。無ければ「一意に見つかること」だけを確かめる
  expect?: { holeDiameterMm?: number; centreMm?: [number, number, number]; areaMm2?: number };
}
```

変数は1〜8個（既存の寸法探索と同じ上限）。変数の範囲、単位、対象の長さが基準CADに無いときは拒否する。

### 2.5 世代

```ts
interface DesignGeneration {
  id: string; // 安定ID。'G0', 'G1', …（振り直さない）
  parent: string | null; // 親世代ID。初期案は null
  origin: 'initial' | 'ai-proposal' | 'rule-proposal' | 'manual';
  values: number[]; // variables と同順（mm）
  changes: {
    // 親からの変更。初期案は空
    parameterId: string;
    from: number;
    to: number;
    unit: 'mm';
    reason: string;
  }[];
  proposal?: {
    // §6。提案から作った世代だけ
    unmet: string[]; // 未達だった制約ID
    rationale: string;
    predicted: Partial<Record<MeasureName, number>>; // 予測。実測とは別に持つ
    proposer: string; // Hostが付ける出所の名前（モデル名など）
  };
  cadContentHash: string; // 候補CADの内容ハッシュ。形状が作れなければ ''
  geometry: {
    // §4
    status: 'ok' | 'rejected';
    reasons: GeometryReason[];
    volumeMm3: number | null;
    kernelBuild: string | null; // 体積を測ったカーネル。評価の実行記録の kernelBuild と同じであること
    faces: { role: string; resolved: boolean }[];
  };
  evaluations: DesignEvaluation[]; // 追記のみ。再評価は末尾に足す
}
```

### 2.6 評価と判定

```ts
type MeasureName = 'mass' | 'max-displacement' | 'max-von-mises' | 'yield-safety-factor';
interface DesignEvaluation {
  id: string; // 評価ID。追記のたびに新しい値
  requestId: string; // 実行依頼のID（Hostが発行）。同じ依頼の再送を見分ける。条件の照合には使わない
  at: string;
  provenance: 'solved' | 'synthetic'; // 実求解か、合成例か
  inputHash: string; // 下記
  // 判定に使った入力の写し。要求を後で変えても変わらない
  judged: { judgingHash: string; revision: number; yieldMPa: number; densityKgM3: number };
  conditionsHash: string; // 荷重・拘束・材料だけのハッシュ（世代間で比べてよいかの鍵）
  environment: { kernelBuild: string; mesherBuild: string; solverBuild: string } | null;
  status:
    | 'evaluated'
    | 'held'
    | 'solve-failed'
    | 'geometry-rejected'
    | 'cancelled'
    | 'budget-exceeded'
    | 'host-failed'
    | 'started';
  reasons: string[]; // 保留・失敗の理由コード（§5.2）
  run?: SimulationRunRecord; // 実行記録（既存の型のまま）。実求解の `evaluated` では必須
  measures: Record<MeasureName, { value: number | null; unit: 'kg' | 'mm' | 'MPa' | '1' }>;
  convergence: { metric: MeasureName; change: number | null; tolerance: number }[];
  checks: {
    constraintId: string;
    metric: MeasureName;
    bound: 'max' | 'min';
    measured: number | null;
    limit: number;
    verdict: 'pass' | 'fail' | 'hold';
  }[];
  verdict: 'pass' | 'fail' | 'hold' | 'error' | null;
}
```

- 欠測は `null`。0 を入れない。`null` の値は `verdict: 'hold'`（その制約）になり、合格にも不合格にも数えない。
- `inputHash` は `judgingHash`（§2.3。実行上限を含まない）・候補の `cadContentHash`・候補の解析入力ハッシュ（`simulationInputHash`）・`studyId` をまとめたハッシュ。
- 判定は純粋関数で決まる。評価はその時の制約（`checks` の `metric`・`bound`・`limit`）と材料値（`judged`）を自分で持つので、要求を後で変えても古い評価の判定は変わらない。
  読み込みでは2段で確かめる。(1) 全ての評価について、`measures`・`judged`・`checks` から再計算した各 `verdict` と全体の `verdict` が保存値と合うこと（自己整合）。
  (2) `inputHash` が今の値と一致する評価について、今の要求から直接取った値と照合する: `judged.judgingHash`・`judged.revision`・`judged.yieldMPa`・`judged.densityKgM3` が
  今の要求の `judgingHash`・`revision`・`material.yieldMPa`・`material.densityKgM3` と等しく、`checks` の制約（ID・`metric`・`bound`・`limit`）が今の要求の制約と1対1で等しいこと。
  ハッシュ欄の一致だけでは足りない（`judged` の降伏強さや密度だけを書き換え、安全率・質量・判定を整合させた記録を拒否するため）。
  読み込み（`parseDesignRecord`）は基準のCAD・解析を持たないので、(2) の対象を「`judged.judgingHash` が今の `judgingHash` と等しい評価」として確かめる（`revision` が同じで `judgingHash` が違う評価も拒否）。
  現在の評価は `inputHash` と `judged.judgingHash` の両方が今の値と一致するものに限るので、現在の評価は必ずこの照合を通っている。
  失効した評価は (1) だけを確かめ、今の要求では再判定しない。当時の判定はそのまま保持する。どちらかに合わない記録は拒否する。
  推薦・採用の対象はさらに「確認済み」の要求であること（§2.3）。確認が外れている間は推薦も採用もしない。

| 判定    | 画面の言葉 | 条件                                                                                               |
| ------- | ---------- | -------------------------------------------------------------------------------------------------- |
| `pass`  | 適合       | `evaluated` で、全制約の実測値があり、全て満たす                                                   |
| `fail`  | 未達       | `evaluated` で、全制約の実測値があり、1つ以上満たさない                                            |
| `hold`  | 保留       | `held`（未収束・品質不足・特異点の疑い・面の対応が曖昧・強度の適用外など）。値があっても推薦しない |
| `error` | 解析失敗   | `solve-failed`・`geometry-rejected`                                                                |
| `null`  | 判定なし   | `cancelled`・`budget-exceeded`・`host-failed`・`started`（結果ではなく、実行が終わらなかった記録） |

- 降伏安全率 = `yieldMPa` ÷ 最終段の最大ミーゼス応力。応力が収束確認の対象でない、または未収束なら `null`。
- 質量 = OCCTで測った候補の体積（mm³）× `densityKgM3` × 1e-9。
- 評価の `status` のうち `evaluated`・`held`・`solve-failed`・`geometry-rejected` を**終わった評価**、`cancelled`・`budget-exceeded`・`host-failed`・`started` を**終わらなかった試行**と呼ぶ。
  `started` は解析に出す前に書く予約で、終わったときに同じ評価IDの行を1回だけ最終の状態に書き換える。落ちた実行は `started` のまま残る。それ以外の行は書き換えない。
- 使った評価回数 `evaluationsUsed(record)` は、今の `judgingHash` を持つ行のうち、実際に評価を予約した行（`started` を経た行。終わった評価と、取消・時間の上限・`host-failed`・落ちた実行）の数。
  回数の上限に達していて解析に出さなかった行（`budget-exceeded` で理由が `evaluation-limit`）は数えない。時間の上限で止めた行（理由 `time-limit`）は数える。`limits.evaluations` と比べる値はこれだけで、Hostの別の集計に頼らない。
- **現在の評価**は、その世代の終わった評価のうち、`inputHash` が今の要求・基準・候補から計算した値と一致する最後の1件。
  無ければ `currentEvaluation(record, resolved, generationId)` は `undefined` を返す（今の `inputHash` は基準のCAD・解析から作るので、Hostが解決した入力 `resolved` を受け取る）。条件を変えると古い評価は記録に残るが現在の評価ではなくなる（失効）。
  終わらなかった試行は現在の評価にならず、前回の現在の評価をそのまま維持する。試行は実行履歴として記録に残り、`lastAttempt(record, resolved, generationId)` で取消・上限を表示できる。
- 世代の状態は共通関数 `evaluationHistory(record, resolved, generationId)` が `{ current, completed, lastAttempt }` で返す。`current` は現在の評価（無ければ `undefined`）、
  `completed` は今の条件に合わない終わった評価の一覧（失効した履歴）、`lastAttempt` はその世代の最後の行が終わらなかった試行のときのその行（後に終わった評価が足されていれば `undefined`）。`currentEvaluation`・`lastAttempt` はこの結果の一部を返す短縮形。
  「初回の取消」（`completed` が空）と「旧条件で完了 → 条件変更 → 新条件で取消」（`completed` がある）をこれで区別する。
- `inputHash` は条件の照合だけに使う。同じ実行依頼の重複は `requestId` で見分ける（§5.3）。同じ `inputHash` の終わった評価が複数あってよい。
- 実求解の `evaluated` は、候補に対応する検証済みの実行記録が必須。`verifiedDesignEvaluation(record, resolved, generationId, evaluation)` が次を確かめ、合わない記録は読み込み・推薦・採用のどこでも拒否する（理由のコードは `designEvaluationIssue` が返す）。
  - 要求の条件が、基準の解析版が実際に解く条件と同じである（`designConditionsIssue(record, base)`）。候補の解析は基準の解析の写しなので、材料のヤング率・ポアソン比・密度が解析版の材料と等しく、
    対象Studyの荷重・拘束が、要求の荷重（力のベクトル）・拘束と保護参照の面に1対1で対応し、余りが無いこと（降伏強さは解析に入らず判定だけに使うので、ここでは比べない）。
    対象Studyが線形静解析で、収束確認が2段以上、収束指標に `max-displacement` と `max-von-mises` の両方を含むこと（§2.7 の前提）も同じ関数で確かめる。制約が変位だけでも同じ。
    この照合は候補を作る `designCandidate(record, base, generationId)` に入れ、解析に出す前と、推薦・採用の前で同じものを使う。合わなければ候補は作られず（理由 `conditions`）、
    `designInputHash` も値を返さないので、その間はどの世代にも現在の評価が無い。要求の荷重を変えたら、解析版を新しい荷重に揃えて基準にし、解き直すまで判定しない。
    `evaluationHistory` は理由を `conditionsIssue` で返す。
  - `run` があり、既存の最適化Studyと同じ検査（候補のCADハッシュ・解析入力ハッシュ・`studyId`・段数と要素寸法・`verified`）を通る。
    この検査は `optimization.ts` の内部関数 `verified` を公開して共有する（公開の追加だけで、動作は変えない）。
  - `measures` の最大変位・最大ミーゼス応力が `run` の最終段の値と一致し、安全率が今の要求の `material.yieldMPa` ÷ その応力、質量が体積 × 今の要求の `material.densityKgM3` × 1e-9 と一致する。
  - 形状が成立していて、要求の保護参照が全てその形状で解決済み（`geometry.faces`）であること。未解決の面がある形状を成立とした記録は読み込みでも拒否する。
  - 質量の体積は、その候補の信頼できるカーネル評価に結び付ける。Hostが解決した入力 `resolved`（§2.7）の `volumeOf(cadContentHash)` が、候補CADを今のカーネルで評価した体積を返す。
    `geometry.volumeMm3` がこれと相対 1e-6 以内で一致し、`geometry.kernelBuild` が実行記録の `kernelBuild` と同じであること。Hostが体積を出せない候補は `volume-unverified` で対象外。
    読み込み（`parseDesignRecord`）はカーネルを動かせないので記録内の整合までを確かめ、カーネルとの照合は推薦・採用の述語で行う。
- `held` の実行記録は `reference` のままで、値は参考表示だけに使う。
- `conditionsHash` が違う評価どうしは、同じグラフの線・同じ比較に混ぜない（トラックCの表示規則）。
- 推薦・採用の対象かどうかは1つの述語 `adoptableGeneration(record, resolved, generationId)` で決める。条件は、要求が確認済みで、現在の評価があり、`provenance: 'solved'`、`verdict: 'pass'`、
  上の (2) の照合と `verifiedDesignEvaluation` を通ること。推薦 `recommendDesign(record, resolved)` はこの述語を満たす世代のうち質量最小のもの。無ければ `{ generationId: null, reason: 'no-passing' }`。
  トラックCの採用可否の表示、§2.7 の採用の準備、Hostの適用直前の確認も同じ述語を使う。
- 合成の評価（`provenance: 'synthetic'`）は表示専用。推薦・採用・Studyへの写しの対象にならない。

### 2.7 既存Studyとの対応

`toOptimizationStudy(record, resolved)` は、設計記録から既存の `OptimizationStudy` を作る写し。

- `search`: `kind: 'pattern'`、`variables` は設計変数。探索は §6 が行うので既存の探索は動かさないが、`checkBase` が検査するため有効な値を入れる: `seed: 0`、`samples: 1`、`rounds: 0`。
- 前提: 解析版の対象Studyは線形静解析で、収束確認が2段以上、収束指標に `max-displacement` と `max-von-mises` の両方を含む。
  満たさなければ要求の確認（§3.3）で `conflict` とし、実行に進めない。
- `limits`: 変位は `max-displacement ≤ 値`、安全率は `max-von-mises ≤ yieldMPa ÷ 安全率` に直す。`minimize` は形式上 `max-displacement`（Studyの最良点は使わない）。
- `points`: `adoptableGeneration` の検査のうち判定以外（現在の評価・実求解・検証済みの実行記録）を満たす世代だけ。未達の世代も点になるが、既存の `limits` の検査で採用できない。
  順序は `generations` と同じ。点の番号は必ず共通の `studyPointIndex(record, resolved, generationId)` で求め、世代の並び番号を使わない（途中に保留・失敗・失効の世代があるとずれる）。

採用はこの写しを `prepareOptimization` に渡す。既存の検査（基準版の照合、実行記録の再確認、制約を満たす点だけ）がそのまま働くので、
保留・未達・失効の世代は採用の準備で拒否される。
途中に解析失敗の世代を挟む記録で、`toOptimizationStudy` → `createOptimizationArtifact` → `prepareOptimization` が通ることを実カーネルの試験で確かめる（§5.4）。

#### 採用の共通入口

採用は、最初も2回目以降も `prepareDesignAdoption(record, resolved, generationId, coordinator)`（`simulation-core` の設計記録側）を通す。

```ts
interface ResolvedDesignInputs {
  base: OptimizationBase; // Hostが保存先から読んだ基準のCAD・解析の実体（record.base の版と照合済み）
  volumeOf(cadContentHash: string): number | undefined; // 候補を今のカーネルで評価した体積（mm³）
  adopted: { generationId: string; cadAfter: Version; contentHash: string }[]; // decisions の採用のうち、保存先に実在する版
}
```

1. `adoptableGeneration(record, resolved, generationId)` を確かめる。中で `toOptimizationStudy` の写しと既存の `optimizationProposal(study, index, base)` を呼ぶので、
   候補の再生成・候補ハッシュ・検証済みの実行記録・制約の検査は、最初の採用でも再採用でも同じものを共有する。
2. 共通関数 `adoptionBasis(record, resolved, cad)` で照合先を決める。下書き（`coordinator.content`）が設計記録の対象CADであること（成果物IDが `base.cad.artifactId`）と、その内容ハッシュが**許される基準**のどれかであることを確かめる。
   許される基準は次の2種類だけで、任意の過去のハッシュは許さない。
   - `base.cad.contentHash`（基準版。全ての採用をUndoした状態を含む）。
   - `resolved.adopted` の各版の内容ハッシュ。`decisions` に `adopted` があり、`cadAfter` が保存先に実在し、その内容ハッシュが当該世代の `cadContentHash` と等しいものに限る。
3. 下書きが基準版なら既存の `prepareOptimization(study, index, base, coordinator)` をそのまま呼ぶ。
   採用済みの版なら、同じ操作（全設計変数の `setDimensions`）を `coordinator.prepare` に渡し、できた候補の内容ハッシュが 1. の候補ハッシュと一致することを確かめる（`prepareOptimization` 内と同じ照合）。
4. 適用は既存と同じ `coordinator.apply(ticket)`。Undo は1回。

これで、基準 → A採用・保存 → B採用・保存 → Undo の後（下書きはAの内容、最後の `cadAfter` はB）でも、Aは採用済みの版なので基準として通り、Bの再採用やCの採用ができる。
Redo でBに戻った状態も同じ。設計変数以外を編集した下書きは、どの基準のハッシュとも一致しないので `design-adoption-stale` で拒否する。
採用後に保存していない下書き（`adopted` の記録が無い）は基準に入らない。保存するかUndoしてから次の採用に進む。

試験: 最初の採用が `prepareOptimization` と同じ結果になる。A→B→Undo→再採用、Redo後の採用、無関係な編集の拒否、保存先に無い `cadAfter` の拒否、未保存の採用後の拒否、
保留・未達・失効・合成の拒否。

適合でない世代の寸法へ戻す操作（復元）は第1版では行わない（2026-12-24 レビューで決定）。`action` は `adopted`・`rejected` の2つで、未達・保留の世代は閲覧と再評価に限る。

### 2.8 採用・却下の記録

```ts
type DesignDecision = {
  generationId: string;
  actor: string | null;
  at: string;
  evaluationId: string; // 見て決めた評価
} & (
  | { action: 'adopted'; cadAfter: Version } // 採用後のCADの保存が成功した版。必須
  | { action: 'rejected' }
);
```

- `adopted` は、採用を適用したCADの保存が成功した後にだけ追記する。`cadAfter` は必須で、その内容ハッシュは当該世代の `cadContentHash` と等しい。
  `cadAfter` が無い・ハッシュが違う `adopted` は読み込みで拒否する。保存に失敗したら記録を足さない。
- 判断履歴は追記のみ。Undoしても消さない（どの版が採用済みかは上の「許される基準」に使う）。
- 書く条件と画面はトラックCの設計に従う。

### 2.9 3Dの場

応力・変位の場、メッシュ、形状は設計記録に入れない（既存の実行記録と同じ）。
Hostが世代IDと評価IDから取り出す口を持つ。合成例には場が無いことを `provenance` で区別する。

### 2.10 合成例と試験

`designRecordFixtures()`（`simulation-core`）が、同じ要求・基準の合成記録と、それに合う `resolved` を返す。値は手で決めた合成値で、`provenance: 'synthetic'`。
B1 の合成例は既存の平板（`simulationFixture`、設計変数は幅と板厚）に載せる。下の表の内容は B3 でブラケットのフィクスチャに差し替えるときのもので、判定の並びは同じ。
`designRecordFixtures({ solved: true })` は、検証済みの形をした作り物の実行記録を付けた試験用の記録を返す（カーネルも解法も通していない）。推薦・採用の経路をカーネル無しで試験するために使う。

| 世代 | 内容                                          | 判定         |
| ---- | --------------------------------------------- | ------------ |
| G0   | 初期案。変位が上限超過                        | 未達         |
| G1   | G0から板厚とリブを増やす。全制約を満たす      | 適合         |
| G2   | G1から軽量化。全制約を満たし最軽量            | 適合（推薦） |
| G3   | G2から隅Rを最小に。応力が未収束、安全率は欠測 | 保留         |
| G4   | リブが穴に重なる。形状不成立                  | 解析失敗     |

試験（`design-record.test.ts`）:

- JSON往復で深く等しい。合成例は全て `parseDesignRecord` を通る。
- 未知の `schemaVersion`・`format`・キー、単位の不一致（例 `unit: 'cm'`、変位に `MPa`）、範囲外の値、存在しない親ID、親子の循環を拒否する。
- 欠測（`null`）を 0 にした記録、保存された判定が再計算と合わない記録を拒否する。
- 要求の降伏強さ 275 MPa・応力 100 MPa・要求安全率 3（本来は未達）で、`judged.yieldMPa` を 350 に書き換え、安全率 3.5・適合に整合させた記録を、読み込み・推薦・採用の全てで拒否する。
  `judged.densityKgM3` と質量を書き換えた記録、`geometry.volumeMm3` をカーネルの評価と違う値にした記録（推薦・採用で拒否）も同じ。失効した評価では当時の値のまま読み込める。
- 変位 0.4 mm で適合だった評価は、上限を 0.3 mm に変えた後も「上限 0.5 mm で適合」のまま読み込める。現在の評価ではなくなり、同じ世代を再評価すると未達の評価が足される。
- 取消・上限の試行は現在の評価にならず、その世代はもう一度評価できる。
- 要求の値・材料強度・荷重・設計範囲のどれかを変えると、全世代の現在の評価が無くなり、推薦も無くなる。古い評価は記録に残る。
- 原文の誤字の修正・出典の文の修正・実行上限（世代数・評価回数・1件あたりの時間）だけの変更では、`revision`・`judgingHash`・使った評価回数が変わらず、終わった評価は現在の評価のまま。
- 条件を A→B→A と戻した記録を保存して読み直せる。最初のAの評価は失効した履歴として残り、当時の判定のまま。今のAの現在の評価にはならない。
- どちらの場合も確認は外れ、確認し直すまで推薦・採用・実行はしない。
- 推薦は適合の中の最軽量。保留・未達・解析失敗・失効・合成は対象外。適合が無ければ `no-passing`。
- 実求解の適合で、実行記録が無い、別の候補の実行記録が付いている、`measures` が実行記録の最終段と食い違う記録を拒否する。推薦・採用の準備でも同じ述語で拒否される。
- 写しの `seed`・`samples`・`rounds` が既存の `checkBase` を通る。収束指標に変位かミーゼスが無い解析版は確認で止まる。
- `toOptimizationStudy` の写しが既存の `createOptimizationArtifact`・`prepareOptimization` の検査を通る（実カーネルの試験で確認、§5.4）。

### 2.11 記録の更新（Host の共通の入口）

設計記録を書く経路（要求の編集・確認、抽出の応答、実行の開始・結果・停止、提案、手入力の世代、再評価、却下、採用の記録、記録ファイルの読み込み）は、すべて Playground の `design-requirement.ts` の次の 2 つを通る。画面ごとの照合は持たない。

- `saveDesignRecord(ports, next, from)`: `next` を作った元の記録 `from` を必ず渡す。保存してある記録が `from` と同じ内容でなければ書かずに `false` を返す（記録がまだ無いところへの最初の保存は `from` が `undefined`）。版を作っている間に権限や解析の記録が変わったときも書かない。
- `updateDesignRecord(ports, change)`: 書く時点の記録に `change` を当てる。版を作っている間に記録が動いたら、動いた後の記録に当て直す（3 回まで）。`change` が `undefined` を返せば何も書かない。結果は `saved`・`unchanged`・`declined`・`not-saved`。

時間のかかる処理（抽出、形状の検査、解析、採用の CAD 保存）の応答は、頼んだ時点の記録と照らしてから使う。

- 記録の全体が同じかは `sameDesignRecord`、要求（要求・設計変数・保護参照）が同じかは `sameDesignRequirement`。
- 要求の抽出の応答は、頼んだ後に要求が編集・確認・読み込みで変わっていたら取り込まない。パネルが置き換わった後（読み込み）の応答も取り込まない。世代・評価・判断が増えただけなら取り込み、確認は書く時点の記録から外す。
- Undo・Redo は設計記録の版を戻さない（CAD の下書きだけ）。採用の基準は `adoptionBasis` が下書きと照らす。

## 3. 要求の抽出と確認（#304）

### 3.1 流れ

```
要求文 ─▶ Host: 抽出器（AI または規則）─▶ JSON（データ）
        ─▶ package: parseRequirementDraft（スキーマ検証・単位換算・不足と矛盾の検査）
        ─▶ 画面: 原文と項目を並べて表示・編集 ─▶ 利用者が確認 ─▶ 設計記録の初版を保存
```

- 抽出器はHostの差し替え口 `RequirementExtractor = (text: string) => Promise<unknown>`。package はAIを呼ばない。
- 抽出器の出力は信頼しない。`parseRequirementDraft` が、未知のキー、型違い、数値でない値、原文に無い位置（`span`）を拒否する。
  数値は原文の `span` の文字列から読み直した値と照合し、合わなければ `conflict` にする（AIが数値を作り替えた場合を拾う）。
- 抽出器が失敗・拒否されたときは、空の項目を手で入力できる。実行は止まる。
- 確認前の要求は設計記録ではなく下書き（`RequirementDraft`。値が無い項目は `null`）として持つ。設計記録の要求は全項目が揃った値しか持てないため。
  `requirementDraftOpen(draft, context)` が不足・曖昧・矛盾を並べ、1件も無いときだけ `requirementFromDraft` が要求を作る。
  保存済みの要求は `draftFromRequirement` で下書きに戻して編集する。解析版との突き合わせは `requirementConditionsOpen`（中身は §2 の `designConditionsIssue`）。
- 規則の抽出器 `ruleRequirementExtractor()` は AI を使わない文字列の読み取りで、`simulation-core` に置く（U4）。出力は他の抽出器と同じく `parseRequirementDraft` を通す。
  原文に書かれたことだけを読む。材種の名前から物性値を補わない。AI の抽出器は U1 の経路（同一オリジンの Host サービス）ができる #307 で同じ差し替え口に足す。

### 3.2 単位と曖昧さ

| 入力                                                        | 扱い                                                               |
| ----------------------------------------------------------- | ------------------------------------------------------------------ |
| `500 N`、`0.5 kN`、`500N`                                   | N に換算                                                           |
| `0.5 mm`、`0.05 cm`、`500 µm`                               | mm に換算                                                          |
| `275 MPa`、`0.275 GPa`、`275 N/mm²`                         | MPa に換算                                                         |
| `50 kgf`、`50 kg`（荷重として）                             | `ambiguous`。質量か力かを利用者が選ぶ（自動で 9.80665 を掛けない） |
| `500`（単位なし）、`約`・`程度`・範囲のない「軽く」「強く」 | `ambiguous` または `missing`                                       |
| `lbf`・`in`・`psi`                                          | 換算せず `ambiguous`（例題の範囲外。値と単位を見せて確認を求める） |
| 安全率「3以上」「3倍」                                      | `min 3`。「3未満」「3程度」は `ambiguous`                          |

記録が書ける比較は「以下」（変位）と「以上」（安全率）だけで、どちらも境界の値を含む。「0.5 mm未満」「安全率3超」は境界を含まないので、
そのまま「以下」「以上」にせず `ambiguous` として値を空にし、利用者が値を入れ直すまで確認を止める。

原文との照合は `parseRequirementDraft`（simulation-core）の1か所で行い、規則・AI・記録再生のどの抽出器の出力も同じ検査を通る。
抽出器が返した `span` が短くても、その前後（同じ節、直後の単位と「以下」「未満」など）と、荷重や取付がある文を読む。

| 照合         | 止めるもの                                                                                                 |
| ------------ | ---------------------------------------------------------------------------------------------------------- |
| 数値と単位   | `span` に無い数値、原文と違う単位、位置を示さない数値                                                      |
| 範囲・曖昧語 | 「約」「程度」、`3〜4`、材料値や荷重に付いた「以下」「未満」「以上」                                       |
| 比較         | 向きが逆の比較、「未満」「超」                                                                             |
| 値の競合     | 同じ項目の2つの違う値                                                                                      |
| 面と向き     | 荷重・取付のある文に、その面の語（取付面・荷重面）や向きの語が無い                                         |
| 取付（拘束） | 根拠の節を `span` に持つ。節に「固定」「拘束」が無い、節が否定・解除・条件付き（固定せず、解除、〜の場合） |

取付が止まったときは、種類を「未確定」にして理由を出し、利用者が画面で「固定」を選ぶまで確認できない。

### 3.3 不足と矛盾

確認前に次を `open` に出す。1件でもあれば「確認して開始」は押せない。

- 材種、降伏強さ、強度の出典、密度、ヤング率・ポアソン比の不足。
- 荷重の向き、荷重面、取付（拘束）面の不足。解析版に該当する荷重・拘束が無い、または向き・大きさが要求と違う。
- 設計変数の範囲の不足、`min ≥ max`、初期値が範囲外、対象の寸法がCADに無い。
- 同じ項目に2つの値（例「変位0.5 mm以下」と「1 mm以下」）。
- 要求の材料と解析版の材料（ヤング率・ポアソン比・密度）の不一致。

### 3.4 画面（Playground）

解析パネル（右側）を「解析」「設計」の2つのタブに分け、「設計」のタブに「設計要求」を置く（2026-12-24 Ryo: 右側のパネルが縦に長すぎる）。最初に開くのは今までどおり「解析」で、その中身は変えない。「設計」の中は「設計要求」「設計実行」（#306）「設計履歴」（トラックC）を切り替えて1つずつ出す。切り替えても入力中の値は残る。左に原文（`span` を強調）、右に項目の表（値・単位・出所）。項目を選ぶと原文の該当箇所を示す。
編集すると確認が外れる。保存は設計記録の版で、再読込後も確認の状態・原文・項目が戻る。モバイル幅では原文と表を縦に並べる。

- 設計記録は新しい種類を足さず、解析の記録（`StoredArtifact.designRecord`）に `cad-design-record` の不変の版として持つ。「確認して保存」で1版、
  確認済みの要求を編集した時点で確認を外した1版を足す（編集中の古い確認で実行が始まらないようにする）。書き出しには含まれる。読み込みで引き継ぐのは #310 の受け入れPRで足す（Playground 共通の読み込み処理を変えるため、全E2Eを流す段でまとめる）。読めなくなった版は使わない。
- 要求が名指しできる面は、対象の解析の荷重面（`load-face`）と固定面（`mount-face`）。設計変数は基準CADの長さの寸法から選び、範囲と初期値を入力する。
  材料は「解析の材料値を使う」「A6061-T6 相当の合成試験値を使う」で埋められる（合成試験値と明記）。
- 解析パネルは幅が狭いので、原文と項目はパネルの幅が足りるときだけ横に並び、足りなければ縦に並ぶ。

### 3.5 試験

- 例文（500 N、変位 0.5 mm 以下、降伏安全率 3 以上、軽量化）から目的と制約が出る。項目を編集できる。
- §3.2 の換算と曖昧な入力、§3.3 の不足・矛盾ごとの `open`。未確定のまま実行の入口を呼ぶと拒否される。
- 抽出器が壊れたJSON・余分なキー・原文と違う数値を返す場合の拒否。
- 確認済み要求の保存・再読込。編集で確認が外れる。

## 4. ブラケットの生成と解析面の引き継ぎ（#305）

### 4.1 例題の形

L字ブラケット（単一部品、アルミ）。底板に取付穴2つ、立ち板の上部に荷重面、内側の角に三角リブと隅R。

| 設計変数     | 範囲（mm） | 初期値 |
| ------------ | ---------- | ------ |
| 板厚 `t`     | 3〜10      | 4      |
| リブ厚 `rib` | 2〜10      | 3      |
| 隅R `r`      | 1〜8       | 2      |

保護するもの: 取付面（底板の下面）、穴1・穴2（直径と中心位置）、荷重面。外形寸法・穴位置・荷重面の位置は固定の寸法で、設計変数の式に依存させない。
固定の寸法は、底板 60 × 40 mm、高さ 50 mm、リブの脚 25 mm、穴は直径 7 mm で中心 (45, 10)・(45, 30)。
初期案が未達で範囲内に適合案があることは、解析が要るので #306 で実カーネル・実解法により確かめ、検証記録に残す
（片持ち梁の手計算では、板厚 4 mm は変位・安全率とも未達、10 mm は適合の見込み）。

作り方は既存の操作だけ（箱、押し出し、円柱、ブーリアン、フィレット）。`simulation-core` に `lBracketCad()` として置き、
要求・解析・保護参照を付けた設計記録の例題は同じ package の `bracketDesignFixture()`（#304 の完成を待たない合成入力）。
底板と立ち板は、L字の断面を1つの輪郭として幅方向に押し出して作る（#306 で直した）。箱を2つ足す作り方では、底板と立ち板の継ぎ目が隅Rの面に接する線として残り、
その先の尖った面でメッシュの品質検査（半径比 0.05、二面角 2°）に必ず落ちた。隅Rはリブを足す前に付ける（リブの後では角の稜線が2本に分かれる）。
面の名前は輪郭の頂点で決まり、取付面は `bottom`、荷重面は `load`（`lBracketFace`）。

解析のメッシュは寸法 10 mm、最小 4 mm、成長率 2 の2段（10 mm と 7.07 mm）。ブラウザの解法の上限（3万節点）に両方の段が収まる大きさにした。

### 4.2 候補ごとの形状検査

`optimizationCandidate` で候補を作り、Hostがカーネルで評価した結果を `inspectDesignGeometry`（`simulation-core`。カーネルを呼ばない純粋な関数で、評価結果と面の表を受け取る）で検査する。

| 検査                                                                | 不成立の理由コード                                |
| ------------------------------------------------------------------- | ------------------------------------------------- |
| カーネル評価が成功し、閉じた単一の立体で、体積が正                  | `kernel-failed`、`not-closed`、`not-single-solid` |
| 保護参照が候補で一意に解決する                                      | `face-missing`、`face-ambiguous`                  |
| 穴1・穴2が円筒面として残り、直径と中心が許容差（0.0001 mm）内       | `hole-missing`、`hole-moved`                      |
| リブ・隅Rが穴や荷重面に重ならない（保護面の面積・境界が変わらない） | `protected-changed`                               |
| 保存した候補を読み直しても面の対応が同じ                            | `face-unstable`                                   |

1つでも不成立なら `geometry.status: 'rejected'` とし、その候補は解析に進めない（評価は `geometry-rejected`、判定は解析失敗）。
質量は成立した候補だけで計算する（不成立の候補は `volumeMm3: null`）。

穴は「面の縁が、直径どおりの円2本と継ぎ目1本だけ」で確かめる。リブや隅Rが穴に掛かると縁が円でなくなるか縁の数が増えるので `protected-changed`、
円のまま位置か直径が違えば `hole-moved`。取付面は面積（`expect.areaMm2`）、荷重面は一意に見つかることを確かめる。
保存後の対応は、保存した候補を読み直して評価し直した面の表で、同じ参照が一意に、同じ位置・同じ面積の面へ解決することで確かめる。

### 4.3 試験

- 実カーネル: 複数の寸法案（最小・最大・中間）を再生成し、閉じた立体、体積、質量（体積×密度）、保存後の面対応を検査する。
- 反例: リブが穴に重なる案、隅Rが大きすぎて穴に掛かる案、面参照が曖昧になる案が止まる。正常例と反例の値をフィクスチャと試験に残す。
  設計変数の範囲内ではリブも隅Rも穴に届かない（穴の縁は x = 41.5 mm から、リブは x = 35 mm まで）。反例は、範囲の外の値や固定寸法を変えた形
  （`lBracketCad({ holeX: 20, holeY: [17, 30] })`、`{ r: 45 }`、`{ slot: true }`）で作る。隅R 30 mm はカーネルでは成立するので、失敗例には使わない。
- 変数の単位・範囲外の値の拒否（既存の `optimization-range`）。

## 5. 連続実行（#306）

### 5.1 分担：実行の順序づけはHost、記録の遷移は package

世代をまたぐ実行の順序、並列数、取消、上限の適用、再試行、再開は Host の仕事にする（[AGENTS.md](../../AGENTS.md) の「実行の順序づけはHost」。既存の `optimizeCad` も
スケジュール・再試行・取消・費用をHostに任せている）。package は1候補の評価と、設計記録の純粋な遷移だけを持つ。

| 置き場所                  | もの                                                                                                                                                                                                                                                                |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `simulation-core`（純粋） | `nextDesignWork(record, resolved, request)`: 次に評価すべき世代IDの並びを返す（§5.3 の規則）。確認済みでなければ拒否                                                                                                                                                |
| `simulation-core`（純粋） | `beginDesignAttempt(record, generationId, request)`: `started` の行を足した記録を返す。`evaluationsUsed` が上限なら、解析に出さない印として `budget-exceeded`（理由 `evaluation-limit`）の行を足して返す。この行は使った回数に数えず、同じ世代に続けて2行は足さない |
| `simulation-core`（純粋） | `finishDesignAttempt(record, evaluationId, outcome)`: その行を最終の状態（`evaluated`・`held`・`solve-failed`・`geometry-rejected`・`cancelled`・`budget-exceeded`・`host-failed`）にし、判定を付けた記録を返す                                                     |
| `simulation`（1候補）     | `evaluateDesignCandidate`（下記）。`inspectDesignGeometry`（§4.2）は `simulation-core`。どちらも1候補だけを扱い、繰り返しを持たない                                                                                                                                 |
| Host（Playground）        | 実行の繰り返し `apps/playground/src/simulation/design-runner.ts`: `nextDesignWork` → 世代ごとに `beginDesignAttempt` → 保存 → 形状検査 → 解析 → `finishDesignAttempt` → 保存。取消（`AbortSignal`）、1件あたりの時間、並列数、Host側の失敗の再試行、進捗表示を持つ  |

- Hostは `started` を保存してから解析に出す。こうすると、再読込や再開の後でも使った回数が記録から分かり、再開を繰り返しても上限を超えない。
- Host側の一時的な失敗は `host-failed` で終える。再試行は新しい行（新しい評価ID）で、1回ずつ上限に数える。
- 進捗は Host の実行が `{ generationId, stage, level? }`（`stage`: `geometry`・`mesh`・`solve`・`checks`・`judge`）として画面に出す。
- 基準のCAD・解析は読むだけ。候補は複製に適用する。採用は §2.7 の経路だけ。
- トラックCの「再評価」は、Playground のこの実行に `mode: 'reevaluate'` の依頼を渡す。ほかのHostは同じ package の関数で自分の実行を組む。
- 解析は `evaluateDesignCandidate(request, table, environment)`（`simulation`、新規）が `runStudy` を直接呼ぶ。引数は既存の `evaluateOptimizationCandidate` と同じで、
  戻り値に `runStudy` の結果（各段の値、検査、`verified`/`reference`、失敗コード）を残す。既存の関数は `verified` 以外を `unavailable` にまとめて結果を捨てるため、
  保留と求解失敗を分けられず、参考値も残せない。同じ解析を2回実行しない。
- 結果の対応: 失敗コードが `host` なら再試行可能。それ以外の失敗（メッシュ・解法）は `solve-failed`。失敗が無く `reference` なら `held` で、実行記録と値を参考として残す。
  `verified` なら `evaluated`。`verified` の実行記録は既存の `recordRunOp` と同じ形にし、§2.7 の写しが既存の検査を通るようにする。

Host が持つ体積: 採用の判定（§2.6）が質量を確かめる体積は、Host のカーネルが測った値を候補CADのハッシュとカーネルのビルドに結び付けて記録の外に持つ（`designVolumes`）。
記録に書かれた体積は確かめられる側で、確かめる側には使わない。再読込後は測り直すまで `volume-unverified` で、推薦も採用もできない。

### 5.2 結果の区別

| 起きたこと                                                                            | `status`            | 判定      | 古い結果の扱い                                               |
| ------------------------------------------------------------------------------------- | ------------------- | --------- | ------------------------------------------------------------ |
| 実行記録が `verified`                                                                 | `evaluated`         | 適合/未達 | —                                                            |
| 実行記録が `reference`（未収束・品質不足など）、強度の適用外、特異点の疑い            | `held`              | 保留      | 値は参考として残すが推薦しない                               |
| 解法・メッシュが失敗                                                                  | `solve-failed`      | 解析失敗  | —                                                            |
| 形状検査に通った世代を、解析の Worker が作り直せなかった（理由 `candidate-geometry`） | `solve-failed`      | 解析失敗  | 世代の形状検査の結果は変えない                               |
| 形状不成立                                                                            | `geometry-rejected` | 解析失敗  | —                                                            |
| 利用者の取消（`AbortSignal`）                                                         | `cancelled`         | なし      | 取消後は次の世代を始めない。再開でその世代をもう一度実行する |
| 評価回数・1件あたりの時間の上限                                                       | `budget-exceeded`   | なし      | 上限を変えて再開できる。使った回数は記録に残る               |
| 要求・基準・解析条件の変更                                                            | （追記しない）      | —         | 既存の評価は失効。再評価が必要                               |
| Host側の一時的な失敗（`runStudy` の失敗コード `host`）                                | `host-failed`       | なし      | Hostが新しい試行で再試行する。1回ずつ上限に数える            |
| 実行中にHostが落ちた                                                                  | `started` のまま    | なし      | 上限に数える。再開でその世代をもう一度実行する               |

#### 収束の判定の版（#395、#419）

実行記録が `verified` か `reference` かは共通の `studyStatus`（`packages/simulation-core/src/status.ts`）が決める。その判定に版を付ける。版は解析のスタディの `convergence.judgement` に持ち、無ければ版 1 と読む。版は解析の入力ハッシュに入るので、版 1 の結果は版 2 の解析の結果としては使えない（失効と同じ扱いになり、推薦にも採用にも出ない）。許容差（2%）、段数、メッシュ品質の下限はどちらの版も同じ。

| 版                  | `verified` の条件                                                                            | 次の段のメッシュ                                                                                                                    |
| ------------------- | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| 1（今までの判定）   | 検査がすべて通り、最後の 2 段で各指標の差が許容差以内                                        | 全体の寸法を 1/√2。`mesh.refinePeak` があれば山の面も細分するが、その段の最小寸法で止める（山がすでにそれより細かいと細分されない） |
| 2（新規解析の標準） | 版 1 の条件に加えて、応力を読む解析では、最後の 2 段で応力の山が同じ場所で細分されていること | 全体の寸法を 1/√2 にしたうえで、前の段の山の面を必ず細分する（山の要素寸法の 0.65 倍以下。段の最小寸法では止めない）                |

版 2 で保留（`reference`）になる理由は次のとおり。どれも値は参考として残し、安全率は読まない。

| 理由の符号            | 意味                                                                                                 |
| --------------------- | ---------------------------------------------------------------------------------------------------- |
| `convergence: …`      | 最後の 2 段の差が許容差を超えた（版 1 と同じ）                                                       |
| `peak-not-refined: …` | 山の要素寸法が小さくならなかった。2 段が同じ局所メッシュを比べている                                 |
| `peak-moved: …`       | 山が前の段の要素寸法より遠くへ動いた。2 段が別の場所を測っている                                     |
| `peak-unknown: …`     | 山の位置と要素寸法が渡されず、細分を確かめられない                                                   |
| `mesh-too-large: …`   | 節点数または要素数の上限で次の段を解けなかった（版 1 では実行の失敗。版 2 では解けた段を残して保留） |

`peak-at-sharp-edge: …`（山が、その要素寸法以内に、折れ角 200° を超える鋭い入隅の稜線を持つ）は注記で、保留の理由にはしない。鋭い入隅の応力を結果から除くこともしない。入隅では細分するほど応力が上がるので、版 2 では許容差で保留になる。

板のシェルの解析と、結合した複数の物体の解析は、段ごとの山を持たず、山の面の細分もしない。版 2 の検証はこれらに未対応で、結果は `judgement-unsupported: …` の理由で保留になる。これは「解析方式が未対応」で、応力が収束しなかったこと（`convergence: …`、`peak-…`）とは別の理由として残す。版 1 へ自動では切り替えない（版 1 は利用者が名指しで選ぶ旧判定で、選んだ場合も適用限界を表示する）。画面は、解析を始める前に、設定の版の欄の下にこの未対応を表示する（`unsupportedJudgement`、`status.ts`）。設計の探索は、この理由の保留が 1 件でも出たら `analysis-unsupported` で止まり、提案器（規則、AI）に次の案を求めない。AI への指示文にも、この符号では提案を続けないことを書く。版 2 で検証できるようにすることは #447（共通の局所細分の機構を使う）。節点数の上限は、面の細分（`refineFacets`）の上限で止まる場合も同じに扱う。解けた段が指定の段数に足りない結果からは、解けた段の差が許容差に収まっていても安全率を読まない。応力の山だけが理由の保留は、別に収束した変位の比較（境界の影響の評価）を止めない。

山の判定は `peakStep`・`peakNotes`（同じファイル）で、解析文書なしに、段ごとの山の位置、要素寸法、稜線までの距離（`PeakSample`）だけで呼べる。条件は強度評価の `trend` と同じ。稜線までの距離は既存の `nearestReentrant` を解析面に使う。

版 1 の評価済みの結果には、同じ符号を注記として付ける（`StudyStatus.notes`、設計記録では評価の `reasons`）。状態と判定は変えない。設計の実行の画面では、状態の欄はそのままにして、表の下の「評価済みの結果の適用限界」に世代ごとに並べる。画面（解析の結果、設計の実行）は版と適用限界を文で示し、AI への入力は評価済みの世代に `notes` として渡す。

ブラケットの例題（`strict`、`demo`、`safety3`）も、新規の実行は版 2 で判定する（`bracketDesignFixture` の既定）。版 2 ではこの形に検証できる候補がない（山がリブ上端と壁の鋭い入隅にある）。初期案が保留でも探索は続ける。規則の提案器は、検証できた世代が無いあいだ、保留の結果から適合も未達も決めず、寸法を 1 つだけ動かして確かめられる形を探し、未検証が 3 世代続くと止まる。これは正しい挙動として実カーネルの試験と E2E で確かめる。版 1 で得た結果の回帰試験と、実 AI の応答の記録の再生は、再現のために版 1 を名指しして残す（`bracketDesignFixture(例題, 1)`）。保存した実行記録を検査し直すときは、記録の各段の `trace`（山の位置と要素寸法）から同じ判定を読む。版 2 で適合する形は、リブの付け根に丸みを付けた例題で示す（#420）。

### 5.3 再開・再送・再評価

実行依頼 `request` は `{ requestId, mode: 'resume' | 'reevaluate', generationIds? }`。`requestId` はHostが実行依頼ごとに発行する。`nextDesignWork` が次の表のとおりに対象を決める。

| 場合                                                           | 動作                                                                                                                                                                   |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 再開（`resume`、新しい `requestId`）                           | 現在の評価が無い世代だけ実行する。取消・上限・途中で落ちた世代はここで実行される。上限を変えた後の再開も同じ                                                           |
| 同じ依頼の再送（同じ `requestId`）                             | その `requestId` の終わった評価がある世代は実行せず、追記もしない。その依頼で終わらなかった世代だけ続きを実行する                                                      |
| 明示の再評価（`reevaluate`、新しい `requestId`、世代IDを指定） | 現在の評価があっても実行し、新しい評価IDで末尾に足す。同じ `inputHash` でもよい。以後はそれが現在の評価になる。再読込で場を失った世代の再評価（トラックC）はこれを使う |

- 設計変数の範囲を変えた後、今の範囲に入らない寸法の世代は**範囲外**として履歴に残す（読み込める。評価は失効した履歴のまま）。`nextDesignWork` は範囲外の世代を対象から外し、
  明示の再評価も `out-of-range` で拒否する（既存の `optimizationCandidate` が受け付けない入力を解析に出さない）。範囲外の世代は提案の親にも推薦・採用の対象にもならない。
  `evaluationHistory` の結果に `outOfRange: boolean` を足し、表示で区別する。範囲を戻せば、また対象になる。
- 再評価が取消・上限で終わらなかったときは、試行だけが残り、前回の評価が現在の評価のまま。
- `inputHash` が今の値と違う評価は使わない（古い解の再利用なし）。途中の値は残さない。

### 5.4 試験

- 単体（package の遷移）: 確認済みでない記録の拒否、`started` の予約と1回だけの確定、使った回数が再読込後も同じ、`host-failed` と落ちた実行を上限に数える、再開を繰り返しても上限を超えない、
  上限変更後の再開・同じ依頼の再送・同条件の明示の再評価（それぞれ別の試験）、再評価の取消で前回の評価が残る、未収束の値を保留として残す、求解失敗との区別、失効した評価を使わない、再開で重複実行しない。
- Host の実行（Playground の単体・E2E）: 進捗の順序、取消後に次を出さない、1件あたりの時間の上限、基準CADのハッシュが実行前後で同じ。
- 実カーネル（`*.kernel.test.ts`）: ブラケットの1候補を、手動の `runStudy` と同じ条件で実行した値（変位・応力・反力・各段の要素寸法）と照合する。
  途中に解析失敗の世代を挟む記録から `toOptimizationStudy` → `createOptimizationArtifact` → `prepareOptimization` が通り、点の番号が `studyPointIndex` と合う。

## 6. AIによる寸法変更の提案と再設計（#307）

### 6.1 提案の口と検証

提案器はHostの差し替え口 `DesignProposer = (input: ProposerInput) => Promise<unknown>`。

- 渡すもの: 確認済みの要求、設計変数と範囲、世代ごとの寸法と**現在の評価の検証済みの値だけ**（保留・失効の値は「保留」「失効」として渡し、数値は渡さない）。
  「検証済み」は共有の判定 `verifiedDesignEvaluation` と同じ（実解法の検証済みの実行で、体積は Host のカーネルが測った値）。合成の結果や、再読込の後でまだ体積を測り直していない結果は `unverified` として数値を渡さず、改善の判定にも数えない。反復は始める前に体積を測り直す。
- 受け取るもの（データ）: `{ parent, changes: [{ parameterId, to, reason }], unmet, rationale, predicted }`。
- `validateProposal(record, json)` が次を確かめ、通ったものだけ世代になる。
  - キーは上の5つだけ。要求・材料強度・荷重・範囲・判定を書き換える項目は形として受け付けない。
  - `parent` は現在の評価がある世代。`parameterId` は設計変数だけ、`to` は範囲内の有限値、変更は1件以上。
  - `unmet` は親の現在の評価で実際に未達の制約IDだけ（親が適合なら空で、軽量化の案として扱う）。
  - 既存の世代と同じ寸法（1e-6 mm 以内）は `duplicate`。
- 検証で拒否した提案は `recordRejectedProposal(record, rejection)` で記録に残す。形は `{ at, after: string | null, parent: string | null, proposer, reasons: string[] }`。
  `after` はその時点で最後の世代ID、`reasons` は検証の理由コード（`duplicate`・`out-of-range`・`unknown-variable`・`forbidden-key`・`no-parent`・`malformed`）。
  提案の本文（AIの文章）は保存しない。続けて拒否された回数は「最後の世代の後に並ぶ拒否の数」で、再読込の後も同じ値になる。
- 予測（`predicted`）は世代の `proposal` に残し、実測（`evaluations`）とは別の欄にする。画面でも「予測」「実測」と分けて示す。

### 6.2 提案器の実装（Playground）

- `ai`: 同一オリジンのHostサービス経由でモデルを呼ぶ。モデルは既存のHost設定から選び、特定のモデルに固定しない。鍵はサーバー側だけに置き、ブラウザーに渡さない。未設定なら使えない。出所の名前を `proposer` に残す。抽出器（§3.1）も同じ経路。
  Playground では開発サーバーの Host サービス `scripts/dev/design-ai-host.mjs`（`/__design-ai`）がこれを担う。接続は1つで、要求の抽出（`extract`）と再設計の提案（`propose`）の両方が同じ接続を通る。接続先とモデルはサーバーの環境変数で決める（`DESIGN_AI_PROVIDER`、`DESIGN_AI_MODEL`。鍵は提供元の SDK がサーバーの環境から読む）。問い合わせ文と応答の形（JSON Schema）はサーバー側（`design-ai-prompts.mjs`）に置き、ブラウザーは課題とデータだけを送る。受け付けるのは、このサーバーのページからの、この機械からの要求だけで、1 回に 1 件、サーバーごとの呼び出し回数の上限（`DESIGN_AI_MAX_CALLS`）がある。提供元のエラーは短い符号だけを返す。
  画面側（`apps/playground/src/simulation/design-ai.ts`）は応答を信頼しないデータとして渡す。抽出では、モデルは位置ではなく原文の引用を返し、原文にちょうど1回ある引用だけを位置にして `parseRequirementDraft` に渡す（原文に無い値は「未確定」に残る）。提案では、未達の制約は親の実測から入れ、モデルの申告は使わない。その後 `validateProposal` が検査する。
  `DESIGN_AI_PROVIDER=recorded` は保存した応答を順に返す接続で、モデルを呼ばない。画面でも記録でも「記録の再生」（`proposer` は `recorded:<名前>`）と示し、AI の提案（`ai:<提供元>/<モデル>`）と分ける。
  サービスが未設定・鍵なしのとき、また静的ビルドでは、`ai` は選べるが「使えない」と理由を示し、実行できない（`DesignRunPanel` の `proposers` と `DesignRequirementPanel` の `extractors` に Host が渡す。`useDesignAiOptions`）。
- `rule`: AIを使わない規則の提案器。`origin: 'rule-proposal'` で、AIの案とは表示を分ける。決定的で、同じ記録からは同じ案を出す。
  - 最初の1歩（現在の評価がある世代が1つだけ）: 親が未達なら全設計変数を範囲の幅の25%だけ増やし、親が適合なら全設計変数を幅の12.5%だけ減らす（範囲の端で止める。動かせる変数が無ければ提案なし）。
  - 2歩目以降: 直前の2世代の寸法と実測値の差から、未達の制約を満たす（適合後は質量を減らす）向きに比例で動かす。差が無く比例を取れない変数は、最初の1歩と同じ幅で動かす。
  - 進んだ先が記録にある世代（解析に失敗した世代を含む）と同じ寸法になるときは、同じ親から歩幅を 1/2・1/4・1/8 と縮めた案を出す。どれも既にあれば提案なし。
  - 同じ親からの案が2つ以上、結果を確かめられなかった（保留、または結果なし）ときは、同じ向きに進むのをやめ、設計変数を1つだけ動かす案を出す（#345）。動かす幅は最初の1歩と同じ（次に半分）で、確かめられなかった案であまり動かしていない変数から順に試す。どれも既にあれば、上の歩幅を縮めた案に戻る。
- 提案器に渡す世代の状態（`proposerInput`。`ai`・`rule`・`recorded` に共通、#345）:
  - `evaluated`: 検証済みの結果。実測値、判定、未達の制約を渡す。
  - `held`: 解けたが確かめられなかった結果。判定と安全率は渡さない。`hold` に、保留の理由（`reasons`）、収束を見た指標ごとの最細2段の差と許容値（`convergence: [{ metric, change, tolerance }]`）、最細の段の値（`reference`。検証済みではない参考値）を渡す。
  - `failed`: 結果なし。`failure` に、評価の終わり方（`solve-failed`・`geometry-rejected` など）と理由（`mesh-quality` など）を渡す。数値は渡さない。
  - AI への説明文（`design-ai-prompts.mjs`）は、保留や失敗が「その寸法では確かめられなかった」ことであって設計の良し悪しではないこと、同じ変数を同じ向きに少し動かすだけでは同じ結果になりやすいので別の変数を変えるか大きく動かすことを、一般的な方針として伝える。特定の例題の寸法や特定のモデル向けの指示は書かない。
- `recorded`: 保存した提案の列を順に返す。単体試験とE2Eはこれを使い、外部のモデルに依存しない。実AIでの確認は別に行い、検証記録に分けて書く。
- 出所（`ai`・`rule`・`recorded`）は世代ごとに記録し、画面に明示する。`ai` が失敗・未設定のとき、黙って `rule` に切り替えない。`proposer-unavailable` で止め、利用者が提案器を選び直す。

### 6.3 反復と停止

```
初期案を評価 ─▶ 提案 ─▶ 検証 ─▶ 世代を追加 ─▶ 評価（§5）─▶ 停止条件 ─▶ 提案 …
```

| 停止の理由 `StopReason` | 条件                                                                                                                                                                  |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `generation-limit`      | 世代数が `limits.generations` に達した                                                                                                                                |
| `evaluation-limit`      | `evaluationsUsed(record)`（§2.6）が `limits.evaluations` に達した                                                                                                     |
| `duplicate`             | 最後の世代の後に、検証で拒否された提案（`rejectedProposals`。重複・範囲外・形式違反）が3件並んだ                                                                      |
| `no-improvement`        | 検証済みの結果で、続けて2世代、改善が無い（未達の間は制約違反の合計が減らない。適合後は最軽量の質量が0.5%以上減らない）。結果を確かめられなかった世代は数えない       |
| `not-verified`          | 結果を確かめられない世代（保留、結果なし、未検証）が3世代続いた（#345）。寸法の良し悪しが分かったわけではないので、`no-improvement` と分ける                          |
| `analysis-unsupported`  | 解析方式（板のシェル、結合した複数の物体）が版 2 の検証に未対応で保留になった世代がある（#447）。寸法を変えても同じ理由で保留になるので、次の提案を求めずにすぐ止める |
| `cancelled`             | 利用者の取消                                                                                                                                                          |
| `proposer-unavailable`  | 提案器が使えない・失敗した                                                                                                                                            |

反復の繰り返しも Host の実行（§5.1 の `design-runner.ts`）が持つ。package は純粋関数だけを出す: `validateProposal`、検証済みの提案を世代の入力にする `proposedGeneration(proposal, { origin, name })`（形状検査を通して足すのは §4.2 と同じ Host の `addInspectedGeneration`）、
記録と解決済みの入力から停止の理由を決める `designStopReason(record, resolved)`（`cancelled` と `proposer-unavailable` はHostが渡す）、理由を記録に残す `stopDesignRun`。
Host の入口は `runDesignLoop(ports, proposer, requestId, signal)`。提案を待つ間に要求が変わっていれば、その提案は捨てて止まる。反復を始め直すと、前の停止の理由は最初の保存で消える。

停止後、`recommendDesign` が適合の最軽量を返す。適合が1つも無ければ「適合案なし」と理由（どの制約が最も近かったか）を示し、未達・保留の案を推薦しない。
停止の閾値（3回、2世代、0.5%、確かめられない世代は3世代）は初期値で、要求の `limits` と同じ場所で変えられるようにするかは実装時に決める。

### 6.4 試験

- 単体: 範囲外・未知の変数・要求や強度の書き換え・重複・親なしの提案の拒否。予測と実測の分離。各停止理由。`rule` が評価済みの世代1つだけの記録から最初の案を出し、未達から適合まで進む。範囲を狭めた後、範囲外の世代を再開の対象にも提案の親にもしない。拒否3回の停止が再読込後も同じ。回数の上限で出さなかった行を使った回数に数えず、上限を1つ上げると1件だけ実行できる。適合なし。最軽量の推薦。
- 実カーネル: `recorded` の提案列で、初期案（未達）→ 改善案（適合）→ 軽量化案、に至る実行を再現し、判定の並びと推薦を照合する。
  B5 の時点では、ブラケットの改善案がメッシュ品質の検査で止まる（検証記録の B4「未解決」）。そのため実カーネルの試験は、範囲外の提案の拒否、提案が世代になり形状検査と解法に渡ること、予測と実測の分離、提案が尽きたときの停止までを確かめる。適合に至る並びは #310 で、安全率 2 の例題（`bracketDesignFixture('demo')`）として足した。安全率 3 のままでは示せていない（検証記録の「#310」）。
  提案列（入力）はフィクスチャとしてGitに置く。結果の設計記録は生成物なのでGitに置かず、値とハッシュを検証記録に残す。

## 7. 段と PR

| 段  | Issue | 内容                                   | 先行           |
| --- | ----- | -------------------------------------- | -------------- |
| B0  | —     | この設計                               | —              |
| B1  | #303  | 設計記録の型・検証・判定・合成例・試験 | B0             |
| B2  | #304  | 要求の抽出口・検証・確認画面           | B1             |
| B3  | #305  | ブラケットのフィクスチャ・形状検査     | B1（B2と並行） |
| B4  | #306  | 連続実行・進捗・再開・実カーネル照合   | B2・B3         |
| B5  | #307  | 提案の検証・提案器・反復・実行例       | B4             |

- B1（#303 の型・共通関数・フィクスチャ・試験）を最初に、単独で main へ出す。トラックCは B1 が main に入った後、その合成例で開発を始める。
- B2 以降とトラックCの段PRは共有の統合ブランチに入れ、#310 の後に main への受け入れPRを1本にする。
- 各段は、契約（データ・API）を `docs/autonomous-design/` の契約文書に、結果を `docs/verification/autonomous-design/` に書く。操作は [cad-optimization.md](../cad-optimization.md) に足す。
- PRごとの試験は、変更に関わる単体試験・実カーネル試験と、関わるE2E（デスクトップ・モバイル幅）。
- 触る場所: `simulation-core/src/design-record*.ts`（型・検証・判定・記録の遷移）、`simulation/src/design-*.ts`（1候補の形状検査と評価）、`apps/playground/src/simulation/design-runner.ts`（実行の繰り返し・提案の反復）、`cad-core` のフィクスチャ、`apps/playground/src/simulation/` の新しいパネル。
  既存の `optimization.ts`・`run.ts`・`assessment.ts` は読むだけ。`host.tsx` への差し込みは最小にし、トラックA（#292〜#300）・トラックCと同じ行を触らないようにする。

## 8. 決めたこと（当初の未決事項）

|     | 事項                                                | 案                                                                                                                                                                                      |
| --- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| U1  | Playground の `ai` 提案器・抽出器が呼ぶモデルと経路 | 決定（2026-12-24 レビュー）: 同一オリジンのHostサービス経由。既存のHost設定からモデルを選び、鍵はサーバー側だけ。特定のモデルに固定しない。単体・E2Eは `recorded`、実AIの確認は別に記録 |
| U2  | B・Cの段PRの統合先                                  | 決定: B1 を先に単独で main へ。その後のB・Cは共有の統合ブランチに入れ、#310 の後に受け入れPRを1本                                                                                       |
| U3  | 例題の材料値                                        | 決定: A6061-T6 相当の合成試験値（E 68,900 MPa、ν 0.33、密度 2,700 kg/m³、降伏 275 MPa）。画面と記録に「合成試験値」と明記し、実材の保証値と混同させない                                 |
| U4  | 規則の提案器（`rule`）                              | 決定: 入れる。AI未設定でも一連の操作を試せる。`ai`・`rule`・`recorded` の出所を明示し、AI失敗時に黙って切り替えず利用者が選ぶ                                                           |
| U5  | 採用・却下の記録（§2.8）                            | 決定（2026-12-24 レビュー）: 設計記録に判断履歴を残す。`cadAfter` は保存成功後の版を参照する                                                                                            |
