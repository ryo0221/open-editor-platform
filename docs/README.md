# ドキュメント案内

起動方法は[root README](../README.md)、現在の対応範囲は[実装状況](status.md)を参照してください。
文書を追加・更新する際は[文書の記載方針](documentation-guide.md)で記載先を確認します。

## 利用・組み込み

| 目的                                    | 文書                                                                                                                                                                                                  |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 操作の意味とEditorごとの違いを知る      | [Surface契約](surface-semantics.md)                                                                                                                                                                   |
| アプリケーションへ埋め込む              | [埋め込みAPI](embedding.md)・[Host組み込み](host-integration.md)                                                                                                                                      |
| 共同編集を接続する                      | [接続手順](editor-collaboration-integration.md)・[対応範囲](editor-collaboration-coverage.md)・[Hostの責任](collaboration-host.md)・[外部Editorの共同編集（提案）](extension-collaboration-design.md) |
| テンプレート・再利用を使う              | [テンプレート操作](template-authoring.md)・[カタログ](template-catalog.md)・[再利用の構成](reuse-composition.md)                                                                                      |
| 成果物間の参照・ファイル出力を使う      | [参照契約](artifact-references.md)・[成果物をまたぐ引用の設計案](cross-artifact-citation-design.md)・[出力契約](artifact-output-contract.md)                                                          |
| Officeファイルを扱う                    | [出力UIと対応形式](office-export-ui.md)・[取り込み](office-import.md)                                                                                                                                 |
| React UI・DesignのReact出力を使う       | [React UI組み込み](react-ui-integration.md)・[移植手順](react-ui-portability.md)・[Design連携](design-react-contract.md)                                                                              |
| 外部の参照元を読む（Geo・Data・GitHub） | 読取契約・ADR 016                                                                                                                                                                                     |
| 外部の提案をdomainの差分で確かめる      | [提案のdomain別の差分](proposal-review.md)                                                                                                                                                            |
| 外のAIから全Editorを操作する（設計）    | [全Editorに共通の操作の約束](agent-operations-design.md)・[Node Host向けSDK](agent-headless-guide.md)・[Remote MCP 見本](../examples/remote-host/README.md)                                           |
| 成果物をカードで共通に見せる（設計）    | [成果物の共通表示](deliverable-display-design.md)                                                                                                                                                     |
| Graph・Designの機能を組み込む           | [Graph契約](structured-graph-contract.md)・[Graph表示設計](graph-reading-design.md)・[Design headless操作](design-headless-contract.md)・[prototype](design-prototype-contract.md)                    |
| Animation・Geoを使う                    | [Animation 2D](animation/production-2d-design.md)・[Geoガイド](geo-guide.md)                                                                                                                          |

## 開発・設計

インタビュー・ヒアリング・アンケートの定性／定量分析：[利用ガイド](research/guide.md)・[設計](research/design.md)・[検証報告](verification/research-editor/README.md)。8ビューと共通モデル、根拠の追跡、Host との境界。

計算領域の設計：[共通計算](calculation/design.md)・[分析ノート](analysis-notebook/design.md)・[見積・積算・工程](design-estimation/design.md)。初期設計の検証記録と現在の実装記録は区別します。
AI自律設計デモの設計世代を比べて採用する：[利用ガイド](autonomous-design/comparison-history-guide.md)・[設計](autonomous-design/comparison-history-design.md)・[検証記録](verification/autonomous-design/README.md)。

コード品質と開発基盤の改善：[品質検査の使い方](quality/quality-check.md)・[設計](quality/improvement-design.md)・[監査の記録](verification/code-quality/README.md)。

形状を変えたSTEPを独立に再解析し、収束と安全率を確かめる：[仕様と検証記録](cad-step-series.md)。
Slideの動き・書き出し・文書からの作成の設計：[スライドの動きと書き出し](slide-motion-design.md)。
短編映画制作（Video・Audio・Animation連携・Storyboard/Animatic）の設計：[B0 設計](film-production/README.md)・[WebM/Opus 16ケースの照合](verification/issue-156/README.md)。

| 目的                            | 文書                                                                                                                                                   |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 開発に参加する                  | [開発者ガイド](developer-guide.md)・[作業ルール](../AGENTS.md)                                                                                         |
| 全体の構成を理解する            | [アーキテクチャ](architecture.md)・[種類の登録と領域境界（設計）](kind-registry-design.md)                                                             |
| Editorを追加・拡張する          | [Editor開発ガイド](editor-development.md)・[受け入れ条件](editor-acceptance.md)・[Extensionのadd-on](extension-addons.md)                              |
| Fiction Mapの操作・pure native  | [操作ガイド](fiction-map/user-guide.md) / [headless model API](../packages/fiction-map/README.md) / 設定から作る制作デモ計画                           |
| Designのパス編集・曲線APIを使う | [操作ガイド](vector-authoring/guide.md)・[設計と受け入れ条件](vector-authoring/design.md)・[実装計画](vector-authoring/implementation-plan.md)         |
| 分析手法を試す（試作）          | [Fishbone・FTA](prototypes/fishbone-fta.md)・[FMEA](prototypes/fmea.md)・[分析間の要素参照の設計案](analysis-references-design.md)                     |
| 工程定義を編集する（設計）      | [工程定義の Editor の設計](workflow-definition-editor-design.md)                                                                                       |
| 設計・検証を記録する            | [設計テンプレート](editor-proposal-template.md)・[検証報告テンプレート](editor-verification-template.md)・[記載先と更新ルール](documentation-guide.md) |

## 検証・運用・履歴

