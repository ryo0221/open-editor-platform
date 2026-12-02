# PaoBub #875・#877：狭い列に置いた EditorLayout のパネルと、点の地図の枠

日付：2026-12-02。PaoBub の洗い出し（[#875](https://github.com/ryo0221/paobub/issues/875)・[#877](https://github.com/ryo0221/paobub/issues/877)）のうち、Editor Platform 側で直すものの検証記録。PaoBub 側の修正は PaoBub #880。

## source と環境

- ベース：main `2ee70a5c2bbf009f89c6b7c283be97c45dbaaa81`。
- Linux、Playwright（同梱 Chromium）、既定の suite（`npm run build` の preview）。Safari／iOS 実機、PaoBub に組み込んだ状態は未実施（PaoBub は参照更新の PR で確かめる）。

## 原因と修正

- **EditorLayout の開いたときのパネル（#875）**：`ep-narrow`（引き出しの形）は EditorLayout 自身の幅（ResizeObserver）で決まるが、開いたときのパネルの状態は窓の幅（`matchMedia('(max-width: 800px)')`）だけで決めていた。Host が広い窓の中で狭い列を渡すと（PaoBub は左のナビ 240px の分だけ狭くなり、1024px のタブレットで約 760px）、左右のパネルが開いたまま図の上に重なり、「Close panels」の幕で図が覆われた。
  - 開いたときに EditorLayout 自身の幅が 800px 以下なら、左右のパネルを閉じて開く。使う人が覚えたパネルの状態（`ep-view:<viewKey>`）や Host の `defaultPanels`・`panels` に左右の指定があるときは変えない。好みとしては保存しない。開いた後の幅の変化ではパネルを動かさない。
- **点の地図の枠（#877）**：`LOCAL_POINT_POLICY.minimumFrameDegrees` が 0.1°（約 11 km）だったため、数百 m の範囲の点（工事現場など）が枠の中央の 1 か所に重なって描かれた。約 100 m（0.001°）にした。点が 1 つだけのときも有限の枠で中央に描く。表示の決まり（幅 5° 以内・緯度 70° 未満）は変えていない。

## 試験

| 試験                                                                                                               | 確かめること                                                                                                                                 | ベース           | 修正後 |
| ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- | ------ |
| e2e `layout-narrow-host-column.spec.ts`「whiteboard in a 760 px column…」「design in a 760 px column…」（desktop） | 1280px の窓で EditorLayout を 760px の列に置くと、`ep-narrow` で、左右のパネルは閉じ、幕は無い。ツールバーで開くと引き出しで開き、幕で閉じる | 失敗（幕が出る） | 通過   |
| 同「a wide layout keeps opening with its panels docked」                                                           | 1600px では今までどおり右のパネルが並んで開き、幕は見えない                                                                                  | 通過             | 通過   |
| unit `geo-inspector/src/point-map.test.ts`「points of one site…」                                                  | 東西 0.002°・南北 0.0012° 離れた 2 点が x で 200 以上・y で 100 以上離れ、枠（640×320）の内。点 1 つは中央                                   | —                | 通過   |

ほかに流したもの（修正後）：`npm run lint`（変えたファイル）、`npm run typecheck`、`vitest packages/geo-inspector packages/editor-ui`（135 通過）。
e2e は、狭い幅・中くらいの窓の幅・地図に関わる 17 ファイル（canvas-narrow-pan-mobile・design-host(-mobile)・audit・pr52-\*・schedule・structured-graph-scroll-reach ほか）を desktop／mobile で流し、170 中 162 通過・8 失敗。うち desktop の 7 件（audit.spec.ts:692、pr52-remaining.spec.ts の 4 件、pr52-review.spec.ts:159、schedule.spec.ts:33）はベースの source でも同じく失敗した。mobile の canvas-narrow-pan-mobile の slide（Pan を外すタップ：#112 の記録にある、スワイプ直後のタップが落ちる件）は、並べて流したときだけ失敗し、単独で 3 回ずつ流すと 12 件とも通過した。
`node scripts/e2e/affected.mjs` は editor-ui の変更で 227 ファイルを選ぶ。全部は流していない。
