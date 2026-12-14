# Remote Host の staging 入口と隔離実行（S1・S2）

[技術設計](../../../../docs/remote-host-design.md) と [操作契約](../../../../docs/agent-operations-design.md) の三つの origin を、招待制・合成データ用に分ける。外部公開と資源作成は別途承認が必要。このディレクトリのスクリプトは配備を行わない。

| 入口 | 公開範囲                                                         | binding                                                                                                                    |
| ---- | ---------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| auth | パスキー、同意、認可サーバーのメタデータ、認可コードと更新の交換 | SQLite-backed Durable Object の AUTH（Authorization）、D1 の DB、非公開 R2 の BODIES、SLOTS と JOBS、後述する三つの secret |
| mcp  | 保護資源のメタデータと /mcp の Streamable HTTP                   | auth を script_name にした AUTH                                                                                            |
| web  | 本人用の /review、差分、採用・拒否・Undo                         | auth を script_name にした AUTH                                                                                            |

mcp と web は DB や鍵を持たない。AUTH はユーザー単位。資格情報の先頭のランダムな識別子は配送先の候補にだけ使う。認可コード、更新、アクセスを別の用途として AES-256-GCM で包み、設定した issuer、対象 origin、主体、用途に結び付ける。復号後、固定版の認可ライブラリが検証した資格と D1 の世代、利用権、所有権を照合する。登録済みの公開クライアント ID から主体ごとの内部クライアントを選ぶ。外部での動的登録は無効。クライアントは HTTPS の登録済み URI と完全一致させ、state と S256 を使い、認可と交換の両方で mcp の /mcp を resource に指定する。クライアントも戻りの state を照合する。

- 読み取りは catalog、list、read、history、status。create と prepare はそれぞれ追加同意が必要。同意対象は画面で選んだ ID と、この委任が作ったものに限る。応答直前にも再確認する。
- 交換全体を AUTH の取引で直列化する。更新は選択時のみ、初回から最長1時間。使用済み更新の再送で該当委任を取り消す。同じクライアントの別の委任は独立。認可側で発生した失効の未反映中は、対象ユーザーの処理を拒否する。保存の直前に同じ AUTH を通して D1 の条件付きバッチで確定する。
- auth のホスト名を RP ID とし UV を必須にする。web で発行したブラウザー乱数の要約に、auth での新しいパスキー確認を結び付ける。戻りのコードはフラグメントで渡し、3分以内に1回だけ消費する。本人の Cookie は host-only、Secure、HttpOnly、SameSite=Strict。5分経過後は再認証する。リンクや AI の Bearer だけでは採用できない。採用時は有効な提案者の委任が必要。採用後の本人による Undo は提案元の委任を取り消しても可能。
- 一時的な作業内容と署名済み保存行を照合し、保存に使う処理はローカル見本と共有する。新規の版と案の本文は R2、署名付き参照・版・履歴は D1 に置く。試用時のメタデータ上限は本人ごとに4,096行。作成・準備・採用時の再検査と保存版生成・Undo は [隔離実行と計量](jobs/README.md) を経由する。実行先に認証情報や環境全体を渡さない。実機で停止・枠・計量を検証するまで外部試用は開始しない。

## 閲覧と変更の確認

read と status の openEditor は「Editor で開く」用の閲覧専用リンク。5分間有効で、所有者のログインが別に必要。read は指定の保存版、status は案の元の版と変更案を表示する。本人の決定は従来の editor から行う。古い案の元の版と最新版は区別する。

[共通キャンバス](../../canvas/registry.jsx)はブラウザー側で既存の kind 定義と閲覧用 Surface を pairKinds で照合する。Document は既存の文書スキーマによる表示とブロック単位の強調、Slide は静止 SVG、Schedule と Estimate は読み取り専用 Surface、Ladder は初期状態の図を使う。外部リンク・参照先の取得、計算の再実行、動画再生は行わない。静止出力できない内容や検証失敗時は確認を止める。種類を増やすときは作成対象とブラウザーの組を一緒に登録し、Worker と MCP に分岐を加えない。

web が共通スクリプトと CSS を配信する。圧縮後の web.js が256 KiB を超えるとビルドを止める。署名・本人確認と確認ページ本体は auth が担当し、ツールの説明は mcp にある。更新は3つの入口が同じ版で動くことを確かめ、旧版の混在を避ける。

### 会話内プレビュー

