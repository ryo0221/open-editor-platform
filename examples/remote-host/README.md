# Remote MCP と本人確認画面をローカルで試す

[O5c の計画](../../docs/agent-operations-design.md)と[認証・保存・実行の設計](../../docs/remote-host-design.md) に沿った単一プロセスの検証用 Host。TLS で 127.0.0.1 にだけ bind する。外部サービスへの接続用にこのサーバーを公開しない。

## 依存と試験

Linux x86-64、Node.js 24.22、OpenSSL、util-linux の prlimit、bubblewrap（非特権の名前空間が使用可能）、Chromium を使う。ビルドと試験はルートが管理する esbuild と @playwright/test、SDK のビルド依存を使う。Host の実行依存と認可試験用の依存はこの見本の package.json で管理する。リポジトリのルートから実行。

```sh
npm ci --ignore-scripts
cd examples/remote-host
npm ci --ignore-scripts
npm test
# 画面も検査する場合はこちらを選ぶ
CHROMIUM_PATH=/usr/bin/chromium npm run test:browser
```

- build.mjs は [O5b の SDK](../../docs/agent-headless-guide.md) と実行用ファイルをルートの work/remote-host に生成する。動作中の Host と同じ作業場所でビルドし直さない。
- check.mjs は期限付きのテスト鍵、自己署名証明書、一時 DB で公式 MCP クライアントから HTTPS を検査する。browser-check.mjs はスライドの PC 幅とスマホ幅で採用、再編集、再読込、Undo を試す。証明書エラーを許すのはこのローカル画面試験だけ。
- oauth-check.mjs は別のオフライン契約試験。Cloudflare の OAuth ライブラリを使い、WorkerEntrypoint と KV は Node 内で代替する。認証と本人同意は仮定。PKCE 違反とコード再使用の 400、CIMD 無効の警告は想定。実際の Workers、KV の伝播、OIDC、外部クライアント、下記の Host との結合は検証しない。
- [OAuth と MCP の読み取りの結合試験](edge/README.md#oauth-から-mcp-の読み取りまで) は、ローカル Worker で検証した委任を使い、公式クライアントから参照 Host の一覧・固定版・履歴を検査する。以下の HTTPS 入口への追加設定は不要。
- [OAuth と本人採用の結合試験](edge/README.md#oauth-で作成し本人が採用する結合試験) は同じ操作・確認画面を使い、パスキーで確認した本人だけが変更案を採用・拒否・Undo できることを試す。

## 手元の接続

リポジトリの外の本人専用ディレクトリ（0700）に次を用意する。ファイルは 0600。秘密を Git、ログ、URL、MCP の引数に入れない。

- tls.key、tls.crt は 127.0.0.1 用の鍵とクライアントが信頼する証明書。store.key は無作為の 32 バイトで、DB と一緒に保持する。
- access.json は次のレコードの配列。各役に別々の 32 バイトの乱数を 64 桁の hex 文字列にしたキーを発行し、その文字列の SHA-256 を hex で登録する。expires は Unix 時刻のミリ秒に置換する。失効時には取り除き、再発行ではキーを変更する。id は同じ所有者と役で一意に管理する。

```json
[
  {
    "owner": "demo",
    "id": "assistant",
    "role": "agent",
    "sha256": "<hash A>",
    "scope": "*",
    "create": true,
    "expires": 0
  },
  {
    "owner": "demo",
    "id": "person",
    "role": "human",
    "sha256": "<hash B>",
    "scope": "*",
    "create": false,
    "expires": 0
  }
]
```

`npm run build` の後、`node server.mjs /path/to/private-directory` を実行。既定は https://127.0.0.1:8443/mcp の Streamable HTTP。ローカルの MCP クライアントだけに agent 用の Bearer キーを設定する。scope は全件または許可した成果物 ID の配列。作成には全件と create が必要。許可ファイルを変更する場合は原子的に置き換える。

1. catalog で作成対象を、kind を指定して操作の版と入力を取得。文書、スライド、予定表、見積、ラダーの既定テンプレートが対象。時間帯は UTC。
2. create で空の成果物を作成。list と read で対象と版を確認。prepare に同じ artifactId、versionId、summary、operations を渡す。create と prepare は要求ごとに新しい requestId を指定し、同じ要求の再送でだけ再利用する。
3. status に artifactId と proposalId を渡す。案は 15 分、返るリンクは発行から採否の保存完了まで 5 分有効。確認中にリンクが切れたら、案の期限内に同じ ID で status を呼び直して新しいリンクで再確認する。リンクをブラウザで開き、human キーを使って現在版・案・差分を確認する。リンクだけでは読めない。採用・拒否は人の操作。結果を status、read、history で再確認する。
4. read から最新の保存版を開ける。画面では先頭のテキストやタイトルなどを再編集できる。予定表は予定の追加後に編集する。直前の採用を取り消すと親の内容が新しい版に保存される。status は採用の履歴を残し、採用版と現在版が違うときは atHead が false になり、currentVersionId が現在版を示す。完全な Editor の埋め込みは後続段階。

## 制約

- 受信 JSON は 96 KiB、深さ 40、1 案 100 操作まで。結果本体 256 KiB、隔離プロセスの入出力各 1 MiB。超過時は縮めて再提案。HTTP 429 のときだけ時間を置いて同じ要求を再送する。競合時は最新の版から確認し直す。
- データ領域 320 MiB、仮想アドレス空間 768 MiB、V8 old space 160 MiB、CPU 5 秒（強制終了 6 秒）、経過 10 秒。待ち列なし、全体 2、所有者ごと 1。隔離失敗は拒否。総メモリ 512 MiB の強制と過負荷の実測は別途必要。合成データ限定。
- SQLite の版・案・現在版・再送記録は HMAC で照合する。記録の削除や DB 全体の巻き戻し対策、複数レプリカ、運用監査、鍵のローテーション、利用量制限は未対応。Bearer とファイルでの権限確認はローカル検証専用。
