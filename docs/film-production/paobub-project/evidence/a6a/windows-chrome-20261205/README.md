# A6a：Windows Chrome での実出力（2026-12-05）

- 実行：Ryo の PC（Deneb）。Windows 11 Home 10.0.26200、Chrome 158.0.8127.89（headless）、Intel Iris Xe。run.py は Windows の Python 3.12.10。
- harness：ryo0221/open-editor-platform claude/project-thread-pqd525 @ 3ceb636 の docs/verification/a6a-mp4-device/harness（work/a6a の docs/mp4-device-evidence.json の harness と同内容）。
- 実出力：fixture.mp4、175,272 bytes、SHA-256 c78c9080107dd0dc9b10148f10cdd12f1e2effea385f4d23545b00f025d1f995。原本の写しは OEP 77273b5 の docs/verification/a6a-mp4-device/out/windows-chrome/。
- このフォルダ直下の c5.json：同じ PC の WSL（Ubuntu 22.04、ffmpeg/ffprobe 4.4.2）で verify.py を流した結果。総合 FAIL。videoDecode は `-fps_mode` が 4.4 に無いため FAIL、audioPts は 4.4 の show_frames に `pts` が無いため FAIL（KeyError）。判定は書き換えていない。
- verify-ffmpeg6.1/c5.json：同じ bytes（SHA-256 一致）を、PaoBub Runner のコンテナ（Ubuntu 24.04、ffmpeg/ffprobe 6.1.1-3ubuntu5）で同じ verify.py に通した結果。総合 FAIL。13 件中 12 件 PASS、primingPadding が FAIL（先頭 128 サンプルの RMSE 0.363 が閾値 0.18 を超える。末尾は 0.025。ブラウザの記録は priming 0、padding 4352）。
- 標準プレーヤーでの再生と聞き取りは NOT RUN（Ryo の確認待ち）。
