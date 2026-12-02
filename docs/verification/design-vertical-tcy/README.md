# Design の縦書き：縦中横（数字と !?）

漫画の dogfood（第3話 PN-103「30分くらい」）で、縦書きの台詞の半角数字が行の頭に小さな横組みで出た。数字2桁は縦中横の扱いだったが、字の大きさを 0.8 倍にしていたので、1字分のマスに収まらず別の行のように見えた。`!?` などの半角の約物は横に寝ていた。

## 変えたこと

- 半角の数字は3桁まで（`第12話`・`30分`・`100%`）、半角の `!`・`?` は2つまで（`!?`・`!!`）を1字分のマスに立てて組む。4桁以上の数字は今までどおり1字ずつ横に寝かせる。`!!!` は `!!` と `!` に分ける。
- 縦中横の字は本文と同じ大きさで描き、横幅だけを1マス（字の大きさの 0.92 倍）に詰める（`textLength`）。
- ルビの親字や書式の境目が組の中にあるときは、そこで組を分ける（前からの2桁の規則を3桁と約物にも広げた）。
- 半角の `!`・`?` を行頭禁則に足した（`kinsokuNoLineStart`）。
- 画面（`canvas-ui` の `drawingPrimitives`）と書き出し（`exportDesignSvg`・`exportDesignFrameAreaSvg` の `drawingSvg`）はどちらも `editor-core` の `textPrimitives` を通るので、一か所で両方が直る。Document の縦書き（小説・EPUB）は別の組み方で、今回は変えていない。

## 確かめたこと（2026-12-02）

- `packages/editor-core` の単体テスト 17 files・141 tests が通った（`vertical-text.test.ts` に3つ足した）。
- 縦書きを使う他の package のテスト（design の paint-bounds・pagination-review、document の vertical・manuscript・sequence、document-export、animation-adapters）が通った。`slide-export/src/inspect.test.ts` は main でも `NotoSansCJKjp-Regular.otf` が無くて止まる（環境のため NOT RUN）。
- 吹き出しと同じ設定（34px、行送り 1.25、`overflow: fit`）で「30分くらい」「あと120分!?」「えっ!?／うそ!!」を Chromium で描き、直す前と後を目で比べた。画像は Git に入れない。
- 実際のページ（源暎アンチック）での見え方は、PaoBub の vendor を更新したあとに確かめる（NOT RUN）。
