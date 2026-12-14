# 隔離実行と計量

[Host の設定](../README.md)・[利用権と計量](../../../../../docs/remote-host-design.md#利用権と計量)

## 作成前の決定

- [scheduling policy](https://developers.cloudflare.com/containers/configuration/scheduling-policy/) は `durable_object`（beta）を選ぶ。試行ごとに新しい Durable Object と固定イメージを使い、停止確認まで Host で所有するため。作成後に方式を変更するには別のアプリケーションが必要。旧 Container クラスには依存しない。アプリの名前、Job の namespace、イメージ名 job、配備単位、アカウントの空き枠と上限を作成前に決める。
- この方式に `max_instances` はない。auth の SQLite-backed SLOTS は全体で同一名の1個とし、全体2・本人1・待ち列なし。更新時に namespace や固定名を変えると枠と累積量が分断される。変更前には受付停止、実行中と未確定の照合、台帳の移行が必要。
- [ネイティブ API](https://developers.cloudflare.com/containers/api/durable-object-container/) で、Job は SLOTS の予約を1回だけ取得して起動する。イメージは配備時に digest が固定される `ctx.container.images.job`。1 vCPU、512 MiB、ディスク 2000 MB。外向き通信は無効。環境変数を転送せず、標準入力にジョブだけを渡す。待ち受けポート、共有ディスク、再開用スナップショットは使わない。

## 実行・失敗・停止

通常枠は既存の作成可能な種類に限定する。CAD など高負荷・未設定の種類は resource-limit:class で拒否する。create、prepare、accept、undo をそれぞれ隔離する。accept では同じジョブ内で SDK の recheck と保存版の生成を連続して行い、Host は元の案との一致を検査してから本人の権限と現在版を照合して確定する。拒否の記録だけなら Container は起動しない。

- 入力と出力は各 1 MiB。Linux の監視プロセスは子の経過10秒、CPU 5秒（超過通知、6秒で強制終了）、ファイルサイズ、データ領域、ソケット作成を制限する。V8 の仮想アドレス予約と実メモリを区別し、実行中に子の RSS と監視側の最大 RSS を照合する。全体の上限はインスタンス側にも設定する。計測は子の CPU と最大 RSS で、コンテナ全体の課金計測とは区別する。
- 起動確認は最大30秒。running は起動中にも true になるため、ジョブの入力を渡す前に固定の `/usr/bin/true` を1回だけ実行し、終了値0を待つ。起動確認後、監視プロセスの呼び出しから出力までの期限は14秒（子の処理は10秒以内）。停止は destroy と状態確認を合わせて別に最大30秒待つ。`setInactivityTimeout(15000)` は DO が非アクティブになった後の保険。各回とも destroy の正常な応答を待ち、inspect() が null でその前後とも running が false になった時だけ停止とする。状態の反映待ちは250ms間隔で再確認し、例外や期限切れは未確定とする。[monitor](https://developers.cloudflare.com/containers/api/durable-object-container/#monitor) はコンテナの主プロセスの終了通知。診断に使い、ジョブの出力・終了値や停止確認の代用にはしない。起動後の通信断では自動再実行しない。
- 起動権を取得済みでも、Job が監視プロセスをまだ呼んでおらず、停止を確認し、その両方を SLOTS に返せた場合は未実行（not-started）と記録する。呼び出し元には 503 job-not-started を返し、同時実行の枠だけを戻す。計測値は補わない。[exec の仕様](https://developers.cloudflare.com/containers/api/durable-object-container/#exec)上、監視プロセスの呼び出しで例外が出ても、すでに実行された可能性がある。以降は未実行扱いにしない。
- 停止が不明、Job からの応答が不明、または監視プロセス呼び出し後に計測が不明なら結果を渡さず、枠と予約を残す。途中で DO が終了し結果行がない場合も同様。時刻だけで解放しない。運用者が試行 ID と Job の対応、実機の停止、計測値、保存有無を照合するまで対象の再試行を止める。運用者でも計測値を手入力したり、強制解放したりすることはできない。

## 予約と記録

UTC の開始日・月を基準に全体と本人の4区分で実行時間と保存量を一つの取引で予約する。全8値が正の安全な整数であることが必要。未設定や超過は起動前に拒否する。1ジョブにつき処理枠10,000 ms と保存予定最大 1 MiB を消費し、拒否操作は書込予定量のみを消費する。試用中は失敗や未使用分も返却しない保守的な上限。起動や停止を含むクラウドの料金上限ではない。

SLOTS の attempt と result は同じ試行 ID に結び付ける。本人、操作主体、要求 ID、製品、区分、操作、開始時刻、割当、入出力、CPU マイクロ秒、最大 RSS（KiB）、起動・待機（列なしで0）・処理・稼働・全体時間（ms）、停止確認、結果を追記する。実行成功と保存成功を区別する。D1 は storage_event に保存した書込列の JSON バイト数と試行 ID を host_event と同じ取引で残す。DB 全体の物理サイズとは異なる。保存済みの同一要求は既存の応答を再利用し、再起動・再計上しない。失敗後に実際に再実行した場合は別試行となる。集計は区分・操作・期間ごとに試行 ID で照合し、失敗率、同じ要求での再実行率、時間の P50/P95 と未確定件数を分ける。本文や資格情報を集計に含めない。

## 停止未確認の切り分け

auth の Workers Logs で同じ呼出しの `job-phase` を追う。start（起動要求・アイドル設定・イメージ取得を含む起動確認）、exec（監視プロセスの呼び出し）、output（監視プロセスの出力）、destroy、inspect の順に、開始からの elapsedMs と各段階の durationMs を記録する。begin の後に timeout、failed、unmeasured がないかを確認する。monitor は別に通知時刻を残す。ログの欠落や終了コードだけから停止・成功を判断しない。

3段階の上限の合計は74秒で、通信や保存などの時間も別にかかる。外部試用前に初回起動と通常時の実測を分け、各 MCP クライアントの待ち時間と照合する。クライアントの切断は未実行・停止の証明にならない。切断時は再送前に保存状態と未確定枠を確認する。

招待や認可に関わる URL があるため、auth は invocation logs とトレースを無効にし、ジョブ診断には本文、識別子、例外文、資格情報を渡さない。ログへのアクセスを運用者に限り、保存期間・件数・費用を確認する。配備後は設定と実ログを確認し、必要な記録が欠ける場合や機密情報が残る場合は試用を開始しない。

既存の未確定枠は更新しても自動で戻らない。D1 が空でも SLOTS の active と各 Job の計測記録は別の Durable Object にある。更新に先立ち、次の手順で現行版のまま照合する。

## 受付停止・照合・再開

更新時は **受付停止 → 実行中と未確定が0件であることを確認 → 配備 → 読み戻し → 再開** の順。初回は専用 DB に 0003.sql まで適用し、外部試用を閉じた状態で非公開の検査を行う。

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
