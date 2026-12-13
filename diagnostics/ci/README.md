# 08｜光学計算の回帰試験

リポジトリ直下で Node.js 24、npm ci、Rust、wasm-pack を使用する。WASMを更新したときは配信用と同じ構成で再生成してから検査する。

| コマンド | 検証するもの |
| --- | --- |
| `npm run verify:types` | TypeScriptの診断をファイル・番号・内容・件数で照合。新規エラーで停止。 |
| `npm run verify:ci-tests` | 不合格・未実行・重複・欠落や同数の別エラーを検出する試験。 |
| `npm run verify:optics` | 円形開口の理論MTF、保存設計の波面4条件とMTF 96値。 |
| `npm run verify:optics -- --full` | 同じ波面4条件とMTF 3,616値。 |
| `npm run build:pages` の後に `npm run verify:browser` | 生成したdistを専用ポート5288で起動し、実ブラウザーでMTFとWorkerの経路を試験。WindowsはEdge、他はPlaywright Chromium。 |
| `npm run verify:analysis:integrated -- --profile full` | 光線追跡から画像シミュレーションまで28件。結果の漏れ・重複・不明な状態も失敗。 |
| `npm run verify:analysis -- --profile full` | 連続計算、Rustの数値試験、配信ビルドの確認を含む32件。ローカルでJSONとHTMLを `.tmp/analysis-verification/` に出力。 |

## 固定する入力と判断基準

[公開用モデルと条件](../../tests/fixtures/mtf-comparison/)はJSONのSHA-256を固定する。入力を更新するときは評価の理由、参照値の出所、単位と許容差を先に記録し、変更前後の結果をレビューする。通常の検査で参照値は上書きしない。案件固有の処方や外部の個人データを入れない。

- MTFは2026年12月8日のWindows CLI保存結果を使う。構成1・3、像高0～21.6 mm、格子129・257、幾何・回折、光源の3波長と550 nm、10・30 lp/mm。行キーとスペクトルを照合し、画角の絶対差は1e-10度以下、sagittal・tangentialは各1e-9以下。短い試験は格子129の像高0・14・21.6 mmを抜粋する。
- 波面RMSはコミット c9ccc14b のRust/WASMを基準に構成1・3のField 1・2、550 nm、格子33、保存した入射瞳径、保存像面、出射瞳基準、低次項の除去なし。格子の有効点数は完全一致、RMS差は1e-8 waves以下、未処理OPDから独立に再集計したRMSとの差は1e-12 waves以下とする。保存されていない参照球半径は入力しない。
- `tests/fixtures/retrofocus-angle.json` は 41122a62 の US3834556 から取得した0・23・46度の処方。公開サンプルの視野モードの変更から切り離す。球面系の独立した検証計算は絞り中心から物体側に逆追跡し、近軸光線から焦点距離を求める。像高の絶対差は1e-6 mm未満、歪曲は0.0002ポイント未満。46度では第4面の有効半径0.35 mmで主光線が遮られるので、直接計算は欠測、9×9の格子は四隅のみ代替経路を確認する。対照試験はメモリ上で同面の半径を0.36 mmにして全81点を確認する。歪曲率が単調という仮定は使わない。
- これらは実装変更の再現性を調べる。独立した理論試験は `diagnostics/psf-mtf-reference-verification.mjs` で円形開口の自己相関と解析解を照合する。外部ソフトや実測との全条件での一致は保証しない。

## 型エラーの削減

導入時点でTypeScript 5.9.3の診断が473件ある。既存診断も含む完全な一覧は `npx tsc --noEmit` で確認する。解決した診断は `npm run verify:types -- --record` でローカル記録を作り直し、減った項目だけが消えたことをレビューする。CIでは再記録を禁止する。