- [実装状況と制限](status.md)：現在の対応範囲と各機能の根拠への案内。
- `docs/verification/<topic>/`：topicごとのsource・環境・実施結果。例：[React UIの受け入れ記録](verification/issue-24/README.md)。各記録は対応する機能文書から参照します。
- [環境・資産・CI](repository-assets.md)：フォント、ファイルサイズ、CI運用、生成資料の保持と取得。
- [実装報告の履歴](history/status-2026-10-19.md)：文書整理前の記録。現在の状態はstatusで確認してください。

公開版では、公開用のREADME・statusなどが適用されます。公開範囲に応じて文書とリンクを確認します。

- 見積・積算・工程の利用とHost接続（実装中）
- [計算・分析ノートの利用とHost接続](analysis-notebook/guide.md)
- [計算・分析ノートの検証記録](verification/analysis-notebook/README.md)

長編Document・Designの複数ページ: [Host契約](authoring-contract.md) / [設計](novel-comic-design.md) / [検証](verification/novel-comic/README.md)。

後続の制作能力: [Designページ線画・吹き出し](design-page-artwork.md) / [Document出版出力の段階設計](document-publishing-design.md) / [水平EPUBの検証](verification/document-epub/README.md)。

漫画制作UXの後続提案: [共同ネーム・作画・参照・出力の設計](manga-creation/design.md)。現行能力、追加仕様、未決事項と段階別の受入条件を分けています。

漫画専用画面と通常Designを同じ原稿で往復する: [操作・APIガイド](manga-creation/guide.md) / [ワークスペースとコマ境界の設計](manga-creation/workspace-design.md)。直線分割・連動境界・通読・提案採用のlocal/native実装と制限を説明します。

PLATEAUの3D形状から建物別の編集可能な背景線を作る任意Host: 使い方・制限。カメラとソースはHost、投影した線は既存Design原稿で扱います。

小説専用画面と通常Documentを同じ原稿で往復する: [小説ワークスペースの設計案](novel-creation/workspace-design.md)。漫画と共通にする部分、日本語組版の段階、文字数・表記照合を整理しています。

通常PlaygroundのDesignで線・画像を編集する: [ペン入力・提案の比較と採用](playground-inking.md) / [限定PNG編集](design-raster-editing.md)。人物・動物別の生成presetや作品制作Hostはこの汎用契約に含めません。

CAD部品の構造・熱の解析（荷重・拘束の引き継ぎ、meshing、線形静解析）: R3の設計差分・ADR 020。

AI自律設計デモ（要求の確認・ブラケットの再設計・設計記録、提案段階）: [設計記録の共通仕様と設計実行の設計](autonomous-design/execution-design.md)。

回路基板（PCB）の設計（外形・層・部品・ネット・配線・DRC・製造データ・3D、Raspberry Pi 5の例）: 回路基板の開発計画・ADR 021。

回路図・回路シミュレーション（DC・過渡）・PLCラダーと回路の連成（計画）: 回路図・回路シミュレーション・PLCラダーの開発計画。

車両開発シミュレーション（空力・衝突・防水・熱、凪の例）（計画）: 車両開発シミュレーション（凪）の開発計画。

施工図・制作図のエディタ（用紙・投影図・断面図・寸法・部品欄・部材リスト・PDF/DXF、塔・時計・電動の動力系の例）（計画）: 施工図・制作図のエディタの開発計画・ADR 022・検証の記録。

工場のデジタルツイン（離散事象の物流シミュレーション：設備・バッファ・コンベヤ・稼働の内訳・ボトルネック、e-Axleの組立工場の例）（計画）: 工場のデジタルツインの計画・ADR 023・検証の記録。

キャラクター・3Dアニメーション（モデリング・リグ・キーフレーム）: [Characterの設計](character/README.md)・ADR 019。

キャラクター・舞台設計モード: D0設計提案。CH/LO正本、Host参照、部位レイヤー、proposal差分とprovenanceの依存関係を整理しています。

Character Mode（D1）: CH人物表を正本とするカード・設定画・候補・部位編集の参照Host。既存Data/Designとproposalを再利用します。

Setting Mode（D2a）: 世界の覚え書きのLO見出しを正本とする舞台設計。D1 HostとDocument/Designを再利用します。

小説・漫画の横断制作（D3a）: 既存Workspace右ペインの人物・場所参照、設定編集からSceneへの復帰、exact versionと明示更新。地図に依存しません。

ラフからレイヤー別清書: nativeラフ修正、基準保存版、画像レイヤーの生成依頼と比較/採否。AI実行とWorkflowは消費Host側。

作品世界と制作前提の接続: CW1の採用版と資料往復、CW2の明示した生成接続、CW3のlocal地図・場所・設定画・Scene参照。既定Hostの実AI、実生成品質、利用製品での受入は別段階です。

物語タイムライン（設計）: 裏側の出来事、提示順、人物の認識、世界線を既存の正本とつなぐ編集モード。受入シナリオで二世界・回想・変更影響・保存を具体化しています。T0契約で正本・保存・依存粒度とfixtureを確定しています。参照Hostの診断・試算と受入記録で実装範囲を確認できます。

物語タイムラインの診断根拠・例外・変更影響: 既存reader/resolverの責務、保存後の例外照合、facet伝播を整理した採用済み設計です。#693の実装・検証記録と最終受入・main反映を参照してください。

物語ボードの使い方: 一枚のWhiteboardで人物別Timeline・固定地図・カード・自由メモを確認します。共通時点、人物/場所/筋の表示条件、owner別保存と元資料往復に対応。Hostへの組み込みは契約、受入範囲は最終検証。

Native要素の読取と本文提案: domain adapter契約。
