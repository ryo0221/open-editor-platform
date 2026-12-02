# 業務プロセスと事業収支の Playground 試用

対象は [#117](https://github.com/ryo0221/open-editor-platform/issues/117) と [#118](https://github.com/ryo0221/open-editor-platform/issues/118)。基準は両モデルを含む `2c96b349bab788ce75f72ef13c6b3b2d68f083f8`。試用画面をレビューするための記録です。正式な Local 機能受入は保留です。

| kind               | 操作と計算                                                                                                                                                                                             |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `business-process` | 経費精算から作成。Structured Graph の Profile で As-Is と To-Be のレーンを表示。経過時間と単一経路ずつの対象件数を編集し、削減人時と回避可能支出を確認できる。経過時間と実作業時間はモデル上の別の値。 |
| `business-finance` | サブスク事業から作成。基準・楽観・悲観を選び、ドライバー別に値を編集する。既存の計算器で各月の営業利益・入出金・月末資金残高を再計算し、期間後の精算も表示する。                                       |

Surface は両 core の検証済みコマンドを既存 EditorSession に渡す。入力の確定、Undo/Redo、ローカル保存、版保存、読み取り専用は Playground の入口を使う。グラフ上の選択、比較の選択、表示月は画面内の状態。業務プロセスの確定版作成・復元・native file 読み込みでは比較 ID の意味を保存済み履歴と照合する。

## 再現

```sh
npm ci
npm run fonts:fetch
npm run check:files
npm run test:tooling
npm run lint
npm run typecheck
npm test
npm run build
npx --no-install vitest run --config docs/verification/enterprise-editors/vitest.integration.mjs
E2E_SUITE=office npm run test:e2e -- tests/e2e/enterprise-editors-playground.spec.ts tests/e2e/enterprise-editors-playground-mobile.spec.ts
```

- N02・N04 の代表例はモデル・構造化コマンドのテストと、固定版を使う横断 45 件で検証。単一の合成 fixture は `tests/fixtures` に置く。生成された検証出力は Git の外で扱う。
- N03・N05・N07〜N11 の画面確認は指定のブラウザ試験を使う。業務プロセスの 600→480 件で 50→40 人時、回避可能支出 150,000→120,000 円。事業収支の楽観案の契約数 120→80 件で営業利益 180,000→20,000 円。基準案は 100,000 円を保持する。
- N06 の独立 Host 実行、N09 の全入力経路、N10 の native import 往復と障害注入、N13 の関連 Editor のブラウザ回帰は受入時の確認項目。共同編集・要素引用・AI 提案・OWD 適用・外部接続は後続の実装範囲。構造編集、シナリオの追加・同時比較、感度分析の画面も後続に含む。

## 実行環境と結果

- Linux、Node 24.19.0、Chromium 151。Playwright はデスクトップと iPhone 13 のビューポートを使用。実機試験は未実施。
- 標準ブラウザスイートの初回はページ読み込みでタイムアウトした。Playground の開発サーバーを単独起動し、Chromium のローカル接続にプロキシを使わず、1 worker で再実行した。初回のセレクター重複と画面の重なりを修正し、デスクトップ 2 件とモバイル 1 件を確認した。スクリーンショットとトレースは Git 外に保存した。
- 修正後の Playground を Vite で本番ビルドし、preview から同じ 3 件を実行して PASS。グラフとフォームの重なりがないことをモバイルの試験でも確認した。
- ターゲットの単体・横断 45 件、Playground 登録・記録の回帰 33 件、tooling 215 件、ファイルポリシー、lint、型検査、Playground と参照 Host のビルドは PASS。
- 全体の単体試験では既存の BIM IFC、有限要素法、シミュレーション、スライドの各1件が時間上限に達した。前3パッケージの該当ファイルは `--testTimeout 20000` で個別に再実行して計51件 PASS、4件 SKIP。スライドの該当試験は既定の上限で単独再実行して PASS。分離されたスライド取り込みテストも8件 PASS。
