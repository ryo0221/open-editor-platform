# 成果物をまたぐ引用・再利用の契約の設計（S0）

状態：**設計案（レビュー待ち）**。実装なし。Host 側の設計（認可・固定版・受領記録・由来・依存の追跡）は [PaoBub #984](https://github.com/ryo0221/paobub/pull/984)（`docs/design/cross-project-references.md`、3 回目のレビューで基本設計は合格）にあり、ここでは繰り返さない。この文書は、そのうち OEP が持つ部分（S0）を決める。

## 1. 目的と分担

**どの Editor の成果物の固定版の、どの要素でも、別の成果物のどの Editor へ、同じ契約で引用・再利用できる**ようにする。表とスライドの組に限らない（Design・Whiteboard・3D/CAD・Document・動画・漫画・GIS・工程定義など）。

| 層                                     | 受け持つこと                                                                                                                                                |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OEP（Editor の package と共通の core） | 引用できる対象の列挙、selector の検証、固定版からの投影（表現を作る）、提供できる組・受け入れられる組の宣言、引用先の挿入・更新のコマンド、要素の対応の比較 |
| Host                                   | 引用元の発見、固定版の解決、権限・公開の境界、handle の発行と解決、受領記録・由来・依存の索引、投影の保持                                                   |

OEP は認証・組織の方針・AI を持たない（[AGENTS.md](../AGENTS.md)）。OEP の契約は、追加のサーバー無しの local Host（Playground）でも実装できる形にする。

## 2. いまある契約

| 契約                                                                                                    | 内容                                                                                    | この設計での扱い                                                                            |
| ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| schema 1 の参照付き埋め込み（[参照契約](artifact-references.md)、[設計](artifact-reference-design.md)） | Data の表・chart、Graph を Document・Slide・Design・Whiteboard の画像に。固定・更新連動 | 変えない。新しい契約の `usage: display`・`representation: image` の一つの形として位置づける |
| schema 2・3 の固定引用（値・図、`liveSnapshots`）                                                       | Document・Slide。版の写しを本文に持つ                                                   | 変えない。同じ成果物の中の引用と既存の文書は今のまま読み書きできる                          |
| `references@0-draft`（`list`・`resolve`）                                                               | 保存版の値（有限数）と図（ラベルと安全な画像）                                          | 変えない。Host が新しい契約の部分集合として読み替えられるようにする（6 節）                 |
| `items@0-draft`・`items@1-draft`                                                                        | 項目 ID と参照の欄の data だけの宣言                                                    | 変えない。`target.kind: 'item'` の selector と、依存の辺の元として使う                      |

## 3. 決めること

### U1：add-on の版（推奨：A）

| 案            | 内容                                                                                                                                                                                                 |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A（推奨）** | 新しい add-on の版を足す：引用元の `references@1-draft`（提供の組・対象の列挙・投影・要素の比較）と、引用先の `citations@0-draft`（受け入れの組・挿入・更新）。`references@0-draft` の意味は変えない |
| B             | `references@0-draft` を広げる                                                                                                                                                                        |

A の理由：`items@0-draft` → `items@1-draft` と同じく、既存の宣言の意味を変えずに足せる。0-draft だけを宣言した package は今のまま動く。

### U2：引用先の成果物に何を書くか（推奨：A）

| 案            | 内容                                                                                                                                                  |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| **A（推奨）** | 引用先の native content には `{ schemaVersion, citationId, handle }` だけを書く。封筒と投影は Host が handle から解く。表示は Host が解いた投影で描く |
| B             | 封筒と小さな投影を本文に書く                                                                                                                          |

A の理由：成果物のファイル（Git など）の読み手が、引用元の ID・selector・投影を読めてしまうのを防ぐ（Host 側の設計 §6.1・§14）。local Host は、自分の保管所（ブラウザの保存・ファイル）で handle を解けばよい。成果物をまたがない引用の既存の形（schema 1〜3）は残す。

## 4. 共通の封筒（`CitationEnvelope` schema 1）

Host と Editor の間で渡す形。引用先の native content に丸ごとは書かない（U2）。

```ts
type CitationEnvelope = {
  schemaVersion: 1;
  citationId: string; // 引用先の中の論理の ID（編集で動かしても同じ）
  handle: string; // Host が発行する immutable handle（不透明。何からも作らない）
  destination: { artifactId: string; address: TypedValue }; // 引用先の Editor が宣言した形のアドレス
  source: {
    domain: string;
    artifactId: string;
    versionId: string;
    revision: number;
    contentHash: string;
  };
  target: { kind: string; version: number; selector: unknown }; // selector は引用元の Editor が検証する
  usage: 'display' | 'value' | 'link' | 'derive';
  representation: { kind: string; version: number; schema: string };
  projector: ProjectorIdentity; // 5 節
  projection: { digest: string; bytes: number; reproducible: boolean };
  dependencies: {
    source: CitationEnvelope['source'];
    target: CitationEnvelope['target'];
    digest: string;
  }[];
};
type TypedValue = { kind: string; version: number; value: unknown };
```

- **handle は immutable**：同じ handle が後から別の封筒を指すことはない。引用の更新（新しい版へ）は新しい handle を発行し、`citationId` はそのまま。旧い版の成果物は旧い handle を持ち、旧い投影を出す。
- `source` の名乗りは既存の `ReferenceSnapshot` と同じ（`versionId`・`revision`・`contentHash`）。
- `dependencies` は投影の計算に要った最小の依存。認可で引き継ぐ依存は Host が別に持つ（OEP は扱わない）。
- 検証：`citationId`・`handle`・ID は空・512 文字超・非文字列を拒否、`digest` は SHA-256 の 16 進、`bytes` は非負整数、未知の欄を拒否。`selector`・`address`・投影の中身は該当 Editor の validator が確かめる。

## 5. 投影の実行の契約

```ts
type ProjectorIdentity = {
  package: { id: string; version: string; integrity: string }; // 検証済み package の中身の hash
  runtime: { kind: string; version: string }; // 例：'quickjs'。将来の隔離した binary・streaming の投影器も名乗りで区別する
  adapter: { name: string; version: number };
  recipe: unknown; // 結果を変えうる設定のすべて（selector 以外）：単位・丸め・時間基準・カメラ・描画の設定・フォントなど
  requires: { name: string; digest: string }[]; // 実行が必要とした依存（フォント・描画器など）
};
```

- **名乗りが同じなら同じ実行**。同じ版の名でも integrity・依存・レシピが違えば別の名乗り。
- **結果は Host が作る**：投影は Host（local Host を含む）が固定版の正本から、宣言した package の関数で作る。Host は結果の digest を自分で計算する。クライアントや AI が出した digest・本体は受け取らない。
- **再表示と再計算を分ける**：保存した投影の bytes がいつでも正本。`reproducible: true` は、同じ名乗りで同じ bytes を作れると package が宣言した投影だけ（決定的な計算）。非決定的な投影（描画器に依存するレンダリング、動画のエンコードなど）は false で、再生成を約束しない。
- 旧い版を最新の adapter で解釈し直さない。名乗りの実行器が使えなければ、保存した bytes を出し、再計算は `projector-unavailable` で断る。
- 利用者の任意のコード、検証していない HTML・JS は実行しない。投影の画像は今の安全な画像投影の規則に従う。

## 6. 能力の宣言（`references@1-draft`・`citations@0-draft`）

### 6.1 引用元（`references@1-draft`）

manifest の宣言（data）：

```ts
manifest.addons.references = {
  version: 'references@1-draft',
  provides: [
    {
      target: { kind: 'artifact', version: 1 },
      usage: 'display',
      representation: { kind: 'image', version: 1, schema: 'png' },
      maxProjectionBytes: 2_000_000,
    },
    {
      target: { kind: 'cell', version: 1 },
      usage: 'value',
      representation: { kind: 'number', version: 1, schema: 'finite' },
      maxProjectionBytes: 1024,
    },
  ],
  reproducible: ['…'], // 決定的な組（provides の添字か組の名）
};
```

- **組のまま列挙する**：target × usage × representation の許された組。usage と表現を別々に並べて積を取らない（「画像の表示は許すが native の derive は許さない」を表せるように）。
- 既定の selector `target.kind: 'artifact'`（成果物の全体）を全 Editor が持てる。部分の selector（セル・レイヤー・部品・時間区間・地物・章など）は各 Editor が宣言する。
- package の関数：
  - `listTargets(version, kind, cursor?)`：その版の対象（ID・ラベル・型）を列挙する。
  - `checkSelector(version, target)`：selector を検証する。
  - `project(version, target, usage, representation, recipe)`：投影を作る。
  - `compareTargets(oldVersion, newVersion, target)`：`same`・`changed`・`removed`・`split`・`unknown`。安定した ID と型つきの selector で比べ、名前や座標のあいまいな一致はしない（対応が決まらなければ `unknown`）。
- `references@0-draft` だけの package は、Host が `{ value（有限数）, figure（画像） }` の組を持つ引用元として読み替えてよい（`compareTargets` は無いので常に `unknown`）。

### 6.2 引用先（`citations@0-draft`）

```ts
manifest.addons.citations = {
  version: 'citations@0-draft',
  accepts: [
    {
      usage: 'display',
      representation: { kind: 'image', version: 1, schema: 'png' },
      destination: { addressKind: 'slide-frame', placement: 'object' },
    },
    {
      usage: 'value',
      representation: { kind: 'number', version: 1, schema: 'finite' },
      destination: { addressKind: 'document-text', placement: 'inline', units: ['*'] },
    },
  ],
};
```

- 受け入れの組に、挿入先のアドレスの型・置き方・単位を含める。
- package の関数（引用先の Editor のコマンド。1 回の Undo で戻る）：
  - `insert(address, { citationId, handle })`：引用を入れる。native content に書くのは `{ schemaVersion, citationId, handle }` だけ（U2）。
  - `update(citationId, handle)`：同じ引用を新しい handle に替える。
  - `remove(citationId)`。
- 表示は Host の `resolve(handle)` が返す投影で描く。解けない handle は、ID・名前・版を出さない「表示できない引用」で描く（存在も示さない）。
- 引用先の validator は、`citationId` の重複、handle の形の不正、宣言に無いアドレスの型を拒否する。

### 6.3 照合

- Host は provides と accepts の両方に同じ組（usage・representation）があり、挿入先のアドレスの型・単位が合うときだけ候補に出す。合わなければ `capability` で断る。黙って画像に落とさない。
- 変換が要る組は、変換を明示して宣言した adapter（例：数を画像にする描画）があるときだけ。変換も 5 節の名乗りに入る。

## 7. 互換

- schema 1 の参照付き埋め込み、schema 2・3 の固定引用、`liveSnapshots`、`references@0-draft`・`items@0/1-draft` の package は、読み・保存・bytes・hash を変えない。
- 引用先の Editor は、旧い形と新しい形（handle）の引用が同じ文書に混じっても読める。旧い形を新しい形へ勝手に書き換えない。
- Host が成果物をまたぐ引用を旧い形で作らないことは、Host の側の条件（PaoBub の設計 §6.1）。OEP の API は、旧い形の作成を今どおり提供する。

## 8. 段（OEP）

| 段  | 内容                                                                                                                                                                                                                                  |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| O1  | 共通の core：`CitationEnvelope`・`ProjectorIdentity`・組の型と validator、照合の関数（`@editor-platform/artifact-references` に足す）。add-on の版の token と宣言の検査（`@editor-platform/extension-contract`・`extension-runtime`） |
| O2  | Data（引用元：artifact・cell・row・column・table、値と画像）、Document・Slide（引用先：値と画像）の adapter。Playground の local Host の handle の保管所                                                                              |
| O3  | Design（引用元：layer・component）と 3D/CAD（引用元：part・dimension）の adapter（Host 側の S3）                                                                                                                                      |
| O4  | 非決定的な投影・大容量・link・derive（Host 側の S4）                                                                                                                                                                                  |

Host 側の S1（PaoBub）は O1・O2 を使う。

## 9. 受入（S0 の契約の試験）

| ID  | 確かめること                                                                                                                                                                                      |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C1  | 封筒・名乗り・組の validator：未知の欄・不正な ID・digest・bytes を拒否                                                                                                                           |
| C2  | 組の照合：画像の表示は許すが derive は許さない宣言で、derive を `capability` で断る。挿入先の型・単位が合わないと断る                                                                             |
| C3  | selector の検証は引用元の Editor が行い、宣言に無い kind・version を断る                                                                                                                          |
| C4  | handle の不変：更新で新しい handle、旧い版の成果物は旧い handle と旧い投影                                                                                                                        |
| C5  | 投影の名乗り：package の更新、設定や依存が違う同じ名の版、偽造した digest、古い投影器が使えない、のそれぞれで、別の名乗り・拒否・保存 bytes の表示になる。旧い版を最新の adapter で解釈し直さない |
| C6  | `compareTargets`：同じ・変わった・消えた・分かれた・不明。あいまいな一致で `same` にしない                                                                                                        |
| C7  | 引用先の native content に handle 以外（source・selector・投影）が書かれない。解けない handle は何も明かさずに描く                                                                                |
| C8  | 互換：schema 1〜3・`liveSnapshots`・`references@0-draft`・`items@0/1-draft` の既存の試験がそのまま通り、既存の文書の bytes・hash が変わらない                                                     |
| C9  | local Host（Playground）で、追加のサーバー無しに C1〜C7 の流れが動く                                                                                                                              |

## 10. 未決

- 表現の型（`representation.kind`・`schema`）の登録の置き場：kind registry（[設計](kind-registry-design.md)）に寄せるか、add-on の中に閉じるか。推奨は kind registry（domain の型と同じ管理）。
- `recipe` の canonical な形（canonicalJson でよいか、Editor ごとの schema を要るか）。推奨は canonicalJson と、Editor が宣言する recipe の schema の検査。
- 大容量の投影の streaming の口（O4 で決める）。
