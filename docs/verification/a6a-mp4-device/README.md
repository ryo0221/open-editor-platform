# A6a：MP4（WebCodecs H.264＋AAC）の実機確認 harness

tokiwa-ecosystem #15 経路B の A6a（可否の確認だけ）で使う harness の写しです。製品コード・通常ビルド・能力の登録には入れません（packages/ の外）。
正本は PaoBub Project「短編映画の制作基盤（OEP）」の成果物 docs/mp4-device-evidence.json（work/a6a）で、ここは実機で流すための写しです。

- probe.html：isConfigSupported で H.264（avc1.42001f）と AAC-LC（mp4a.40.2）を調べ、10 秒の fixture を MP4 に多重化して保存する。AAC の priming と padding は edit list（elst）で示す。
- run.py：ループバックの HTTP で probe.html を配り、指定した Chrome で開いて fixture.mp4 / h264-only.mp4 と browser.json を --out に保存する。
- verify.py：書き出し側のコードを使わず、ffprobe／ffmpeg と独立した elst パーサーで実 bytes を検証し、c5.json に記録する。

```
python3 harness/run.py --chrome <chrome の実行ファイル> --out <出力先>
python3 harness/verify.py --out <出力先>
```
