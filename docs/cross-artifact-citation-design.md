# 成果物をまたぐ引用・再利用の契約の設計

状態：**設計案（第 2 版で基本設計は合格）。O1 を実装（15 節）**。第 1 版（260b685）のレビューで基本の構想（U1・U2 とも案 A）は合格。第 2 版で、引用先の利用・解決の文脈・handle の寿命・local Host の永続化と移植・経路ごとの境界・表現の登録・形式ごとの検証と上限を足した。

## 1. 目的と分担

**どの Editor の成果物の固定版の、どの要素でも、別の成果物のどの Editor へ、同じ契約で引用・再利用できる**ようにする。表とスライドの組に限らない（Design・Whiteboard・3D/CAD・Document・動画・漫画・GIS・工程定義など）。

| 層                                     | 受け持つこと                                                                                                                                                                        |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OEP（Editor の package と共通の core） | 引用できる対象の列挙、selector の検証、固定版からの投影（表現を作る）、提供できる組・受け入れられる組の宣言、引用先の挿入・更新・利用のコマンド、要素の対応の比較、表現の形式の検証 |
| Host                                   | 引用元の発見、固定版の解決、権限・公開の境界、handle の発行・解決・保持、使った記録（由来）・依存の索引、投影の保持、移植の許可                                                     |

OEP は認証・組織の方針・AI を持たない（[AGENTS.md](../AGENTS.md)）。認可の方式は Host の責務で、この文書は Host が照合に使える文脈を契約として渡すところまでを決める。OEP の契約は、追加のサーバー無しの local Host（Playground）でも第一級に実装できる形にする。

## 2. いまある契約

| 契約                                                                                                    | 内容                                                                                    | この設計での扱い                                                                            |
| ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| schema 1 の参照付き埋め込み（[参照契約](artifact-references.md)、[設計](artifact-reference-design.md)） | Data の表・chart、Graph を Document・Slide・Design・Whiteboard の画像に。固定・更新連動 | 変えない。新しい契約の `usage: display`・`representation: image` の一つの形として位置づける |
| schema 2・3 の固定引用（値・図、`liveSnapshots`）                                                       | Document・Slide。版の写しを本文に持つ                                                   | 変えない。同じ成果物の中の引用と既存の文書は今のまま読み書きできる                          |
| `references@0-draft`（`list`・`resolve`）                                                               | 保存版の値（有限数）と図（ラベルと安全な画像）                                          | 変えない。Host が新しい契約の部分集合として読み替えられるようにする（6.1）                  |
| `items@0-draft`・`items@1-draft`                                                                        | 項目 ID と参照の欄の data だけの宣言                                                    | 変えない。`target.kind: 'item'` の selector と、依存の辺の元として使う                      |

## 3. 決めたこと

| ID  | 決めたこと                                                                                                                                                                                                                                                                |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| U1  | **新しい add-on の版を足す**：引用元の `references@1-draft`（提供の組・対象の列挙・投影・要素の比較）と、引用先の `citations@0-draft`（受け入れの組・挿入・更新・利用）。`references@0-draft` と既存の保存形式の意味は変えない                                            |
| U2  | **引用先の native content には `{ schemaVersion, citationId, handle }` だけを書く**。handle は Host が発行する不透明で immutable な値。封筒と投影は Host が handle から、引用先と利用目的の文脈を照合して解く（6.5）。条件として 6.4〜6.6・7 節の寿命・永続化・移植を守る |

U2 の理由：成果物のファイルを読める人（ファイルの共有・版管理の履歴など）が、引用元の ID・selector・投影を読めてしまうのを防ぐ。そのかわり、成果物のファイル単独では引用を再現できないので、Host が引用の保管所を持ち、移植の契約（7 節）を守る。成果物をまたがない引用の既存の形（schema 1〜3）は残す。

## 4. 共通の封筒（`CitationEnvelope` schema 1）

Host と Editor の間で渡す形。引用先の native content に丸ごとは書かない（U2）。

```ts
type CitationEnvelope = {
  schemaVersion: 1;
  citationId: string; // 引用先の中の論理の ID
  handle: string; // Host が発行する immutable handle（不透明。何からも作らない）
  destination: { artifactId: string; address: TypedValue }; // 引用先の Editor が宣言した形の安定したアドレス
  source: {
    domain: string;
    artifactId: string;
    versionId: string;
    revision: number;
    contentHash: string;
  };
  target: { kind: string; version: number; selector: unknown }; // selector は引用元の Editor が検証する
  usage: 'display' | 'value' | 'link' | 'derive';
  purposes: ('display' | 'compute' | 'export' | 'edit')[]; // 発行のときに Host が決めた積（15 節）
  representation: RepresentationId; // 9.1
  projector: ProjectorIdentity; // 5 節
  projection: { digest: string; bytes: number; reproducible: boolean };
  dependencies: {
    source: CitationEnvelope['source'];
    target: CitationEnvelope['target'];
    digest: string;
  }[];
};
type TypedValue = { kind: string; version: number; value: unknown };
type RepresentationId = { namespace: string; name: string; version: number };
```

