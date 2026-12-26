# 定義の変更の記録

## 3.0.1（2026-12-05）

- 進め方の受け入れ（pin/process/3）で、工程定義の案を Project の定義にした
- 達成条件が変わった：a2.check-2、process.film-sources、process.film-start-a、process.film-start-bc、process.film-start-e、process.later-audio、process.later-storyboard、process.later-animatic、process.later-collaboration、process.later-submission-mp4、c2.code-gates、c1.code-gates、b1.code-gates、a1.code-gates、a4.code-gates、a2.code-gates、e1-implementation.code-gates、c3.code-gates、a5.code-gates、process.film-code-ownership
- ゲートは Project で決めたものを残した：依存を入れる、型の検査、lint（Video）、lint（素材 port）、単体の試験（Video）、単体の試験（素材 port）、A2 の独立検証（実 WebM・ffmpeg/mkvinfo/libopus）、A2 の独立検証（Chrome での再生と seek）、A1 の実ファイル照合（WebM・MP4 の probe・decode・seek）、単位の範囲の lint（c2）、単位の範囲の単体試験（c2）、単位の範囲の lint（c1）、単位の範囲の単体試験（c1）、単位の範囲の lint（b1）、単位の範囲の単体試験（b1）、単位の範囲の lint（a1）、単位の範囲の単体試験（a1）、単位の範囲の lint（a4）、単位の範囲の単体試験（a4）、単位の範囲の lint（a2）、単位の範囲の単体試験（a2）、単位の範囲の lint（c3）、単位の範囲の単体試験（c3）、単位の範囲の lint（a5）、単位の範囲の単体試験（a5）、lint、単体の試験
- 受け入れ済みの「進め方」は再確認が要る（process.film-sources、process.film-start-a、process.film-start-bc、process.film-start-e、process.later-audio、process.later-storyboard、process.later-animatic、process.later-collaboration、process.later-submission-mp4、process.film-code-ownership）

## 3.0.0（2026-12-05）

- 進め方の受け入れ（pin/process/2）で、工程定義の案を Project の定義にした
- 工程が変わった：進め方、C2 時間表現と変換、C1 Video v4 の固定版参照、B1 Audio の native model と PCM、A1 実メディアの読み取り、A4 マルチトラック編集と mix、A2 WebM の書き手、E1 素材 port の実装、C3 Animation の直接評価、A5 出力と C5 の独立検証、OEP 統合版の確認
- 成果物を足した：時間変換、時間変換の単体試験、Video モデル、Video v3 の互換読取り、Video v4 のモデルと移行、Video Core の共通公開口、Audio の native model・command と試験、共有 PCM 契約と実装、Video の媒体読取り、Video の媒体読取りの単体試験、Host の読取り入口、Host の MP4 probe、Host の file-source probe、Host の新しい読取り・seek と fixture、Video のタイムライン編集コマンド、Video の編集コマンド、共有 PCM を使う Video 編集・mix と試験、WebM 書き手と単体試験、素材 port の公開 API と独立 Host の試験、素材 port の公開口、Playground の参照 Host と試験、Video の Animation 評価と closure 照合、Video の出力 port と単体試験、実出力を読む独立した C5 の検証、OEP 統合版の確認記録
- 成果物が変わった：配布と取り込みの記録、能力ごとの登録記録
- 成果物を外した：コード
- 達成条件を足した：c2.code-gates、c1.code-gates、b1.code-gates、a1.code-gates、a4.code-gates、a2.code-gates、e1-implementation.code-gates、c3.code-gates、a5.code-gates、process.film-code-ownership
- 達成条件が変わった：build.gates、build.approved、build.film-integration
- 達成条件を外した：build.declared
- 受け入れ済みの「進め方」は再確認が要る（process.film-code-ownership）

## 2.0.0（2026-12-05）

- 進め方の受け入れ（pin/process/1）で、工程定義の案を Project の定義にした
- 工程を足した：A6a MP4 の実機確認、E1 素材 port の契約、C2 時間表現と変換、C1 Video v4 の固定版参照、B1 Audio の native model と PCM、A1 実メディアの読み取り、A4 マルチトラック編集と mix、A2 WebM の書き手、E1 素材 port の実装、C3 Animation の直接評価、A5 出力と C5 の独立検証、製品への登録
- 工程が変わった：進め方、OEP 統合版の確認、検証、配布と取り込み
- 成果物を足した：MP4の実機結果表、素材 port の契約表、時刻変換の実装と試験表、固定版参照と移行の試験表、Audio モデルと PCM の試験表、読取りと seek の試験表、編集と mix の試験表、WebM 書き手の検証台帳、素材 port の Host 間試験表、Animation 評価と依存照合の試験表、実出力と C5 の独立検証表、能力ごとの登録記録
- 成果物が変わった：配布と取り込みの記録
- 達成条件を足した：a6a.check-1、a6a.check-2、a6a.check-3、e1-contract.check-1、e1-contract.check-2、c2.check-1、c1.check-1、b1.check-1、a1.check-1、a4.check-1、a2.check-1、a2.check-2、a2.check-3、e1-implementation.check-1、c3.check-1、a5.check-1、a5.check-2、a5.check-3、process.film-sources、process.film-scope、build.film-integration、verify.film-ledger、package.film-approval、package.film-host、process.film-integration-order、process.film-start-a、process.film-start-bc、process.film-start-e、process.later-audio、process.later-storyboard、process.later-animatic、process.later-collaboration、process.later-submission-mp4、register.film-evidence、register.film-approved、c2.review、c1.review、b1.review、a1.review、a4.review、a2.review、e1-implementation.review、c3.review、a5.review
- 達成条件が変わった：process.complete、process.approved、purpose.users、purpose.reason、purpose.capabilities、purpose.approved、format.complete、format.validated、format.approved、commands.trace、commands.safe、commands.ai、commands.approved、screen.trace、screen.inputs、screen.approved、build.gates、build.declared、build.approved、verify.trace、verify.results、verify.approved、package.trace、package.pin、package.approved、learning.complete、learning.approved

