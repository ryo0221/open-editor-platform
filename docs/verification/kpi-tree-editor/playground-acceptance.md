# KPIツリーEditorのローカル受け入れ

対象はOEPの `9d6058ee39bd6b200876069783ada87c29eae109` を基点にした通常Playgroundと独立Host。設計は [KPIツリーEditor v0.2](../../kpi-tree-editor-design.md)、計算と出版の入力契約は [#136](https://github.com/ryo0221/open-editor-platform/pull/136) と [#137](https://github.com/ryo0221/open-editor-platform/pull/137) を使う。

## 通常Playgroundでの操作

1. ライブラリから「KPIツリー」を作成する。青葉オフィスサービスの合成サンプルが開く。
2. 6月の処理時間を12分から7分に変更する。改善案の利益率は4%から9%になり、実績と基準予測は5%のままになる。目標値、表示、編集履歴は通常のPlaygroundから扱う。
3. 版を保存し、指標・対象月・集計範囲を選ぶ。「固定結果」で出版元の保存版と系列を選び、「Dataに出版」を実行する。推定値の出版には画面上で明示許可を指定する。
4. 保存版を指定して「固定結果を開く」。十進値・品質・Dataの版ID・計算根拠を表示する。後から別の版を確定しても、以前に出版した版は同じ値と版IDを返す。

| 対応範囲     | 内容                                                                                                                                                                                                        |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ローカル文書 | 作成・試算・目標値・指標編集、選択、Undo/Redo、確定版、再読込、native JSON。共有・注釈・テンプレート・リンク再利用の入口は提供しない                                                                        |
| 出版と読取   | 保存版と月・指標・範囲・系列を明示。1回につき1値を既存のStructured Dataへ変換。別タブの同一要求はWeb Locksで直列化し、IndexedDBの確定時にも保存状態を照合。最大64 runと既存の2 MiB上限を適用                |
| 権限と出典   | 同じローカルPlayground上の保存版を読み、閲覧専用時は出版を拒否する。元の保存版・receipt・必須依存辺が揃う場合に固定結果を返す。Data・索引の無効化通知が届いた場合、別タブに表示されている固定結果を破棄する |
| 対象外       | 外部の保存版に依存する出版、組織認可、PaoBubとOWD、汎用Data一覧・他Editorでの数値引用、AI提案、共同編集、正式性能評価                                                                                       |

KPIの成果物と版は既存のIndexedDBで保存する。run台帳と出版のData・receipt・依存辺は別のIndexedDB領域に保持し、直前の内容の照合と書き込みを同じトランザクションで行う。独立Hostも同じ照合を利用し、従来のlocalStorageの版は最初の保存時に移行できる。出版DataはKPIの読取境界を通して表示し、通常ライブラリのData検索・出力には登録しない。KPIのnative JSONに出版Dataやrun台帳は同梱されない。

## 再現条件

Node 24.19.0、npm 11.9.0、Playwrightのリポジトリ固定版、Debian Chromium 151。Playgroundのデスクトップ／iPhone 13相当390px、独立Hostの1260px／390pxを使用。固定Officeフォントは `npm run fonts:fetch` で取得する。

```sh
npm run typecheck
npm run check:areas
npm run check:files
npm run test:tooling
npm exec -- vite build
npm exec -- vite build --config vite.kpi-tree.config.ts
E2E_SUITE=kpi-tree.embed npm run test:e2e -- --workers 1
E2E_SUITE=office npm run test:e2e -- tests/e2e/kpi-tree-playground.spec.ts tests/e2e/kpi-tree-playground-mobile.spec.ts tests/e2e/enterprise-editors-playground.spec.ts tests/e2e/enterprise-editors-playground-mobile.spec.ts
```

独立Hostの既存7件と移行の試験は共通の `kpi-tree.embed` とnightlyのグループ2から実行できる。nightly全体の実行とは別に、上記コマンドで対象スイートを実行する。スクリーンショットとtraceはローカルのPlaywright出力に保持する。

## 保存の競合と出版の拒否

通常PlaygroundでKPIの下書きや版を書き込むときは、そのタブが直前に保存または読み込んだレコードとIndexedDBの現在値を照合する。変更を検出した場合は書き込みを拒否し、そのタブの編集を残す。JSONに書き出してから再読み込みすると、別タブが確定した版を開ける。確定版はIndexedDBへの保存成功後に履歴へ表示する。

推定値の許可不足などで出版を拒否した場合は、新しいrunを台帳へ追加しない。新規runとData・receipt・依存索引は、出版の適格性を確認してから同じIndexedDBトランザクションで保存する。途中の書き込みに失敗した場合も、新規runと出版レコードはどちらも残らない。

既存runを使う新規出版では、runと入力スナップショットの一致をData・receipt・依存索引を書き込むトランザクションで再確認する。別タブが無効化通知を送らずに台帳を削除しても、新しい出版レコードの確定を拒否する。

固定結果を返す直前に、出版レコードと照合済みのrun・入力スナップショットを同じ読取トランザクションで再確認する。検証中にrunが失われると、通知がなくても読取を拒否する。run台帳の無効化通知を受け取ったタブは、表示済みの固定結果も破棄する。

## 確認項目

| 条件         | 検証点                                                                                                                        |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| N01–N05      | サンプル作成、操作の原子性、目標と改善案の編集、実績と基準予測の保持、Undo/Redo                                               |
| N06–N08・N11 | 独立／通常Host、指標選択、ブラウザー狭幅、キーボード、合成compositionイベント                                                 |
| N09–N12      | 閲覧専用、推定許可、ブラウザー保存と別タブ、固定版の再読込、不正なnative hash、必須辺の欠落、元保存版が取得できない場合の拒否 |
| N13・N14     | 対象を固定した回帰とビルド、設計・実装範囲・残項目                                                                            |
| C01          | 合成compositionイベントまで。実機・OSの日本語IMEは別検証                                                                      |
| C02–C10      | 宣言する外部能力はnative JSONとローカル出版に限定。組織全体の失効確認、外部形式、AI・共同編集は別の受け入れ                   |

人が行う5分の初回試用、実機の日本語IME、製品連携、全nightly、性能計測は今回のローカル検証と別に記録する。