- **handle は immutable**：同じ handle が後から別の封筒を指すことはない。封筒は引用先のアドレスも含むので、どの操作で新しい handle を発行するかは 6.6 で決める。
- `source` の名乗りは既存の `ReferenceSnapshot` と同じ（`versionId`・`revision`・`contentHash`）。
- `dependencies` は投影の計算に要った最小の依存。認可で引き継ぐ依存は Host が別に持つ（OEP は扱わない）。
- 検証：`citationId`・`handle`・ID は空・512 文字超・非文字列を拒否、`digest` は SHA-256 の 16 進、`bytes` は非負整数、未知の欄を拒否、正規の JSON（重複キー・非有限数・`__proto__` などのキーの扱いは既存の参照契約と同じ）。`selector`・`address`・投影の中身は該当 Editor と表現の形式の validator が確かめる（9.2）。

## 5. 投影の実行の契約

```ts
type ProjectorIdentity = {
  package: { id: string; version: string; integrity: string }; // 検証済み package の中身の hash
  runtime: { kind: string; version: string }; // 例：'quickjs'。将来の隔離した binary・streaming の投影器も名乗りで区別する
  adapter: { name: string; version: number };
  recipe: { schema: string; version: number; value: unknown }; // 結果を変えうる設定のすべて（selector 以外）
  requires: { name: string; digest: string }[]; // 実行が必要とした依存（フォント・描画器など）
};
```

- **名乗りが同じなら同じ実行**。同じ版の名でも integrity・依存・レシピが違えば別の名乗り。
- **レシピ**：単位・丸め・時間基準・座標系・カメラ・描画の設定・フォントなど、投影の結果に効く設定と依存をすべて含める。形は canonicalJson で、Editor が宣言した版つきの recipe の schema で検証する。
- **結果は Host が作る**：投影は Host（local Host を含む）が固定版の正本から、宣言した package の関数で作る。Host は結果の digest を自分で計算する。クライアントや AI が出した digest・本体は受け取らない。
- **再表示と再計算を分ける**：保存した投影の bytes がいつでも正本。`reproducible: true` は、同じ名乗りで同じ bytes を作れると package が宣言した投影だけ（決定的な計算）。非決定的な投影（描画器に依存するレンダリング、動画のエンコードなど）は false で、再生成を約束しない。
- 旧い版を最新の adapter で解釈し直さない。名乗りの実行器が使えなければ、保存した bytes を出し、再計算は `projector-unavailable` で断る。
- 利用者の任意のコード、検証していない HTML・JS は実行しない。
- 投影の関数は非同期で、中断（`AbortSignal`）でき、検証済みの bytes を Host が保持する形にする。大容量の streaming（O4）を締め出さない。

## 6. 能力の宣言と利用

### 6.1 引用元（`references@1-draft`）

manifest の宣言（data）：

```ts
manifest.addons.references = {
  version: 'references@1-draft',
  provides: [
    {
      target: { kind: 'artifact', version: 1 },
      usage: 'display',
      representation: { namespace: 'oep', name: 'image-png', version: 1 },
      maxProjectionBytes: 2_000_000,
      reproducible: true,
    },
    {
      target: { kind: 'cell', version: 1 },
      usage: 'value',
      representation: { namespace: 'oep', name: 'quantity', version: 1 },
      maxProjectionBytes: 1024,
      reproducible: true,
    },
  ],
};
```

- **組のまま列挙する**：target × usage × representation の許された組。usage と表現を別々に並べて積を取らない（「画像の表示は許すが native の derive は許さない」を表せるように）。
- 既定の selector `target.kind: 'artifact'`（成果物の全体）を全 Editor が持てる。部分の selector（セル・レイヤー・部品・時間区間・地物・章など）は各 Editor が宣言する。
- package の関数：
  - `listTargets(version, kind, cursor?)`：その版の対象（ID・ラベル・型）を列挙する。
  - `checkSelector(version, target)`：selector を検証する。
  - `project(version, target, usage, representation, recipe, signal)`：投影を作る。
  - `compareTargets(oldVersion, newVersion, target)`：`same`・`changed`・`removed`・`split`・`unknown`。安定した ID と型つきの selector で比べ、名前や座標のあいまいな一致はしない（対応が決まらなければ `unknown`）。
- `references@0-draft` だけの package は、Host が「値（有限数）と図（画像）の表示」の組を持つ引用元として読み替えてよい（`compareTargets` は無いので常に `unknown`）。

### 6.2 引用先（`citations@0-draft`）

