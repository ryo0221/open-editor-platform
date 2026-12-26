# 品質検査（`check:quality`）

コードの品質が今より悪くなる変更を止める検査です。既にある超過は許し、増えたときだけ失敗します。

```sh
npm run check:quality                    # origin/main から分かれた後の変更を調べる
npm run check:quality -- --base <ref>    # 比べる相手を変える
npm run check:quality -- --update        # 良くなった分だけ、記録した上限を下げる
npm run check:quality -- --json <file>   # 数値を JSON で残す
```

コミットしていない変更と新しいファイルも対象です。4 コアの環境で 40 秒ほどかかります。

## 何を調べるか

検査は 2 つあり、どちらかが悪くなると失敗します。

1. **全体値：** リポジトリ全体の数を、`scripts/quality/baseline.json` に記録した上限と比べます。
2. **変更箇所：** 変更したファイルの前後を比べます。ほかの変更で全体値に余裕ができていても、この変更で増えた分は見逃しません。変更したファイルの間でコードを移しただけなら、増加とは数えません。

| 指標                                         | 数えるもの                                                           |
| -------------------------------------------- | -------------------------------------------------------------------- |
| `largeFiles`                                 | 1,000 行を超えるファイル（TypeScript、`.mjs`、Python）               |
| `longFunctions`                              | 100 行を超える関数                                                   |
| `complexFunctions`、`highlyComplexFunctions` | 循環的複雑度が 20、50 を超える関数                                   |
| `anyTypes`、`doubleCasts`                    | `any`、`as unknown as`                                               |
| `uncheckedJson`                              | `JSON.parse` の結果を検査せずに型へ当てはめる箇所                    |
| `silentCatches`                              | 失敗を黙って捨てる `.catch`                                          |
| `suppressions`                               | `eslint-disable` と `@ts-expect-error` など                          |
| `workerStarts`                               | `new Worker`                                                         |
| `testSkips`、`fixedWaits`                    | 飛ばす試験と限定する試験、`waitForTimeout`                           |
| `duplicatePercent`                           | 60 トークン以上続けて一致する部分の割合（全体値だけ）                |
| `copiedFunctionGroups`                       | 別々のファイルにある、本体が同じ関数の組（全体値だけ）               |
| `filesInCycles`、`packagesInCycles`          | 循環する参照に入っているファイルと package（全体値だけ）             |
| `unusedDependencies`                         | package.json に書いてあるのに、その package のどこにも名前がない依存 |
| `unusedClasses`                              | 製品コードの文字列に名前がない CSS のクラス                          |
| `unusedDeclarations`                         | どこからも使われない関数・型・定数（全体値だけ）                     |

`testSkips` と `fixedWaits` は試験だけ、`largeFiles` と `suppressions` は全体、そのほかは製品コードだけを数えます。変更箇所では、大きさも 1 つずつ調べます。

| 対象           | 新しく超えると失敗 | 既に超えているものは、1 回の変更でこれより増えると失敗 |
| -------------- | ------------------ | ------------------------------------------------------ |
| ファイルの行数 | 1,000 行           | 100 行                                                 |
| 関数の行数     | 100 行             | 50 行                                                  |
| 関数の複雑度   | 20                 | 10                                                     |

製品コードの行数、最長の関数、null でないと断定する `!` の数は、推移を見るために表示するだけです。数値計算では配列の参照ごとに `!` が要るため、増えても失敗にしません。

### 使われない宣言

`unusedDeclarations` は、入口からたどって届かない宣言を数えます。入口は、試験、`scripts/`・`examples/`・実験・設定ファイル、package が公開する `exports`、HTML が読むファイルです。使われない関数だけが呼んでいた関数も、一度に見つかります。

- package の公開 API は、このリポジトリで使っていなくても数えません。外部の Host が使っている可能性があるためです。
- 試験だけが使う宣言も数えません。
- 読み込むだけで処理が動く宣言（`const stop = listen(handler)` など）は、名前が使われていなくても数えません。
- 同じ名前の変数がほかにあるだけで「使われている」と判断することがあります。見逃しはありますが、使われている宣言を不要とは判断しません。文字列で組み立てた `import()` だけは追えません。

**消さない 4 件：** `packages/video-core/src/pcm/` の `prepare.ts`（3 件）と `source-port.ts`（1 件）です。この 2 ファイルは、音声の数値を確かめた時点の内容と 1 バイトも違わないことを `archive-check.mjs` が検査します。消すには、その確認をやり直す必要があります。

**消さない CSS 1 件：** `packages/editor-ui` の `ep-overflow-hide` です。公開している CSS なので、外部の Host が付けている可能性があります。

削除する前に、文書に載せた公開 API、保存データの読み込み、文字列による参照、外部の利用を 1 件ずつ確かめてください。

## 失敗したとき

まずコードを直します。新しい関数は分け、試験は機能ごとの別ファイルに置き、既にある共通部品を使います。

直さないほうがよい理由があるときだけ、上限を上げます。上限の引き上げは、必ずレビューで確かめる変更です。`baseline.json` の `reviewed` に項目を足し、PR の本文にも理由を書きます。

```json
{
  "metric": "doubleCasts",
  "to": 228,
  "reason": "カーネルの binding に型定義がないため",
  "issue": "#408"
}
```

- 全体の上限を上げるときは、`limits` の値も同じ `to` に変えます。項目がない引き上げや、上限の削除は失敗します。
- ファイルや関数の大きさを認めるときは `file` を、関数ならさらに `name` を書きます。`metric` は `fileLines`、`functionLines`、`complexity` のどれかです。
- 効くのは、その項目を足した変更の中だけです。マージした後の変更には、改めて項目が要ります。

検査は足された項目を `REVIEW NEEDED` として表示します。`--update` が上限を上げることはありません。

## PR に書く増減の表

```sh
npm run quality:report                   # origin/main から分かれた後の変更
npm run quality:report -- --base <ref>
```

コミットした後に実行します。製品と試験の増減行数、関数・型・依存の数、複雑度の前後を、そのまま PR に貼れる表で出します。「移しただけの行」は、別の場所で消えた行と同じ内容の行です。コードの減らし方は[設計](improvement-design.md)にあります。

## 限界

- 検査は手元で実行します。自動の CI は止まっているため、実行しなければ止まりません。PR に結果を書いてください。
- 大きな関数が、許された幅の中で少しずつ増え続けることは止めません。推移は[監査の記録](../verification/code-quality/README.md)で比べます。
- 書き方が違うだけの同じ処理は、重複として見つかりません。
