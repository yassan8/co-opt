# 08｜光学計算の回帰試験

リポジトリ直下で Node.js 24、npm ci、Rust、wasm-pack を使用する。WASMを更新したときは配信用と同じ構成で再生成してから検査する。

| コマンド | 検証するもの |
| --- | --- |
| `npm --prefix tools/development run check` の後に `npm run verify:diagrams` | 生成したLikeC4をサーバーなし・オフラインで開き、全ビューの表題と描画を検査。自動化・優先順位・現在のCI・実装全体・スマホ・自由曲面2図・評価・制約・FFT・PSF・計算経路の11図では、主要な工程の有無、矢印数の下限、1440×930の表示内に収まるかも確認。 |
| `npm run verify:wasm-threads` | 任意の並列版の検査。標準のRust-WASMと別に共有メモリ版を作り、同一OPDでMTFの数値とRayonの実参加を照合。[準備と判定](../../documentation/architecture/execution-ui.md#並列版の追加試験)を参照。 |
| `npm run verify:analysis -- --profile full` | 幾何光学、波面、PSF、MTF、結像、実行環境の総合試験。`CARGO_TARGET_DIR` 等を指定した場合、単独のRust計算核テストには配下の `co-opt-wasm-host-tests` を使い、Desktop依存関係の同名ライブラリの上書きを防ぐ。 |
| `npm run verify:types` | TypeScriptでプロジェクト全体を検査し、エラーが1件でもあれば停止。 |
| `npm run verify:ci-tests` | 不合格・未実行・重複・欠落や同数の別エラーを検出する試験。 |
| `npm run verify:optics` | 円形開口の理論MTF、保存設計の波面4条件とMTF 96値。 |
| `npm run verify:optics -- --full` | 同じ波面4条件とMTF 3,616値。 |
| `npm run build:pages` の後に `npm run verify:browser` | 生成したdistを専用ポート5288で起動し、実ブラウザーでMTF、Worker、最適化の別窓、計算経路を試験。解析一覧と光学諸量、最適化、光路図、ガラスマップの操作欄も幅320〜1024pxの5段階で確認。WindowsはEdge、他はPlaywright Chromium。 |
| `npm run verify:surface` | [自由曲面・瞳・設計感度](../../documentation/architecture/surface-pupil-ad.md)の旧設計の維持、WASM、保存・再読込、勾配、最適化とエラー。硝材の学習順位、開口更新後の再検査と取り消し、CLI・MCPの設定も照合する。Rust単体、実ブラウザー、Desktop、外部光線の比較は別途実行。 |
| `npm run verify:local-api` | CLIのJSON・CSV、MCPの9操作、保存設計の数値一致、上書き拒否と読み取り範囲を検証。先に `npm run build:desktop-ui` を実行。 |
| `npm run verify:workspace-api` | 保存設計の19計算器とオフライン画面の全解析、KKT-SQPと連動半径、入力エラーを確認。起動済みサーバーは不要。 |
| `npm run build:desktop-ui` の後に `npm run verify:offline` | PlaywrightのChromiumとWebKit（`npx playwright install chromium webkit`）でポート5289のDesktop画面の外部HTTP要求、読み込みエラー、MTF、波面RMS、自由曲面の編集と保存・勾配を検査。 |
| `npm run verify:desktop` | Windows x64とMac arm64のTauriで、非表示のWebViewとRust IPC、最適化、全解析の数値応答を検査。N-BK7、固定屈折率、ズーム広角端の複素瞳MTFをオフラインWebと照合する。CLIと同じ実行可能なブラウザーが必要。DesktopジョブではChromiumのヘッドレス版も用意する。 |
| `npm run package:tools` の後に `npm run verify:package` | Windows x64とMac（Apple Silicon）でNode.js 24同梱ZIPを展開。空白と日本語を含むパスで起動し、CLI・MCPの応答と数値を再確認。Windowsの開発用検査ではPowerShell 7を使用する。 |
| `npm run verify:analysis:integrated -- --profile full` | 光線追跡から画像シミュレーションまで28件。結果の漏れ・重複・不明な状態も失敗。 |
| `npm run verify:analysis -- --profile full` | 連続計算、Rustの数値試験、配信ビルドの確認を含む32件。ローカルでJSONとHTMLを `.tmp/analysis-verification/` に出力。 |

Actionsの実行概要で、既存・新規の型診断数、照合済みの波面RMSと有効点数、MTFの比較数・最大差・許容差を確認できる。途中で停止したときは、未合格の工程と該当するジョブのログを確認する。

## 固定する入力と判断基準

[公開用モデルと条件](../../tests/fixtures/mtf-comparison/)はJSONのSHA-256を固定する。入力を更新するときは評価の理由、参照値の出所、単位と許容差を先に記録し、変更前後の結果をレビューする。通常の検査で参照値は上書きしない。案件固有の処方や外部の個人データを入れない。

- MTFは2026年12月8日のWindows CLI保存結果を使う。構成1・3、像高0～21.6 mm、格子129・257、幾何・回折、光源の3波長と550 nm、10・30 lp/mm。行キーとスペクトルを照合し、画角の絶対差は1e-10度以下、sagittal・tangentialは各1e-9以下。短い試験は格子129の像高0・14・21.6 mmを抜粋する。
- 波面RMSは下表の値を使う。構成1・3のField 1・2、550 nm、格子33、保存した入射瞳径、保存像面、出射瞳基準、低次項の除去なし。格子の有効点数は完全一致、RMS差は1e-8 waves以下、未処理OPDから独立に再集計したRMSとの差は1e-12 waves以下とする。保存されていない参照球半径は入力しない。
- `tests/fixtures/retrofocus-angle.json` は 41122a62 の US3834556 から取得した0・23・46度の処方。公開サンプルの視野モードの変更から切り離す。球面系の独立した検証計算は絞り中心から物体側に逆追跡し、近軸光線から焦点距離を求める。像高の絶対差は1e-6 mm未満、歪曲は0.0002ポイント未満。46度では第4面の有効半径0.35 mmで主光線が遮られるので、直接計算は欠測、9×9の格子は四隅のみ代替経路を確認する。対照試験はメモリ上で同面の半径を0.36 mmにして全81点を確認する。歪曲率が単調という仮定は使わない。
- これらは実装変更の再現性を調べる。独立した理論試験は `diagnostics/psf-mtf-reference-verification.mjs` で円形開口の自己相関と解析解を照合する。外部ソフトや実測との全条件での一致は保証しない。

## 波面の参照値を更新した理由

旧基準（c9ccc14b）は近軸焦点から射出瞳までの距離を、最終面を原点とする距離に流用していた。2026年12月の更新では絞りから最終面までの近軸行列で射出瞳の位置を求める。虚瞳では主光線に沿って瞳側の半球まで戻る符号を保つ。以下は自動計算の検査で、保存済みの指定値は変更しない。

| 構成 | Field | 最終面からの射出瞳位置 (mm) | 参照球半径 (mm) | 有効点 | 旧RMS (λ) | 修正後RMS (λ) |
|---:|---:|---:|---:|---:|---:|---:|
| 1 | 1 | -43.36014763 | 44.41714763 | 793 | 0.75990297705 | 0.75493257424 |
| 1 | 2 | -43.36014763 | 46.18056514 | 797 | 0.74147969719 | 0.73529434037 |
| 3 | 1 | -88.02836933 | 89.03636933 | 793 | 0.16982328323 | 0.16893713127 |
| 3 | 2 | -88.02836933 | 90.13218116 | 733 | 0.33796614990 | 0.33701631904 |

処方、波長、像面、標本数、許容差は変更していない。[検査側](optics.mjs)は光線の高さと傾きから別に射出瞳位置を求め、参照球半径は絶対差1e-8 mm以内、5点以上の符号付き光路差は1e-7 µm以内で確認する。[別のトリプレット](../../documentation/architecture/requirement-validation.md)ではOptilandの実光線からも検証する。

## 干渉・公差・設定の検証

[検証一覧](../software-validation/manifest.mjs)のうち、干渉計・分散・回折格子・検出器・公差・Undoなどの公開データ試験15件は、CIのWebジョブで `--only` に列挙する。広帯域の直接呼び出しは、光線の配列を作る前に、空間サンプル数と実際に選択した波長数の積を確認する。1回の起動で100万本を超える要求はエラーにし、自動でサンプル数を減らさない。全波長の過大な要求と、同じ光源で1波長だけ選択した場合の両方を検査する。実測値や個人の入力を必要とする項目は対象外。

## Desktopの配布物を検査する

WebのタブとDesktopのアイコンは `public/manual/co-opt-tab.svg` を共用する。SVGを更新したら `npm run icons:desktop` でWindowsのICO、MacのICNS、各サイズのPNGを作り、`npm run icons:desktop -- --check` で再生成結果と照合する。OSのアイコンはSVGの標準色（青）に固定する。

`npm run build:desktop -- --ci --bundles nsis -- --locked`（Macは `nsis` を `app` に置き換える）で本体を作る。`npm run verify:desktop` は同じUIとコマンド登録をテスト用の別プロセスで起動する。間隔10 µmの水平方向の2点像に対して、縦は1、横は |cos(π × 0.010 × f)|。0、25、50 lp/mmで各方向の絶対差を1e-9以下とする。

`node scripts/stage-desktop.mjs` はWindowsでNSISと本体のCPU種別、両方のアイコンの各サイズを検査する。MacではZIPから展開したアプリのバージョン・arm64・アドホック署名と、Info.plistが指定するICNSの内容を確認する。Windowsの本体名とアプリ設定の識別子は既存環境との互換性のため維持する。性能測定用の2本はアプリに同梱しない。`src-tauri` で `cargo run --release --example optimizer_profile -- <project.json>` または `cargo run --release --example spot_batch_profile -- <project.json>` から起動する。

## 型検査

TypeScript 5.9.3 の許容エラーは0件。既存の460件は検査範囲を維持して解消した。ローカルで全診断を確認するには `npx tsc --noEmit --pretty false` を使う。TypeScript の更新時に限り、エラーの解消後に `npm run verify:types -- --record` でバージョンを更新できる。エラーを含む記録とCIでの再記録は拒否する。