```ts
manifest.addons.citations = {
  version: 'citations@0-draft',
  accepts: [
    {
      usage: 'display',
      representation: { namespace: 'oep', name: 'image-png', version: 1 },
      destination: { address: { kind: 'slide-frame', version: 1 }, placement: 'object' },
    },
    {
      usage: 'value',
      representation: { namespace: 'oep', name: 'quantity', version: 1 },
      destination: {
        address: { kind: 'sheet-cell', version: 1 },
        placement: 'input',
        dimensions: ['m'], // 次元は、その次元の calculation-core の単位で書く（m＝長さ、m2＝面積）
      },
    },
  ],
  operations: ['insert', 'update', 'move', 'remove', 'duplicate'], // 6.6 の対応する操作。無いものは拒否
};
```

- 受け入れの組に、挿入先のアドレスの型・置き方・単位の次元を含める。
- package の関数（引用先の Editor のコマンド。それぞれ 1 回の Undo で戻る）：`insert(address, { citationId, handle })`・`update(citationId, handle)`・`move(citationId, address, handle?)`・`remove(citationId)`・`duplicate(citationId, address, { citationId, handle })`。native content に書くのは `{ schemaVersion, citationId, handle }` だけ（U2）。ほかに `withoutCitations(content)`（引用をすべて取り除いた中身）を持ち、Host はコマンドの前後でそれが変わらないこと（引用のほかを変えないこと）を確かめる（どの操作も引用を変えるので、引用を取り除かない関数はこの比べで断られる）。
- 引用先の validator は、`citationId` の重複、handle の形の不正、宣言に無いアドレスの型を拒否する。

### 6.3 照合

- Host は provides と accepts の両方に同じ組（usage・representation）があり、挿入先のアドレスの型・単位の次元が合うときだけ候補に出す。合わなければ `capability` で断る。黙って画像に落とさない。
- 変換が要る組は、変換を明示して宣言した adapter（例：数量を画像にする描画）があるときだけ。変換も 5 節の名乗りに入る。

### 6.4 引用先での利用（表示・計算・編集）

`insert` は置き場所の契約にすぎない。`value`・`link`・`derive` は、引用先の計算・解析・編集が入力として使う。

- 引用先の Editor は、引用を使う場面を目的（`purpose`）で区別する：`display`（描く）、`compute`（計算・解析の入力）、`export`（静的な出力）、`edit`（native を開いて編集・再利用。O4）。
- 計算の入力は、値を写して持たず、`citationId` を指す入力として持つ（例：見積の式の引数に `{ citation: 'c-12' }`）。計算のたびに Host に `purpose: 'compute'` で解決を頼み、9.1 の型つきの投影（単位つき数量など）を受け取る。
- 同じ引用でも、CAD の寸法を見積の計算に使う（`value`・`quantity`）ことと、形状を画像として描く（`display`・`image-png`）ことは別の組で、別の handle になる。
- **解決できない入力をゼロや空の値として計算しない。** 計算は「入力が解決できない」で止め、結果を出さない（前の結果も使わない）。
- Host は、どの目的で、どの固定版・投影の digest を、どの引用先の要素が使ったかを、解決の要求から知れる（由来の記録は Host の責務）。
- `link`・`derive` の詳細（native を開く・独立に編集して由来を保つ）は O4。O1 の型はこれらを表せる形にしておく。

### 6.5 解決の契約（`CitationResolver`）

```ts
type ResolveRequest = {
  handle: string;
  destination: {
    artifactId: string;
    citationId: string;
    address: TypedValue;
    version: { kind: 'saved'; versionId: string } | { kind: 'editing'; generation: number };
  };
  purpose: 'display' | 'compute' | 'export' | 'edit';
};
type ResolveResult =
  | { ok: true; envelope: CitationEnvelope; bytes: Uint8Array } // 14.1。値は別に渡さない
  | { ok: false; reason: 'unavailable' | 'unsupported-purpose' | 'stale' };
interface CitationResolver {
  resolve(request: ResolveRequest, signal: AbortSignal): Promise<ResolveResult>;
  subscribe(notify: (change: { handles: string[] | 'all' }) => void): () => void;
}
```

- Host は、要求の handle が、その引用先の成果物・`citationId`・安定したアドレス・版（保存版なら版、編集中なら編集の世代）と一致するかを、**クライアントの申告ではなく実際の成果物と版から**確かめる。別の成果物・別の要素へ写された handle は一致しない。
- 失敗の理由は、存在を明かさない粗い分類だけ（`unavailable` は「無い」「読めない」「一致しない」を区別しない）。
- 戻り値の投影は、Host が digest を確かめ、9.2 の形式の validator を通したもの。digest が封筒と違えば `unavailable`。
- **非同期の規則**（既存の `ReferenceResolver` と同じ考え方）：要求ごとに文脈（文書・選択・権限の世代）を覚え、応答の時点で文脈が変わっていれば捨てる。古い応答・同じ handle で矛盾する応答・逆行する応答を拒否する。`subscribe` の通知（権限・保持・接続の変化）を受けたら、保持している描画と値を無効にし、解決し直すまで表示・計算・出力に使わない。