[MCP Apps](https://modelcontextprotocol.io/extensions/apps/overview) の 2026-01-26 版に合わせ、initialize で拡張 `io.modelcontextprotocol/ui` の `mimeTypes` に `text/html;profile=mcp-app` がある接続に限り、read と status が1つの `ui://oep/preview.html` を共有する。create・prepare 後の表示には read・status を使う。mcp はリクエストごとに SDK サーバーを作るため、対応の有無を署名付き Mcp-Session-Id で引き継ぐ。署名は委任と本人・利用権の世代に結び付け、認可には使わない。未対応、ヘッダーの欠落、別の委任、署名不一致では従来のテキスト応答に戻る。いずれも OAuth と現在の所有権を照合する。

- 固定 HTML に成果物を埋め込まず、親フレームとの初期化後に tool-result の structuredContent を共通キャンバスに渡す。外部の読込先・通信先は空。スクリプトと CSS はビルド時のハッシュで限定する。OAuth 資格・本人セッション・署名鍵は渡さない。表示は呼び出し時の写しで、既に表示した内容を失効で消去することはできない。
- read は保存版への閲覧専用リンク、status は本人用の確認リンクを ui/open-link で開く。リンクには別途ログインが必要。案の全文は提案元の委任だけに渡す。別の委任にはテキストも含め、他の委任の最新案について件数と本人用の案内だけを示す。案 ID・作成者・案を指すリンク・差分・決定は渡さない。表示用データの追加で上限を超えるときや別の委任からの照会時は、画面への案内を表示する。会話内で採用・拒否・Undo はできない。
- ローカルでは SDK クライアントと隔離したブラウザーフレームで検査する。実接続では再接続後の拡張宣言とヘッダーの引継ぎ、保存版と差分の表示、本人用画面への遷移、非対応時のテキストを確認する。

## ローカル検査

Node 24、Chromium、Linux のプロセス隔離、Python 3、libseccomp.so.2、/procが必要。ルートの依存を用意し、examples/remote-host/edge から実行する。

```sh
npm --prefix .. ci --ignore-scripts
npm ci --ignore-scripts
npm --prefix passkeys ci --ignore-scripts
npm run test:staging
npm test
npm run test:mcp
npm run test:write
npm --prefix passkeys test
npm --prefix .. run test:browser
```

必要なら CHROMIUM_PATH を設定する。test:staging は配備用ビルド、binding 検査、Miniflare の3本の起動と拒否経路を含む。結合試験用のビルドだけが、Container をローカルの子プロセスに差し替える。実行監視とネットワーク遮断には同じコードを使う。実際の認証器・DNS・TLS・配備アカウント上の権限・クラウドの API 応答・外部クライアントとの相互運用はこの試験の対象外。

## 設定と検査の順序

更新時は承認を得てから非公開の専用バケットを用意する。公開 URL と一律のライフサイクル削除を無効にする。受付停止・未確定照合・バックアップ後、0004 を含む D1 の移行を順に適用する。既存の署名付き本文は旧形式のまま読める。旧版の本文を削除しない。実行イメージと3つの入口を同じ版に更新し、初回起動・保存・再読・Undo・旧版の読取と計量を検証してから受付を戻す。参照形式の書込後は旧コードだけに戻せない。

試用版の入口は **workers.dev のみ**。subdomain はアカウントに割り当てられた1ラベル。3つの Worker 名からそれぞれ https://〈Worker 名〉.〈subdomain〉.workers.dev を作り、認証ホスト名をそのまま RP ID にする。別のホストを個別には指定しない。カスタムドメイン・ルート・プレビュー URL は許可しない。配備後はアカウントのサブドメインと各 Worker の公開設定、独自ドメインがないことも照合する。ホスト名の変更はパスキーの再登録を伴うので事前に決める。

認証要求は送信元ごとの上限（毎分100回）に通ったものだけを全体（毎分600回）に数える。パスキーの開始はさらに本人ごとに毎分16回に制限する。

初回以外は [受付停止・照合・再開](jobs/README.md#受付停止照合再開) を適用する。auth の更新前に新しい予約を停止し、残件が0になるまで配備しない。

1. edge で `npm run build:staging` を実行。成果物はリポジトリ直下の work/oep-workers に出る。ここからは edge/staging で操作する。
2. リポジトリの**外**に専用の非公開ディレクトリを作る。独立に確認した許可接頭辞、専用の D1・非公開 R2 Standard バケットと専用ホスト、登録クライアントを次の形の JSON で置き、その絶対パスを POLICY とする。接頭辞自体を配備予定の名前から推測しない。ここには secret を入れない。
3. `node bindings.mjs render "$POLICY"` で同じディレクトリに auth.json、mcp.json、web.json を新規生成する。テンプレートは直接配備しない。設定の変更時は新しいディレクトリで生成し直す。
4. `node bindings.mjs pre "$POLICY"` で3本を再照合する。別環境の上書き、追加 binding、Service、KV、指定外の R2、指定外の Container、他の Worker の DO は全て拒否する。許可接頭辞内でも未使用の資源を足さない。事前検査はローカルでの照合。D1 の実 ID と名前の対応は管理者が台帳とも照合する。
5. 承認後のみ、外部設定を Wrangler の --config に指定し、専用 DB に migrations/0001.sql、0002.sql、0003.sql を順に適用、auth の SQLite クラス作成と Container・定期処理・鍵設定、mcp と web の順に行う。手動の binding 追加や別の設定を重ねない。配備権限を対象資源に限定し、公開トラフィックは止めておく。
6. 読み取り用の CLOUDFLARE_API_TOKEN を環境だけに設定し、`node bindings.mjs post "$POLICY"` を実行する。D1、DO の namespace、Container アプリの名前・関連付け・方式、各スクリプトの schedules と settings.bindings を API で読み戻す。未取得、未解決、名前・種類・接続先の不一致、余分な項目で停止。値をログに出さない。結果が不明ならアクセスを開かず、直前の検証済み設定へ戻す。

```json
{
  "prefix": "oep-staging-",
  "account": "<account>",
  "bodies": "<prefixed_private_bucket>",
  "database": "<prefixed_database>",
  "database_id": "<database_id>",
  "auth": "<prefixed_auth>",
  "mcp": "<prefixed_mcp>",
  "web": "<prefixed_web>",
  "container": "<prefixed_job>",
  "limits": {
    "globalDay": { "wallMs": 600000, "storageBytes": 62914560 },
    "globalMonth": { "wallMs": 6000000, "storageBytes": 629145600 },
    "personDay": { "wallMs": 300000, "storageBytes": 31457280 },
    "personMonth": { "wallMs": 3000000, "storageBytes": 314572800 }
  },
  "subdomain": "<workers_dev_subdomain_label>",
  "clients": [{ "id": "<public_client>", "redirect": "https://client.example/return" }]
}
```

上記の上限値は設定例。費用や実際の試用枠を確定するものではない。初回作成・更新前に [実行方式と権限の分離](jobs/README.md) を確認する。

### 鍵

auth のみ。STORE_KEY は保存行・版・リンクの HMAC、COOKIE_KEY は CSRF と試行制限、OAUTH_KEY は資格情報の暗号化に使う。それぞれ独立の32バイト（小文字の16進64文字）を秘密管理下で生成する。承認後に各名前を KEY に設定し、例えば `openssl rand -hex 32 | wrangler secret put "$KEY" --config "$AUTH_CONFIG"` で直接渡す。シェルのトレース、リポジトリ、画面キャプチャや PR に値を残さない。STORE_KEY 変更時には既存署名の検証と移行計画が必要。OAUTH_KEY 変更後は再同意が必要。

### 招待

管理者が別経路で本人を確認してから `node invite.mjs "$PRIVATE_DIR" "表示名"` でリポジトリ外の専用ディレクトリに invitation を作る。issue.sql は招待の要約だけを含む。承認した専用 DB に適用し、private.txt の利用者 ID と一回限りの招待コードを確認済みの本人に安全な別経路で渡す。3分以内に auth の / で登録し、予備鍵を追加する。利用権は管理者が別途 entitlement に product=oep、epoch=1、enabled=1 で付与する。変更・再付与では epoch を必ず増やす。不要になった招待ファイルは安全に破棄する。

追加・失効は既存の鍵で再認証し、最後の鍵を通常操作では消せない。全鍵紛失時は凍結し、復旧審査と通知は運用が整うまで公開しない。復旧コード単独での解除、登録の代行、外部からの管理用 SQL 実行口は設けない。試用中の操作は合成データに限る。

#### パスキーの選択

ログイン時は ID を空にし、このサイト用の鍵を選ぶ。ID 指定でも続けられる。表示名の重複は許可し、検索・制限・配送には使わない。既存アカウントは初回変更まで仮の表示名になる。再認証で変更すると同意・接続先の表示と次回の鍵登録に反映し、登録済みの鍵の名前は変わらない。別の利用者に切り替えるとページの照合情報を作り直す。発行済みの委任は別途取り消す。

IP→全体の制限に加え、本人確認済みの署名だけを本人・鍵ごとに毎分16回まで数える。招待の3分、本人確認の3分、放置したページの5分は別々。実機の保存先の選択、端末間の QR 接続、接続側の表示名の反映は配備後に確認する。
