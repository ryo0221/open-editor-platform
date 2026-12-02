# Issue #112：狭い幅でも Pan ボタンをタッチで使える

日付：2026-12-02。[Issue #112](https://github.com/ryo0221/open-editor-platform/issues/112) の修正の検証記録。

## source と環境

- ベース：main `49b52b520fc7a56f217b4ea599d06b628d22b4c3`（調査基準と同じ。作業開始時の main も同じ）。
- Linux、Node 22.23.5、Playwright 1.63.0、Chromium（同梱）、既定の suite（開発サーバ）。mobile project は iPhone 13（Chromium、390×844、`hasTouch`／`isMobile`）。
- タッチ操作は CDP `Input.dispatchTouchEvent`（touchStart→touchMove→touchEnd）。
- Safari／iOS 実機、PaoBub に組み込んだ状態は未実施（PaoBub は参照更新の PR で確かめる）。

## 原因と修正

`editor-ui/src/styles.css` の `.ep-narrow .ep-status > span.ep-spacer + span { display: none }` が、ステータス欄の spacer 直後の span を内容に関係なく隠していた。
Design／Whiteboard では spacer 直後が `CanvasControls` の先頭、つまり Pan ボタンを包む `IconButton` の span だったため、幅 800px 以下で Pan ボタンが消えた。

- 一律の非表示をやめ、狭幅で省略してよい文は既存の `ep-status-summary` クラスで明示する（Whiteboard の件数表示が既に使っていたクラス）。
- 従来この規則で隠れていた文に `ep-status-summary` を付けた：Slide の「n selected」、Document の「Read only／Rich text · / to insert」、Data の「All records」。狭幅での見た目は変わらない。
- Design の「n elements · n selected」にも付けた。390px では件数が 0 件でも操作欄の余りが 11px しかなく、件数の桁や「Fit page」で操作ボタンが押し出されるため、Whiteboard と同じく狭幅では件数を省く。
- Pan モード・選択・カメラの処理（canvas-ui）は変更していない。

## 試験

e2e `tests/e2e/canvas-narrow-pan-mobile.spec.ts`（mobile project）を追加した。修正前（ベースの source に試験だけを置いた状態）と修正後で同じ試験を流した。

| 試験                                        | 確かめること                                                                                                                                                                                                                                                                                                            | ベース                                      | 修正後 |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | ------ |
| 「narrow design keeps Pan canvas…」         | 幅 390／800／801px で Pan・縮小・倍率・拡大・Fit が表示され横にはみ出さない（ステータス欄の横 scroll なし）。390px で 200% にし、Pan をタップで有効化、指で (+60,+70)・(−90,−40) 動かすとカメラが同量動き倍率は 200% のまま。Pan を解除すると背景のスワイプでカメラが動かない（範囲選択に戻る）。成果物の内容・版は不変 | 失敗（Pan ボタンが見つからない）            | 通過   |
| 「narrow whiteboard keeps Pan canvas…」     | 同上に加え、Board navigator の Overview をタップして倍率 200% のまま移動できる                                                                                                                                                                                                                                          | 失敗（同上）                                | 通過   |
| 「narrow slide keeps Pan canvas…」          | Slide の Pan（基準版でも使えた）が同じ操作で動き続ける                                                                                                                                                                                                                                                                  | 試験追加前に別途確認（基準版でも Pan 表示） | 通過   |
| 「narrow read-only Whiteboard and Design…」 | readOnly でも Pan をタップしてカメラを動かせ、内容・版は不変                                                                                                                                                                                                                                                            | 失敗（同上）                                | 通過   |

境界 801px は viewport の幅であり、`ep-narrow` は EditorLayout 自身の幅で決まる。試験は layout 幅を測り、800px 以下なら `ep-narrow` あり、超えればなしを確かめたうえで操作ボタンを確認する。

Chromium は touch のスワイプ直後（約 0.1 秒以内）のタップで click を出さないことがある。基準版の Slide の Pan でも同じなので、Pan 解除のタップ前に 0.8 秒待つ。

## 実行結果

- `npm run lint`、`npm run typecheck`、`npm run check:files`、`npm run test:tooling`（213 件）、`npm run build`：通過。
- `npm test`：962 files 中 921 通過・41 skip、8,348 件通過・401 件 skip。
- e2e mobile project 全体（162 件）：155 件通過、7 件失敗。7 件はいずれも前提物の不足で、今回の変更と無関係：
  - `audit-mobile.spec.ts` 6 件：初回は `dist/assets` なし。`npm run build` 後に再実行して 3 件通過、3 件（slide layout addition、slide captures freshly flushed、Graph typed scalar edge labels）はベース（変更を外して build し直した状態）でも同じく失敗する既存の失敗。
  - `spatial-wasm-mobile.spec.ts` 1 件：`work/spatial-wasm/spatial.wasm` が未生成（`npm run spatial:build` の toolchain がない）。未実施扱い。
- e2e desktop：`design-path`、`practical-whiteboard`、`issue2-slide`（狭幅の Slide 発表を含む）、`canvas-r2`、`whiteboard-add-sticky`、`data-calendar` の 71 件通過。PC の Space＋ドラッグの Pan は `design-path` で確認。
- 画面写真（390／800／801px、200% で Pan 後）を見て、Pan・倍率・Fit が欄内に収まり、Pan 中は手のアイコンが押下状態になることを確かめた。ブラウザのエラーは fixtures の監視で 0 件。
- 全 e2e suite（production・cross など）は流していない（自動の Actions と manual dispatch は止めてある）。

## 範囲の外

- 幅 801px（狭幅でない 28px のステータス欄）で倍率の select の下端が 2px ほど欄からはみ出す。ベースから同じで、操作には影響しないため今回は変えていない。
- GraphSurface の拡大後のスクロール範囲は #111 で別に直す。