負例：別の成果物・要素への handle の転用、解決の途中の文書の切り替え・権限の失効、封筒と違う投影の bytes、未知の handle。どれでも以前の内容を表示・計算・出力に使わない。

### 6.6 handle の寿命（移動・複製・Undo/Redo）

| 操作                      | citationId | handle                                                        |
| ------------------------- | ---------- | ------------------------------------------------------------- |
| 新しい引用                | 新しい     | 新しい                                                        |
| 引用元の版の更新          | 同じ       | 新しい                                                        |
| 位置の変更                | 同じ       | 安定したアドレスが変わるなら新しい。座標だけの変更などは同じ  |
| 複製・貼り付け            | 新しい     | 新しい                                                        |
| 別の成果物へのコピー      | 新しい     | Host が確かめ直して新しい（確かめられなければ貼り付けを断る） |
| Undo/Redo・過去の版の閲覧 | 当時の ID  | 当時の handle                                                 |

- 新しい handle が要る操作は、Editor の編集・検証と、Host の handle の発行・確定を一つの操作として扱う。Host の発行が失敗したら、編集を適用せず、元の編集の状態と履歴を保つ。
- Undo/Redo や過去の版でも、Host による今の利用条件の確認（6.5）を省かない。
- 対応していない操作（`operations` に無いもの）は、黙って handle を流用せず、明示的に断る。

## 7. local Host の保管所と移植

handle の方式では、成果物の native ファイル単独では引用を再現できない。追加のサーバー無しで動く local Host も第一級の利用形態なので、引用の保管所の契約を決める。保管の実装（IndexedDB・ファイルなど）は Host に任せる。

- **通常の native の保存は handle だけ**。封筒・投影は保管所に置く。
- **再起動・再読込**：保管所は永続化し、再読込のあとも保存版と過去の版の引用を同じ digest で再現できる。
- **保持と削除**：最新の下書きから引用を消しても、保持している版・Undo/Redo の履歴・バックアップが要る封筒と投影は消さない。保管所は、それを参照する版・履歴が無くなったものだけを掃除する。保存の失敗・中断・再起動のあとは、確定していない封筒（発行したが成果物の保存に入らなかった handle）を掃除し、確定したものは消さない。
- **欠け**：保管所に handle が無ければ「解決できない」と明示し（6.5 の `unavailable`）、既存のファイルを壊さない・書き換えない。
- **バックアップ・移植**：別の端末・別の Host への移植は、Host が明示的に許したときだけ、必要な封筒・投影・依存の閉包を入れた**移植用の package**（native ファイルとは別のもの）で行う。
- **import**：移植用の package を受け取る側は、handle の衝突、同じ handle で違う封筒、digest、引用元の固定版の名乗りとの整合を確かめる。別の Host で handle の発行し直しが要るなら、それは正規の import の操作（成果物の新しい版を作る）として扱い、保存済みの原本を黙って書き換えない。
- 移植を後の段にする間も、移植用の package の無い移植（native ファイルだけのコピー）は「解決できない引用」として扱い、import が成功したように見せない。

## 8. 経路ごとの境界

既存のどの経路を通っても、handle と引用先の対応、投影の完全性、Host の利用条件を確かめる。O2 で全部を実装しなくてよいが、対応していない経路は明示的に断る。

| 経路                           | O2 の扱い                                                                                                                                       |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 一人の編集（UI）               | 対応。6.4〜6.6                                                                                                                                  |
| headless のコマンド            | 対応。UI と同じ契約（同じ validator・同じ解決）を通す                                                                                           |
| `EditorHostAdapter`・preflight | 対応。保存の前に、native content に handle 以外（封筒・投影）が混ざっていないこと、`citationId` と handle の対応を確かめる                      |
| 共同編集（Authority）          | O2 では断る（新しい形の引用を含む操作を拒否）。対応するときは、Authority の側で handle の発行と確認をし、クライアントの handle や申告を信じない |
| proposal（外部の操作の提案）   | O2 では断る。対応するときは UI と同じ契約を通し、適用の時点で確かめ直す                                                                         |
| native の import・export       | 対応。export は handle だけ。import は 7 節                                                                                                     |
| 静的な出力（HTML・PDF・画像）  | 対応。出力の範囲の引用を `purpose: 'export'` で解決して固定する。解決できない引用を古いキャッシュで出力しない（出力を止めるか、空欄の印）       |
| Undo/Redo                      | 対応。6.6                                                                                                                                       |
| schema 1〜3 の既存の引用       | 今のまま                                                                                                                                        |

## 9. 表現の形式（registry）と検証

### 9.1 表現の形式の登録

Editor の kind（成果物の種類）と、表現の形式（PNG・GLB・単位つき数量など）は別の概念。表現は異なる Editor の間で共有されるので、**共通の representation registry** を kind registry とは別の責務として置く（仕組みは kind registry と同じ作り方でよい）。

