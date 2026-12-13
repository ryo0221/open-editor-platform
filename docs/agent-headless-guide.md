# Node Host に操作の共通契約を組み込む

[O5b](agent-operations-design.md#71-o5-の拡張paobub-以外の-host-にも開く2026-12-13) のローカル検証用 SDK。外部の Node アプリは公開入口 `@editor-platform/headless` と `@editor-platform/headless/catalog.json` を使う。画面・React ランタイム・ワークスペース内の TypeScript ソースは不要。パッケージは private で、公開・サービス運用の受入は別途行う。

## ビルドと導入

リポジトリのルートで Node 22.13 以上（推奨 24）と npm を使う。初回は次の手順で、存在しない出力先を指定する。

```sh
npm ci
npx --no-install tsc -p scripts/headless
node --test scripts/tests/headless.test.mjs
mkdir -p work
node scripts/headless/build.mjs work/sdk > work/sdk-build.json
npm pack ./work/sdk --ignore-scripts --pack-destination work
```

ビルドは lockfile で固定した esbuild と TypeScript を使い、ESM と型宣言と [O5a カタログ](agent-operations-catalog.json) を同梱する。コードの SHA-256 と依存の内訳は `sdk-build.json` に残す。版上げ検査では、ビルドの第 2 引数に受入済みの前の配布物の `catalog.json` を渡す。指定しない初回ビルドでは版間比較は未実施になる。

外部アプリでは生成された tgz を `npm install --offline --ignore-scripts /absolute/path/to/file.tgz` で導入する。型は TypeScript の NodeNext で解決できる。完全な動作例と拒否例は [外部アプリの試験](../scripts/headless/consumer.mjs) を参照。

```js
import { createHeadless, contentHash, matchesPrepared } from '@editor-platform/headless';
const sdk = await createHeadless({ timeZone: 'Asia/Tokyo' });
const operations = sdk.operationsOf('schedule');
const writable = sdk.writableOf('schedule');
const unavailable = sdk.unavailable;
```

## 入力と操作

`createHeadless` に信頼済みの Host が次のデータを渡す。AI の引数から受け取らない。呼出時に複製して固定し、不足・不正はその種類だけを `unavailable` に理由付きで返す。カタログは全種類の説明用。実行時は権限を照合し、`kinds()` と `operationsOf(kind)` で利用可能な宣言を引く。Review と File の操作は空。操作の入力は宣言の `inputSchema` に従う。

| 種類             | SDK の設定 | 固定する内容                                                                                                                              |
| ---------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| CAD              | kernel     | id と buildHash（sha256 とコロンと小文字の 64 桁）。モデル編集用の識別情報。Host が対応する実体を検証する。形状計算用の実行環境は含めない |
| Schedule         | timeZone   | IANA 時間帯名。端末の既定値への切替は行わない                                                                                             |
| Structured Graph | graph      | native の template と対応する profile 一組。ID・版が一致する profile のみ解決する                                                         |
| React UI         | starter    | 登録情報を含む native 文書。実装コードを読み込まない                                                                                      |

`create(kind, count)` は既定テンプレートで新規作成できる場合に検査済みの初期値を返す。保存版の CAD や Building を要する Simulation・Construction、Host 固有のテンプレート等はこの入口では作れない。作成できない場合は例外で止まる。作成と保存の権限は Host で照合し、保存が成立した後にだけ、その版を操作の元にする。

1. Host が権限を確かめ、読み取った固定版から `{ content, base: { artifactId, versionId, contentHash } }` を作る。ハッシュは `await contentHash(content)` で保存時の値と照合する。
2. `await sdk.prepare(kind, current, { id, summary, operations })` を呼ぶ。各操作は `{ id, version, input }`。ready のときだけ result・diff・record を元の固定版と一緒に保管する。拒否、例外、中断時は部分結果を採らない。
3. 記録は権限付きの Host ストアから取得する。digest は改変検出用で、本人確認や真正性の証明には使えない。本人の意思・権限・最新版を再確認し、現在の SDK と設定で `await sdk.recheck(kind, record, current)` を呼ぶ。ok が true のときに限り、競合を防ぐ条件付き更新の中で保存対象と `await matchesPrepared(record, candidate)` を照合する。false なら保存しない。採否・履歴・Undo・監査は Host が担う。

既存の PreparedRecord.platform にコードのハッシュ、Node・ICU・時間帯データの版、対象種類の Host 入力ハッシュを結び付ける。Graph の resolver は SDK に固定する。他の種類の設定変更では失効させない。実行環境をまたいだ記録再利用には、同じバイト列の配布物と同じ入力を用いる。

## 版と境界

公開 API・操作宣言は非互換なら major、互換な追加は minor、契約を維持する修正は patch とする。版比較は番号の逆行、操作削除、同じ major/minor での schema・書込範囲の変更、同じ major での必須項目追加・範囲縮小などを拒否する。意味、許可する操作型や検証規則の変更はコードレビューでも照合する。廃止前に移行先と期限を公開文書に明記する。native 文書の版は各 Editor の契約に従い、未対応なら停止する。復帰時は適合する保存版・配布物・Host 設定を合わせて戻し、失効した案を再準備する。

この SDK にサーバー・認可・保存・隔離機構は含まれない。信頼できない入力をネットワーク越しに扱う前に [O5c の境界](agent-operations-design.md) に沿った実行隔離、資源制限、認証と利用者ごとの権限検査が必要になる。
