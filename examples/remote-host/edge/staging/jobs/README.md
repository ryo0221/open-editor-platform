# 隔離実行と計量

[Host の設定](../README.md)・[利用権と計量](../../../../../docs/remote-host-design.md#利用権と計量)

## 作成前の決定

- [scheduling policy](https://developers.cloudflare.com/containers/configuration/scheduling-policy/) は `durable_object`（beta）を選ぶ。試行ごとに新しい Durable Object と固定イメージを使い、停止確認まで Host で所有するため。作成後に方式を変更するには別のアプリケーションが必要。旧 Container クラスには依存しない。アプリの名前、Job の namespace、イメージ名 job、配備単位、アカウントの空き枠と上限を作成前に決める。
- この方式に `max_instances` はない。auth の SQLite-backed SLOTS は全体で同一名の1個とし、全体2・本人1・待ち列なし。更新時に namespace や固定名を変えると枠と累積量が分断される。変更前には受付停止、実行中と未確定の照合、台帳の移行が必要。
- [ネイティブ API](https://developers.cloudflare.com/containers/api/durable-object-container/) で、Job は SLOTS の予約を1回だけ取得して起動する。イメージは配備時に digest が固定される `ctx.container.images.job`。区分ごとにカスタムの資源量を指定する。外向き通信は無効。環境変数を転送せず、標準入力にジョブだけを渡す。待ち受けポート、共有ディスク、再開用スナップショットは使わない。

## 実行・失敗・停止

[作成カタログ](../../../templates.mjs)の jobClass が heavy の場合だけ高負荷枠を使う。未宣言・未知の区分は light、未登録の種類の作成は拒否する。文書・スライド・予定・見積・ラダーは light。Design（漫画）・Animation・Factory はページ・画像・タイムライン・設備モデルと差分を一緒に扱うため heavy。3D CAD は登録時に、図表の多い Slide は高負荷へ切替時に実測と明示宣言が必要。ジョブの自己申告は使わない。

| 区分  | 操作/案 | 入出力（各） | 処理時間 / CPU | メモリ   | vCPU / ディスク |
| ----- | ------: | -----------: | -------------- | -------- | --------------- |
| light |     100 |        1 MiB | 10秒 / 5秒     | 512 MiB  | 1 / 2000 MB     |
| heavy |     100 |        6 MiB | 30秒 / 20秒    | 1024 MiB | 2 / 4000 MB     |

[Containers の上限](https://developers.cloudflare.com/containers/platform/limits/) はカスタムで 1/16〜4 vCPU、256 MiB〜12 GiB、2〜20 GB。実行イメージと Worker は profiles.json を共有する。MCP の入力は 2 MiB、staging の結果は 6 MiB。準備済み操作・変更前後・差分と再検証の入力にも上限が掛かる。上限は成果物単体の保証容量ではない。

create、prepare、accept、undo をそれぞれ隔離する。accept では同じジョブ内で SDK の recheck と保存版の生成を連続して行い、Host は元の案との一致を検査してから本人の権限と現在版を照合して確定する。拒否の記録だけなら Container は起動しない。

- Linux の監視プロセスは区分ごとの経過時間、CPU（上限の1秒後に強制終了）、ファイルサイズ、データ領域、ソケット作成を制限する。V8 の仮想アドレス予約と実メモリを区別し、実行中に子の RSS と監視側の最大 RSS を照合する。全体の上限はインスタンス側にも設定する。計測は子の CPU と最大 RSS で、コンテナ全体の課金計測とは区別する。
- 起動確認は最大30秒。running は起動中にも true になるため、ジョブの入力を渡す前に固定の `/usr/bin/true` を1回だけ実行し、終了値0を待つ。起動確認後、監視プロセスの呼び出しから出力までの期限は14秒または34秒。停止は destroy と状態確認を合わせて別に最大30秒待つ。`setInactivityTimeout(15000)` は DO が非アクティブになった後の保険。各回とも destroy の正常な応答を待ち、inspect() が null でその前後とも running が false になった時だけ停止とする。状態の反映待ちは250ms間隔で再確認し、例外や期限切れは未確定とする。[monitor](https://developers.cloudflare.com/containers/api/durable-object-container/#monitor) はコンテナの主プロセスの終了通知。診断に使い、ジョブの出力・終了値や停止確認の代用にはしない。起動後の通信断では自動再実行しない。
- 起動権を取得済みでも、Job が監視プロセスをまだ呼んでおらず、停止を確認し、その両方を SLOTS に返せた場合は未実行（not-started）と記録する。呼び出し元には 503 job-not-started を返し、同時実行の枠と未使用の保存予約を戻す。計測値は補わない。[exec の仕様](https://developers.cloudflare.com/containers/api/durable-object-container/#exec)上、監視プロセスの呼び出しで例外が出ても、すでに実行された可能性がある。以降は未実行扱いにしない。
- 停止が不明、Job からの応答が不明、または監視プロセス呼び出し後に計測が不明なら結果を渡さず、枠と予約を残す。途中で DO が終了し結果行がない場合も同様。時刻だけで解放しない。運用者が試行 ID と Job の対応、実機の停止、計測値、保存有無を照合するまで対象の再試行を止める。運用者でも計測値を手入力したり、強制解放したりすることはできない。

## 予約と記録

開始時の UTC 日・月ごとに全体と本人の上限を設定する。SLOTS は concurrency（省略時2、1か2）と本人1を強制し、処理時間を予約する。旧予約の消費を控除した残量を使い、D1 は storage_hold に区分の最大保存量（拒否操作は予定量）を原子的に予約する。両方が成立するまで起動しない。storage_event、保存、実測への精算は同一バッチ。停止と失敗が確定して保存があり得ない場合以外、未確定の予約を時刻だけで解除しない。公開時に競合や失効で拒否された場合も保存予約は最大量のまま残り、競合が続くと実際の保存量が少なくても日・月の上限に達する。時間は失敗時も上限で消費する。

新規の版の content と提案の prepared は所有者ごとの SHA-256 参照。正規の base64 データ URL はバイナリとして分離し、位置を本文に記録する。1回の保存は最大32オブジェクト。読み出し時は権限、メタデータ署名、サイズ、ハッシュを検査する。D1 は R2 への書込前に staged を発行し、保存と同時に live にする。7日以上経った未公開の staged だけを原子的に deleting にしてから削除する。削除が不明なら同じキーを再利用せず要照合。公開済みの履歴は経過時間で消さない。

SLOTS の attempt と result は同じ試行 ID に結び付ける。本人、操作主体、要求 ID、製品、区分、操作、開始時刻、割当、入出力、CPU マイクロ秒、最大 RSS（KiB）、起動・待機（列なしで0）・処理・稼働・全体時間（ms）、停止確認、結果を追記する。実行成功と保存成功を区別する。D1 は storage_event に保存したメタデータの JSON バイト数と格納対象のオブジェクト長の合計（重複排除後の物理占有量とは異なる）と試行 ID を host_event と同じ取引で残す。DB 全体の物理サイズとは異なる。保存済みの同一要求は既存の応答を再利用し、再起動・再計上しない。失敗後に実際に再実行した場合は別試行となる。集計は区分・操作・期間ごとに試行 ID で照合し、失敗率、同じ要求での再実行率、時間の P50/P95 と未確定件数を分ける。本文や資格情報を集計に含めない。

## 停止未確認の切り分け

auth の Workers Logs で同じ呼出しの `job-phase` を追う。start（起動要求・アイドル設定・イメージ取得を含む起動確認）、exec（監視プロセスの呼び出し）、output（監視プロセスの出力）、destroy、inspect の順に、開始からの elapsedMs と各段階の durationMs を記録する。begin の後に timeout、failed、unmeasured がないかを確認する。monitor は別に通知時刻を残す。ログの欠落や終了コードだけから停止・成功を判断しない。

3段階の上限の合計は74秒または94秒で、通信や保存などの時間も別にかかる。外部試用前に初回起動と通常時の実測を分け、各 MCP クライアントの待ち時間と照合する。クライアントの切断は未実行・停止の証明にならない。切断時は再送前に保存状態と未確定枠を確認する。

招待や認可に関わる URL があるため、auth は invocation logs とトレースを無効にし、ジョブ診断には本文、識別子、例外文、資格情報を渡さない。ログへのアクセスを運用者に限り、保存期間・件数・費用を確認する。配備後は設定と実ログを確認し、必要な記録が欠ける場合や機密情報が残る場合は試用を開始しない。

既存の未確定枠は更新しても自動で戻らない。D1 が空でも SLOTS の active と各 Job の計測記録は別の Durable Object にある。更新に先立ち、次の手順で現行版のまま照合する。

## 受付停止・照合・再開

更新時は **受付停止 → 実行中と未確定が0件であることを確認 → 配備 → 読み戻し → 再開** の順。初回は[設定と検査の順序](../README.md#設定と検査の順序)に従い、専用 DB に 0004.sql を含む全移行を順に適用し、外部試用を閉じた状態で非公開の検査を行う。

運用者は管理経路から対象の D1 にだけ指示を書き込む。DB の管理権限は通常利用者やクライアントに渡さない。公開の管理エンドポイントはない。auth の Cron Trigger（毎分）が未応答の指示を1件読み、SLOTS の取引で処理する。空でも1日1,440回の定期起動と D1 の照会を見込む。配備直後の反映遅延や読取失敗時は応答が揃うまで進めない。旧版に戻す場合も SLOTS の namespace・台帳・定期処理を維持する。

1. 対象を照合し、1件ずつ INSERT して、同じ seq の reply が返るまで待つ。未処理は同時に1件まで。応答の記録前に中断しても同じ指示は再適用されない。過去の行を編集・削除しない。
2. pause の reply の pause 値を今回の停止世代として控える。新規の実行・保存予約はここから拒否する。処理中の要求は完了を待つ。status を新規に発行し、同じ停止世代で active が空であることを確認する。過去の応答や時刻から空と推測しない。
3. 残った試行だけを、停止世代と active 内の attempt で reconcile する。予約後に起動権を取得していなければ、遅延した起動を同じ取引で無効化して not-started とする。配送失敗の確定時にもこの場合だけ自動で枠を返す。
4. 起動権を取得済みで未確定のまま残った場合は、対象 Job が応答前に残した同一試行の計測が必要。running が検査前後とも false で inspect() が null であることを再確認し、SLOTS が該当枠と停止世代を再照合する。stopped なら復旧記録を追記して枠だけ戻す。日・月の予約は返却しない。元の未確定記録は残り、成果物の公開も再実行も行わない。
5. unconfirmed は停止または計測を裏付けられない状態。refused は世代・対象の不一致など。どちらも解放の根拠にはできない。計測の永続化前に Job 自体が消失した場合も枠を維持し、配備を見送る。残った利用可能な枠で運用を続ける場合は配備中止を確認してから resume する。resume は残件を解除しない。
6. 再度 status で停止世代と残件0を確認し、運用者間で配備中の再開を禁止する。更新後は binding と定期処理を読み戻し、改めて同じ停止世代・残件0を確認してから resume を発行し、resumed と pause が null であることを確認する。

以下は各段階の SQL。まとめて実行せず、? には直前に確認した値をバインドする。操作の結果は毎回 SELECT で照合する。

```sql
INSERT INTO slot_command(op) VALUES ('pause') RETURNING seq;
SELECT seq, op, reply FROM slot_command WHERE seq = ?;
INSERT INTO slot_command(op) VALUES ('status') RETURNING seq;
INSERT INTO slot_command(op, generation, attempt) VALUES ('reconcile', ?, ?) RETURNING seq;
INSERT INTO slot_command(op, generation) VALUES ('resume', ?) RETURNING seq;
```

## 配備権限と実機で残る検査

- 初回の作成、方式・イメージ・関連付けの変更には専用の配備担当が必要。Containers の権限、レジストリ、Worker、移行に必要な権限を確認する。mcp と web は Container 設定を持たず個別に更新できる。
- auth のコードだけを変える場合、[Wrangler の deploy 実装](https://github.com/cloudflare/workers-sdk/blob/main/packages/wrangler/src/deploy/index.ts) の `--containers-rollout=none` は Container のビルドと更新を省く。[既存メタデータの取得](https://github.com/cloudflare/workers-sdk/blob/main/packages/deploy-helpers/src/deploy/helpers/container-metadata.ts) が前提。初回や版の混在・取得不能時には使わない。承認後、使用版の CLI で更新前後のイメージを照合する。コード配備と資源作成の分離は可能でも、コードの変更者は既存の binding を利用できる。事後の照合には Containers の読み取り権限も別途必要。
- ローカルでは Miniflare で3入口、DO、D1 を起動し、ネイティブ Container の部分を新規プロセスに差し替える。実イメージのビルドと起動、beta API・seccomp・/proc の利用可否、実際の通信遮断、メモリ強制停止、再配備中の停止確認、クラウド上の権限分離、料金と計測の照合は未確認。これらを確認するまでは外部試用を開始しない。

## 高負荷ジョブと費用

MCP の heavy の create・prepare は AUTH に受付を保存し jobId を返す。status に jobId だけを渡して accepted / running / completed / failed / unconfirmed を確認する。再試行は同じ要求 ID を使う。本人・委任・世代と対象範囲を毎回照合する。資格そのものは保存しない。alarm の再入は実行を重複させず、中断不明を成功にしない。通常と同じ SLOTS と保存検査を通る。実行開始までの遅延や有効期限切れに注意する。

2026-12-14 時点の [Containers 料金](https://developers.cloudflare.com/containers/platform/pricing/) と [R2 Standard](https://developers.cloudflare.com/r2/pricing/) に基づく単独試用の概算。設定例の全体月6,000処理秒・600 MiB は通常だけなら600回、高負荷だけなら200回。通常600回が各74秒で全CPUを使用しても44,400 vCPU秒、22,200 GiB秒、88,800 GB秒。月の同梱22,500 vCPU秒超過分は約0.44米ドル、メモリ・ディスクは同梱内。高負荷200回を各94秒とすると37,600 vCPU秒で約0.30米ドル。ストレージ累積10 GB月以内、R2 の操作、Workers、D1、DO 等の同梱枠内なら月額は Workers Paid 基本料込み約5〜5.44米ドル。150円換算で約750〜816円。既存の共用消費、履歴蓄積、ログ、未停止、再試行等で増える。支出の強制上限ではない。実機の初回起動・最大RSS・停止・通信拒否・同時試行と請求を別途検査する。

## CAD のローカル試験

[指定版のカーネル](../../../../../scripts/cad-kernel/README.md)を Git の外に取得し、そのディレクトリの絶対パスを `CAD_OCCT_DIST` に設定する。通常の隔離試験と Chromium の依存を用意し、`examples/remote-host/edge` で `npm run test:cad` を実行する。指定がないときやローダー・Wasm の SHA-256 が違うときは失敗する。

- 試験専用のカタログでのみ高負荷区分を宣言する。作成は空の部品で検査し、寸法変更は既存の穴付き板の固定版を使う。提案、採用時の再検査、Undo は通常の隔離ジョブへ渡す。形状計算にはローカルの固定入力だけを使い、外部の原稿やジョブを受け付けない。
- ブラウザー試験はオフラインで実行する。指定版のローダーに対する CSP の拒否を直接検査する。初期化エラーだけでは合格にしない。次に、計算済みの2形状を内容と版で照合する試験用の接続を使い、既存の CAD 画面で寸法変更と未計測の変更の拒否を確認する。任意の寸法の計算や下書きのサーバー保存は扱わない。
- 現行のカーネルを更新するときは、動的コード生成が不要であることを検証したうえで初期化の負例を見直す。[公開の条件](../../../../../docs/remote-host-design.md#3d-cad-の接続条件提案公開カタログへの追加前)を満たすまで配備対象には含めない。
- [再ビルド候補の試験](../../../../../scripts/cad-kernel/README.md#local-csp-candidate)では、同じ CSP の下で Worker に実際の形状を計算させる。指定版の負例と分けて実行する。