- 名前空間・名前・版・schema の同一性で一意。重複登録と未知の形式は拒否する。
- 形式ごとに、必要な意味を規定する：単位と次元・精度（数量）、座標系と単位（3D・GIS）、時間基準とフレーム（動画・アニメーション）、色空間（画像）。数量は既存の `calculation-core` の型を使い、単なる有限数だけで寸法や金額の互換を判定しない。
- 形式の間の変換は、明示した adapter だけ（6.3）。

### 9.2 形式ごとの validator と資源の上限

- 形式ごとに validator を持つ。今の安全な画像投影の規則に加え、vector・3D・動画・構造化データにも、サイズ・依存の数・深さ・実行時間などの上限を形式ごとに決める。
- 宣言の値（`maxProjectionBytes` など）だけでなく、Host の側の上限を強制する（小さい方）。
- 未知の形式、不正な外部 URI、実行できるデータ（スクリプトを含む SVG・HTML など）、非正規の JSON、非有限数・範囲外の数を拒否する。

## 10. 互換

- schema 1 の参照付き埋め込み、schema 2・3 の固定引用、`liveSnapshots`、`references@0-draft`・`items@0/1-draft` の package は、読み・保存・bytes・hash を変えない。
- 引用先の Editor は、旧い形と新しい形（handle）の引用が同じ文書に混じっても読める。旧い形を新しい形へ勝手に書き換えない。
- 成果物をまたぐ引用を旧い形で作るかどうかは Host の方針。OEP の API は、旧い形の作成を今どおり提供する。

## 11. 段（OEP）

| 段  | 内容                                                                                                                                                                                                                                                                                           |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| O1  | 共通の core：封筒・名乗り・組・`ResolveRequest`／`ResolveResult` の型と validator、照合の関数、representation registry と最初の形式（`image-png`・`quantity`）（`@editor-platform/artifact-references` に足す）。add-on の版の token と宣言の検査（`extension-contract`・`extension-runtime`） |
| O2  | Data（引用元：artifact・cell・row・column・table、値と画像）、Document・Slide（引用先：表示と値）の adapter。6.6 の操作、8 節の O2 の経路。Playground の local Host の保管所（7 節の永続化・保持・欠け。移植は拒否で明示）                                                                     |
| O3  | Design（引用元：layer・component）と 3D/CAD（引用元：part・dimension）の adapter。見積などの計算の入力としての `value`                                                                                                                                                                         |
| O4  | 非決定的な投影・大容量の streaming・`link`・`derive`・移植用の package・共同編集と proposal の対応                                                                                                                                                                                             |

O1・O2 が、安全な最小の実装。O3・O4 の拡張は、O1 の型と 8 節の「断る」を変えずに足す。

## 12. 受入（契約の試験）

| ID  | 確かめること                                                                                                                                                                                      |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C1  | 封筒・名乗り・組の validator：未知の欄・不正な ID・digest・bytes・非正規の JSON を拒否                                                                                                            |
| C2  | 組の照合：画像の表示は許すが derive は許さない宣言で、derive を `capability` で断る。挿入先の型・単位の次元が合わないと断る                                                                       |
| C3  | selector の検証は引用元の Editor が行い、宣言に無い kind・version を断る                                                                                                                          |
| C4  | 6.6 の表：各操作で citationId と handle が表のとおりになる。発行の失敗で編集と履歴が元のまま。対応しない操作を断る                                                                                |
| C5  | 投影の名乗り：package の更新、設定や依存が違う同じ名の版、偽造した digest、古い投影器が使えない、のそれぞれで、別の名乗り・拒否・保存 bytes の表示になる。旧い版を最新の adapter で解釈し直さない |
| C6  | `compareTargets`：同じ・変わった・消えた・分かれた・不明。あいまいな一致で `same` にしない                                                                                                        |
| C7  | 引用先の native content に handle 以外（source・selector・投影）が書かれない（保存・preflight・export）。解けない handle は何も明かさずに描く                                                     |
| C8  | 互換：schema 1〜3・`liveSnapshots`・`references@0-draft`・`items@0/1-draft` の既存の試験がそのまま通り、既存の文書の bytes・hash が変わらない                                                     |
| C9  | local Host（Playground）で、追加のサーバー無しに、同じセッションに加えて再起動・再読込のあとも、過去の版の引用を同じ digest で再現できる                                                          |
| C10 | 6.5 の負例：別の成果物・要素への handle の転用、解決の途中の文書の切り替え・権限の失効（通知）、封筒と違う bytes、未知の handle。以前の内容を表示・計算・出力に使わない                           |
| C11 | 6.4：解決できない計算の入力で、計算が止まり、ゼロや空の値で結果を出さない。同じ引用元の表示と計算が別の組・別の handle になる                                                                     |
| C12 | 7 節：最新の下書きから消しても、保持版・Undo の履歴が要る投影は消えない。保管所の欠けで、ファイルを壊さず「解決できない」。native ファイルだけのコピーを import 成功に見せない                    |
| C13 | 8 節：共同編集・proposal の経路で新しい形の引用を含む操作を断る。静的な出力で解決できない引用を古いキャッシュで出さない                                                                           |
| C14 | 9 節：未知の形式・重複登録・不正な URI・スクリプトを含む SVG・非有限数を拒否。Host の上限が宣言より小さければ Host の上限で断る。単位の次元が違う数量を互換と判定しない                           |

