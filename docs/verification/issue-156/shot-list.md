# ショット・テイク台帳（#425、D1）

通常のライブラリで Data を選び、Data template で「ショット台帳 (ST)」
または「テイク台帳 (TK)」を選んで作成する。既存の Structured Data schema 3、
items の参照欄、Data の入力・保存・版・権限と編集コマンドを使う。
独立したタイムラインや別の保存形式は追加しない。

- ショットは「順番」の昇順で解釈する。表示のフィルターや並び替えは
  ショット順に影響しない。「尺（単位数）」÷「1秒の単位数」が秒数。
  例えば1001と30000は Video Core で正確に 1001/30000 秒になる。
- 一覧で行を増やし、バナーで ID を確認して割り当てる。ST と TK は
  行番号や作品名に依存せず、新しい行の一意な ID を使う。採番は行と列の
  スナップショットを確認する既存のセル編集。元に戻すことができる。
  Data で ID を書き換えた場合は整合性を診断し、自動修復はしない。
- シーンと台詞の ID はショット行、対象ショットの ID と採否はテイク行に置く。
  同じ ST に複数の採用があれば警告する。順番の重複や不正な尺は
  orderedShots に渡さない。フィールドの参照先実在、権限、固定版照合は
  今後の Host 連携で必要。ID だけで利用を許可しない。

## 検証

```sh
npm test -- apps/playground/src/app/film-ledger.test.ts apps/playground/src/app/fmea-templates.test.ts packages/structured-data/src/items.test.ts
npm run test:e2e -- tests/e2e/issue2-data.spec.ts --workers=1 -g 'Film shot ledger|DFMEA prototype'
```

Debian 13、Node 24。PASS 単体35件。行の削除・再作成、ID の不一致、古い操作、
読取専用、Undo/Redo、再読込、有理数の尺、採用重複と却下を確認した。
Design のコマへの対応付け、台帳をまたぐ参照解決、固定版の差分、Video への
Animatic 生成は NOT RUN。性能受入は実施していない。

### 通常画面の確認

2a793f27、Linux Chromium 151。台帳モジュールの型、変更ファイルの ESLint、
容量検査 5,482 ファイルが PASS。開発サーバーは 5173・4180 に限定した。
DFMEA とショット台帳の desktop 試験はビルド等の併走時に FAIL。
前者は page.goto、後者は Export artifact の待機で45秒を超過した。
ほかの検査を一時停止し、同じタイムアウトと console エラー監視で単独再実行し
両方 PASS。Data の通常画面から作成、尺を 1001/30000 秒に変更、Undo、Redo、
版保存、再読込を行い、同じ ST と尺を JSON と画面で確認した。
Playwright の shot-ledger.png は Git 外。モバイル、オフラインは NOT RUN。
