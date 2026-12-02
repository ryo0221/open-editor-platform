# 固定した両 core で fixture を再検証する

両 core を含む main では `npm ci --no-audit --no-fund` に続けて `npx --no-install vitest run --config docs/verification/enterprise-editors/vitest.integration.mjs` を実行する。

[検証記録](README.md) のマージ前の結果を再現する場合は、当時の基準 main の一時 checkout に固定 head のパッケージを取り込み、合成の workspace lock を作る。

一時 checkout のルートで次を実行する。各 SHA はローカルに取得済みとする。`integration_checkout` はこのPRのcheckoutへの絶対パスに置き換える。

```sh
git archive d1ce3616e378d89f02bff5cf2770623383952aff packages/business-process-core | tar -xf -
git archive be01d2c415ea92a6eecc8bf03c0a71a74577e718 packages/business-finance-core | tar -xf -
mkdir -p docs/verification/enterprise-editors tests/fixtures
integration_checkout=/path/to/enterprise-editors-pr
cp "${integration_checkout}"/docs/verification/enterprise-editors/{workspace-fixture.test.ts,vitest.integration.mjs} docs/verification/enterprise-editors/
cp "${integration_checkout}"/tests/fixtures/enterprise-editors.json tests/fixtures/
npm install --package-lock-only --ignore-scripts --no-audit --no-fund
npm ci --no-audit --no-fund
npx --no-install vitest run --config docs/verification/enterprise-editors/vitest.integration.mjs
```

[試験](workspace-fixture.test.ts) は workspace の公開 entrypoint を利用する。通常の Vitest 対象には含めず、両 core の入った checkout で明示的に実行する。固定版の比較 record、期間違いの selector の拒否、各指標の単位・状態・basis、明示した月別の配列からの ROI／回収を確認する。予測の元となる pin、型付き変換の採用と認可、費目重複の拒否、依存辺はモデル／Host の機能として実装後に試験する。算術試験では指定の例の期首支払だけを扱う。