O2 の受入の結果は [O2 の受入の記録](verification/cross-artifact-citations-o2/README.md) にある。

## 13. 未決

- 大容量の投影の streaming の口と、検証済みの bytes の分割保持（O4）。O1 の投影の関数は非同期・中断・Host による保持を前提にしておく。
- 移植用の package の形式（O4）。それまでは 7 節の「解決できない」で扱う。
- 共同編集で handle を発行する Authority の口（O4）。

## 14. O1 で閉じる実装の契約（第 2 版のレビュー）

基本設計は合格（第 2 版のレビュー）。以下は O1 の型と受入の試験に入れ、O2 の受入の前に閉じる。

### 14.1 保存した bytes と、使う値の完全性

`TypedProjection` の `value` を別に渡すと、digest の文字列だけ封筒と同じにして値を差し替えられる（保存は 12 mm なのに 20 mm を返す）。そこで：

- representation registry の各形式に、digest の対象となる**正確な bytes**、JSON 系の canonical encoding、decode と検証の規則を置く。
- 解決の結果は `{ envelope, bytes }` とし、利用する値は OEP の共通の境界（`verifyProjection(envelope, bytes)`）が、検証した bytes から復元したものだけにする。別に渡された `value` を信じない。復元した値は凍結した immutable な値として渡す。
- 解決が成功したとき、共通の境界は次を確かめる：要求の handle・citationId・引用先と封筒の一致、representation の完全な一致、bytes の長さ・digest・形式の validator。Host は認可を、OEP の共通の境界は整合を受け持つ。
- どれかが合わなければ失敗。旧い投影を成功として扱わない。

### 14.2 handle の発行と、利用した結果の確定

読み取りの口（6.5）に加えて、発行と確定の口を決める。

```ts
type IssueRequest = {
  operationId: string; // 冪等の鍵
  destination: {
    artifactId: string;
    citationId: string;
    address: TypedValue;
    base: { generation: number };
  };
  source: CitationEnvelope['source'];
  target: CitationEnvelope['target'];
  usage: CitationEnvelope['usage'];
  representation: RepresentationId;
};
type IssueResult =
  | { ok: true; handle: string; envelope: CitationEnvelope }
  | { ok: false; reason: 'unavailable' | 'capability' | 'conflict' };
interface CitationIssuer {
  issue(request: IssueRequest, signal: AbortSignal): Promise<IssueResult>; // 候補の handle（未確定）
  commit(operationId: string, savedVersion: string): Promise<void>; // 引用先の版の保存に入ったら確定
  discard(operationId: string): Promise<void>; // 編集の失敗・中断で破棄
}
```

- 発行した handle は**候補**で、引用先の版の保存（`EditorHostAdapter` の保存と preflight）に入ったときに確定する。確定していない handle は、ほかの確定した版の根拠にしない。
- Editor のコマンドは、発行を頼んだときと同じ base（編集の世代）に適用する。世代が変わっていれば `conflict` で、元の content と Undo の履歴を保つ。コマンドや保存が失敗したら `discard`。
- 同じ `operationId` の再送は同じ結果を返す。発行と保存の間の再起動では、保存に入らなかった候補を掃除する（7 節）。
- **capture**：計算と静的な出力は、対象の範囲の引用（各 handle・固定版・digest）を一度の capture に束ねる。結果を採用・公開する**直前**に、文脈・世代・Host の利用条件をもう一度確かめる。複数の引用の解決の途中で一つでも失効したら、全体を止める。
- 由来：Host への通知で、「解決した」（`resolve`）と「結果に使って確定した」（capture の採用）を区別できるようにする。
- 既存の `EditorHostAdapter`・preflight・capture・proposal の適用前の確認の考え方を使い、保存や履歴の仕組みを二重に作らない。

### 14.3 usage と purpose、数量の意味、アドレスの版

- **usage と purpose の対応**：既定で拒否する共通の表を置き、能力の組で広げる場合だけ明示する。Host の追加の制限と積をとる。

| usage     | 既定で許す purpose             |
| --------- | ------------------------------ |
| `display` | `display`・`export`            |
| `value`   | `display`・`compute`・`export` |
| `link`    | `display`・`edit`（O4）        |
| `derive`  | `edit`（O4）                   |

表示のために許された投影を `compute`・`edit` に流用しない。

- **数量**：次元が合うだけでは足りない。単位・倍率・精度、必要なら通貨を、変換を明示して確かめる（`calculation-core` の型。変換は宣言した adapter だけ）。
- **アドレスの版**：`destination.address` の `TypedValue.kind`・`version` を、accepts の `addressKind` と版つきで照合する。

### 14.4 受入に足すもの

| ID              | 確かめること                                                                                                                                           |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| C10 に追加      | digest は正しいが値または representation が違う／decode した可変の object を書き換える／長さが違う。どれも失敗で、旧い投影を成功にしない               |
| C4・C9 に追加   | 発行のあとのコマンドの失敗・保存の失敗、同時の編集（`conflict`）、同じ再送、発行と保存の間の再起動                                                     |
| C11・C13 に追加 | 計算の途中・出力の途中の失効と文書の切り替えで、結果を採用・公開しない。複数の引用の一つが失効しても全体を止める                                       |
| C15             | usage と purpose：`display` で許された投影を `compute` に使えない。数量の単位・倍率・通貨の違いを互換と判定しない。アドレスの版が accepts と違えば断る |
| C16（O2）       | 共同編集・proposal・移植の拒否は、操作の名前ではなく、引用を含む既存の content と操作のあとの content を検査して判断する                               |
| C17（O3）       | Design と 3D/CAD の引用。画像の引用に加えて、数量を見積に使う経路を必須とする                                                                          |

## 15. O1 の実装

| 置き場所                                         | 中身                                                                                                                                                                                                                                                                   |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@editor-platform/artifact-references/citations` | 封筒・名乗り・組・`ResolveRequest`／`ResolveResult`・`IssueRequest`／`IssueResult`・`CitationResolver`／`CitationIssuer` の型と validator、usage×purpose の表、照合（`matchCitation`）、`verifyProjection`、数量の利用（`useQuantity`）、capture（`captureCitations`） |
| `artifact-references` の `representations.ts`    | representation registry と最初の形式 `oep/image-png@1`・`oep/quantity@1`                                                                                                                                                                                               |
| `extension-contract`・`extension-runtime`        | `references@1-draft`・`citations@0-draft` の token・宣言の型・宣言の検査                                                                                                                                                                                               |

O1 で決めたこと：

- **purpose は狭めるだけ**：組の `purposes` と Host の制限は、14.3 の表との積をとる。表に無い purpose を足す宣言は拒否する（広げる口は、必要になった段で足す）。
- **purpose を handle に結ぶ**：Host は発行のときに、表 ∩ 引用元の組 ∩ 引用先の組 ∩ Host の制限（`issuedPurposes`）を封筒の `purposes` に書く。封筒は immutable なので、引用元の制限は解決・capture まで引き継がれる。`verifyProjection` は、封筒の `purposes` ∩ 引用先の組 ∩ そのときの Host の制限で確かめる（どれも狭めるだけ）。照合（`matchCitation`）は、両方の組に共通の purpose が無ければ断る。
- **数量の bytes**：`{ amount, scale, unit }` の canonical JSON（UTF-8）だけ。`amount` は calculation-core の正規の decimal の文字列、`scale` は精度（小数の桁。`amount` はこれより細かくない）、`unit` は calculation-core の単位。空白・キーの順・重複キー・未知の欄は拒否する（同じ数量に二つの bytes と digest を作らない）。
- **数量の次元**：accepts の `dimensions` は、その次元の calculation-core の単位で書く（`m`・`m2`・`currency:JPY:0`）。利用（`useQuantity`）は、同じ単位で精度が足りるときだけそのまま。単位や精度が違えば、丸めを明示した変換が要る。通貨は通貨の符号と桁で別の次元。
- **PNG**：静的な PNG（sRGB）だけ。O1 の検査は**構造の検査**で、chunk の CRC・IHDR が先頭・IDAT がある・IEND で終わり後ろに何も無いことを確かめる。chunk は `IHDR`・`PLTE`・`IDAT`・`IEND`・`sRGB`・`tRNS`・`bKGD`・`pHYs` だけを許し、色の意味を変える chunk（`iCCP`・`gAMA`・`cHRM`・`cICP`・`mDCV`・`cLLI`）、アニメーション、文字の metadata を拒否する。画素の値はいつも sRGB として読む。IDAT が実際に復号できるかは、描画・静的な出力の境界（O2）で確かめ、復号できない画像は「解決できない」として扱い、成功として採用しない。上限は 4 MiB・一辺 4096 px・16M 画素。値は検証した bytes の `data:image/png;base64,` だけ。
- **アドレスの版**：accepts の `destination.address` は `{ kind, version }`。封筒と要求のアドレス（`TypedValue`）の kind と version で照合し、値は canonical に一致を確かめる。
- **verifyProjection**：長さを標準の getter で読んで上限（形式と Host の小さい方）と封筒の bytes 数を確かめてから、`new Uint8Array(…)` で標準の独立した配列に複製する（派生型の `slice`・`length` は使わない。Node の `Buffer#slice` は元と共有する view）。その複製に SHA-256・形式の validator をかけ、復元した値を凍結して返す。失敗の理由は `unavailable`・`unsupported-purpose`・`capability` だけ。
- **capture**：同じ handle が一度の capture の中で違う封筒で返れば、全体を `inconsistent` で止める（同じ封筒での再利用は可）。件数（256）と投影の bytes の合計（32 MiB）に上限を置き、Host は下げるだけできる。超えたら全体を `limit` で止め、部分の結果を返さない。capture・セッション・保存版をまたぐ handle の不変性は Host の責務（O2 の試験で確かめる）。
- **登録**：package の関数（投影・引用先のコマンド）の型は O2 で決める。それまで、新しい add-on を宣言した package の登録は断る（宣言は読めて照合に使える）。`references@0-draft` は今のまま。

O1 で入れた受入の試験：C1、C2、C3（宣言に無い kind・version を照合で断る部分。selector の検証は O2 の adapter）、C5（名乗りの validator の部分）、C10 と 14.4 の追加、C11・C13 の capture の部分（同じ handle の矛盾・上限を含む）、C14、usage×purpose（14.3。引用元の制限の引き継ぎを含む）。C4・C6〜C9・C12 は O2 以降。

## 16. O2 の計画

O2 は、Data を引用元、Slide と Document を引用先として、追加のサーバー無しの local Host（Playground）で、成果物をまたぐ引用を一通り動かす段。O1 の型と 8 節の「断る」は変えない。

### 16.1 段

統合 branch `feat/cross-citations-o2` に段ごとの PR を入れ、全体を一つの受入の PR で main に入れる。

| 段  | 内容                                                                                                                                                                                                                                                                                                                                                                   |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| O2a | package の関数の契約：引用元（`listTargets`・`checkSelector`・`project`・`compareTargets`）と引用先（`insert`・`update`・`move`・`remove`・`duplicate`、native には `{ schemaVersion, citationId, handle }` だけ）の型。`extension-runtime` の登録（O1 で断っていたもの）を、宣言と関数の一致・凍結した呼び出し・中断を確かめて開く。headless のコマンドも同じ口を通す |
| O2b | Data の引用元：target `artifact`・`view`（表）・`row`・`column`・`cell`。`cell` は `value`（`oep/quantity@1`）、ほかは `display`（`oep/image-png@1`）。画像は既存の表・グラフの SVG を、固定した resvg-wasm とフォントで PNG にする（その digest を `requires` に入れ、`reproducible: true`）。`compareTargets` は行・列・表示の安定した ID で比べる                   |
| O2c | Playground の local Host：引用の保管所（IndexedDB。封筒・投影の bytes・候補／確定・保持の参照）、`CitationIssuer`（発行のときに `issuedPurposes` と引用元のサイズの上限を適用）、`CitationResolver`（権限・成果物・版の照合、変化の通知）。再読込・保持・欠け（C9・C12）。移植用の package は断り、native だけのコピーは「解決できない」                               |
| O2d | Slide の引用先：表示（画像の object）と値（text）。6.6 の操作と Undo、`preflight`（native に handle 以外が無いこと・citationId と handle の対応）、描画の境界での PNG の実際の復号、PPTX・PDF の出力（`purpose: 'export'` の capture）                                                                                                                                 |
| O2e | Document の引用先：block の図と inline の値。O2d と同じ契約。HTML・PDF・DOCX の出力                                                                                                                                                                                                                                                                                    |
| O2f | 断る経路（共同編集・proposal で新しい形の引用を含む操作を拒否）、互換（schema 1〜3・`liveSnapshots`・`references@0-draft`・`items` の試験と bytes・hash が変わらない）、e2e（desktop・mobile）、受入の記録                                                                                                                                                             |

### 16.2 受入

O2 の受入は C4・C6〜C9・C12、C11・C13 の UI・出力の部分、それに O1 の再レビューから引き継いだ次の 5 点：

1. placement の宣言と実際の挿入先が合わなければ断る（object の組で text に入れない）。
2. 非同期の解決・発行・計算・出力で、入力と対象の版を固定し、対象の変更・権限の失効では古い結果を採用しない。確定の直前に照合し直す。
3. PNG の実際の復号を描画・静的な出力の境界で確かめ、復号できない画像を成功として扱わない。
4. Host が、セッション・保存版をまたいで handle の不変性を守り、発行・保存・復旧（再起動）で整合する。
5. 発行のときに、引用元の組の `maxProjectionBytes` と `purposes` を確実に適用する。

### 16.3 決めたこと

- **U3 Data の数量の単位：案 A**（2026-12-04）。列に任意の `unit`（calculation-core の単位）を足す。新しい schema にし、既存の文書の bytes は変えない。通貨の列は `currency:<符号>:<桁>` として読む。単位の無い数の列は無次元（`dimensionless`）。案 B（列は変えず、通貨と無次元の数だけを引用できる）は採らない。
