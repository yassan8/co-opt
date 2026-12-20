# 01｜実装状況と開発優先順位

2026年12月20日。新しい硝材探索の試験条件は [v0.1.3 の比較結果](glass-vector-study.md#v013-の実測結果) に示す。12月19日の調査の基点は `main` の `a81f6170`。CPUでの光線の分割とWindowsのGPUによる球面系の像面追跡・微分は、以降の開発版で検証した。配布状況は[リリース](https://github.com/yassan8/co-opt/releases)で確認する。

**次は、Web・Desktop・CLI・MCPで、採択前後と棄却後の処方を照合する回帰試験を整える。** ダブルガウスでは、開口半径の更新で最も薄いレンズが入れ替わり、更新前の条件で計算した候補を繰り返し棄却していた。最適化を速くするには、採択できる条件を固定してから、再追跡と微分にかかる時間を減らす必要がある。

[01の目次](README.md) · [LikeC4の正本](co-opt.c4) · [最適化の基準処方](optimization-benchmarks.md) · [計算精度と速度](native-validation.md)

LikeC4では「実装状況と不足点」`implementationStatus` →「今後の開発優先順位」`priorities` →「自動開口と全レンズのコバ厚」`autoEdgeChecks` と進む。現状図は `implemented` と `ciToday`、移行案は `commonApi` と `changeFlow`。

## 進める順番と完了条件

| 順 | 担当 | 何をするか | 完了とする条件 |
| --- | --- | --- | --- |
| P0 | 08 ＋ 02 | 採択と棄却を再現する共通試験を固定する | 4入口からトリプレットとダブルガウスを使い、各レンズの評価半径・コバ厚、最小値、焦点距離、Fナンバー、歪曲、評価値合計を採択時と保存後で照合する。固定開口と自動開口、棄却時の復元、最薄レンズの交代を試し、中心厚と空気間隔の下限も独立に確認する。 |
| P1a | 03 ＋ 06 | 時間の内訳をWebとDesktopで測る | 同一処方・同一条件で微分、再追跡、補正、硝材交換、転送、描画を記録する。まず横収差の24条件と歪曲の再試行を分けて測る。重複する時間を足さない。初回と反復、光線数、採択数と最終性能を添える。 |
| P1b | 02 ＋ 03 | 時間を占める処理から共通Rustへ移す | 光線束や残差をまとめて処理する。直列FP64を基準にRayonとWASMで通過判定、値、勾配を照合する。転送を含めて時間が短縮し、必須条件を維持した変更だけを採用する。 |
| P2a | 02 ＋ 07 | 保存設計から直接実行できる操作を増やす | 最適化と評価の条件を共通化する。ブラウザーなしのCLIとMCPが同じデータを受け取り、単位、実行先、失敗理由、停止時の評価を返す。UI固有の連続操作は分けて残す。 |
| P2b | 05 ＋ 08 | 入出力と公開範囲の検査を広げる | 波面RMSからMTFと最適化へ広げる。追加・削除・単位変更を試し、型、CLIヘルプ、MCP、Web、Desktopへの反映漏れを検出する。影響不明の変更と配布前は全体を検証する。 |
| P3 | 04 ＋ 09 | 時間を短縮できる処理に絞ってGPUを採用する | Windowsのスポット追跡・微分とFFTで、転送込みの初回・反復速度と数値誤差、失敗時のCPU復帰を継続して検査する。大量光線・Metal・WebGPUは個別に採否を決める。有料の署名と公証は保留する。 |

現在の自動検査と配布を維持した上での提案。フォルダーの移動は計算経路が固まった単位で分ける。P0とP1では[時間を区切った試験](optimization-benchmarks.md#時間を区切って試す)を行う。最適化は検証時に1試行300秒で停止し、直前の採択処方、最良値、評価履歴、停止理由を残す。打ち切りから完了時間の倍率を計算しない。

## 設計図と実装の差

「部分実装」は使える経路に限りがあるもの、「未実装」は提案された経路がないもの、「未検証」は動作や同等性の証拠が不足するものを示す。

| 担当 | 現在使える範囲 | 差と次に確認する点 |
| --- | --- | --- |
| 02　共通計算API | [保存設計API](../../src/analysis/operation-schema.mjs) は設計確認、波面RMS、MTF、計算器、自由曲面の5操作。計算器は19種類。[自由曲面 v1](../../src/analysis/surface-contract.mjs) は17操作。 | **部分実装**。通常の解析・最適化には画面側で設定を解決する処理が残る。自由曲面 v1 専用の入力ではFFT、非逐次追跡、ZMX・STL・FCStdを扱わない。通常の解析画面の対応範囲とは分けて判断する。 |
| 02・03　最適化 | [探索と採否](../../optimization/optimizer-mvp.ts) の進行をTypeScriptで管理する。共通Rustで86項目の残差と制約、スポット、微分、[球面系の制約の一括計算](../../rust-wasm/src/requirements/projection.rs)、[KKT-SQPの制約補正](../../rust-wasm/src/requirements/restoration.rs)とALの更新、[脱出と多点探索](optimization-benchmarks.md)を処理する。[自動開口](../../raytracing/core/auto-aperture.ts) と [コバ厚の補正](../../optimization/auto-edge-limits.ts) は採否に接続済み。 | **部分実装**。KKT-SQPで対応するスポットは自動微分、横収差や歪曲には差分も使う。すべての評価項目の自動微分や再追跡を含む共通Rustへの集約は未完了。Aは円形絞り1面の逐次系が対象。 |
| 03・06　CPU・Desktop | [Tauri](../../src-tauri/Cargo.toml) は光学カーネルをネイティブにリンクする。[実行先の選択](../../src/desktop/ipc/kernel-runtime.ts) と [Rayonの計測](../../rust-wasm/src/parallel.rs) がある。 | **部分実装**。共通コードは `rust-shared`、`rust-wasm/src`、`src-tauri` にある。`crates/co-opt-core` への集約は未実施。フォルダー名からWASMの実行有無を判断しない。全処理の並列化や任意の処方での高速化は未検証。 |
| 04　GPU | Windows x64配布ビルドで [CubeCL/CUDA と cuFFT](../../crates/co-opt-gpu/src/lib.rs) を選べる。[ホスト側の対象](../../rust-wasm/src/accelerator.rs) は一辺64〜4096の2のべき乗の正方複素FFT、倍精度。開発版では[照準と光線の分担](../../rust-shared/surface_v1/requirement/device.rs)に加え、[同軸球面の像面追跡と16変数までの微分](../../crates/co-opt-gpu/src/spot.rs)をCubeCLで実行できる。照準・追跡・微分の各本数を表示し、失敗時はCPUで解く。 | **未実装**。任意面の追跡や求解全体のGPU化、Metal・WebGPUによる同等の計算、処方ごとの速度に基づく実行先選択。[WebGPUの検出](../../evaluation/psf/fft-backend.ts) や3D描画だけでは光学計算の証拠にならない。 |
| 05　Web | [カタログ](../../src/commands/catalog.mjs) にテキストコマンド82件とJSON操作26件。[解析メニュー](../../src/app/analysis-menu.ts) に24解析。Rust-WASMとJavaScript、Web Workersなどを処理ごとに使う。 | **部分実装**。JSONの操作名26件は連続操作と一致。全引数、既定値、エラー、単位、出力の同等性は未検証。全結果を同じ定義でCSVにする仕組みは未実装。 |
| 07　CLI・MCP | [同じ登録表](../../tools/local/operations.mjs) の9操作を [CLI](../../tools/cli/main.mjs) と [MCP](../../tools/mcp/server.mjs) で利用できる。保存設計の5操作に一覧、解析、最適化、連続操作を追加。CLIはAI契約不要。 | **部分実装**。通常の24解析、6方式の最適化、連続操作には [PC内のブラウザー](../../tools/local/workspace.mjs) を使う。画面を表示しない場合もブラウザーが必要。接続中のアプリや最速のNative計算に自動で転送する仕組みはない。 |
| 08　数値検証 | [評価・制約](requirement-validation.md) は86項目。うち61項目をOptilandの固定参照値でも確認し、残る25項目は専用ケースで検算する。[4処方の照合](../../diagnostics/cross-tool/README.md) は別試験。 | **部分実装**。保存処方の一部を4入口で手元照合。全入口で同じ候補の採択・棄却後の状態と評価値合計を自動照合する試験は未整備。全86項目を3製品で同じ定義で評価した実績はない。 |
| 08　変更の反映 | [開発用検査](../../tools/development/check.mjs) でLikeC4、ワークフロー、入出力、操作一覧を検査。[Rust型からの生成](../../tools/development/contracts/src/main.rs) は波面RMSの要求と応答から開始。 | **部分実装**。全操作での型・単位・既定値・公開先の自動照合は未完成。[現行の対応確認](../../tools/development/contracts.mjs) は主に項目名。`Nx affected` による対象の絞り込みは案の段階。 |
| 09　配布 | [GitHub Actions](../../.github/workflows/ci.yml) で検証し、条件に合うmainの成果物をPagesへ渡す。[DesktopとCLI・MCP](../../.github/workflows/desktop.yml) はWindows x64とMac arm64。配布には別の公開条件がある。 | **保留**。有料のWindows署名とApple Developer ID署名・公証。MacはApple Siliconのみ対象。今回の調査では公開・配布を実行していない。 |

## 実行先の判断

- **設計中** はWebまたはDesktopで [計算経路](execution-ui.md) を見る。Native RustとRayonは別々に判定する。実際に観測された処理、スレッド数、GPU利用を比べる。
- **繰り返し計算** は [CLI](../local-analysis.md) から保存したJSONを指定する。Codexからは同じ操作をMCP経由で呼ぶ。MCPは自動化の入口。DesktopはTauriから直接Rustを呼び、Desktop → MCPの中継は増やさない。
- [ローカル実行の分岐](../../tools/local/model.mjs) で、一覧と保存設計の5操作はNode.js側で処理する。`analyze` のスポット・OPDと `optimize` のKKT-SQPも、専用の `surfaceV1` を明示した場合は直接処理できる。通常の最適化や連続操作とは利用条件が異なる。
- MCPで使える操作が少ないときは、起動したサーバーの版、登録したパス、クライアントから取得した `tools/list` を突き合わせる。リポジトリの登録件数と各クライアントで利用できる件数は別々に記録する。

## 最初に固定する試験

1. 中心厚に同じ高さでの後面と前面のサグ差を加える。各レンズの値と最小値を独立に照合する。コバ厚の下限は中心厚や隣のレンズとの空気間隔を保証しない。必要に応じてCTCTとGAPを別に与える。
2. [自動開口の単体試験](../../tests/automatic-aperture.test.mjs)、[補正の単体試験](../../tests/auto-edge-limits.test.mjs)、[ブラウザーでの内訳と採択の検査](../../tests/edge-details.spec.ts) は今回の範囲。同じ固定候補を各入口に渡す照合と、各入口の最終処方を再評価する照合を分けて自動化する。浮動小数点差で探索順が分かれるため、採択順の完全一致だけを合否に使わない。
3. 光線の通過集合、丸め前後の開口半径、残差の単位、微分の許容差を試験前に決める。同じ計算の回帰試験と解析式・外部データによる独立検算を区別する。

## 自動開口での判定

- [Webの保存試験](../../tests/edge-details.spec.ts)では、F2.8のテスト用ダブルガウスでS3–S4を薄くし、S1とS3の中心厚を変数にしたケースと、S3だけを狭い範囲で動かせるケースを比べる。前者は再追跡後の6枚と最小値が一致すること、後者は全棄却なら元の寸法を残し、未達の条件名を返すことを確かめる。両方とも保存・再読込後の値まで照合する。
- 歪曲率（DIST）は最大視野の主光線で判定する。欠測を0%に置き換えない。自動開口を伴う全レンズのコバ厚の補正では、各視野を再試行しても主光線が不足する場合、その補正を打ち切る。通常の解析と最終確認では従来の再計算も使う。
- 計算時間は最初の採択までと、全反復が終わるまでを分ける。反復時の光線格子と保存した輪帯サンプリング数が違うと、同じ処方でもスポット径や評価値合計が変わる。採択時は同じ格子、保存時は同じ保存条件で比較する。

## v0.1.3　硝材選択と自動開口

[4光学系の実測と照合条件](glass-vector-study.md#v013-の実測結果) と [LikeC4](co-opt.c4) の `glassVectorExperiment` を参照。学習上位5件は実行オプションで指定する。開口更新後の次点再検査は常時有効。72回のKKT-SQPで必須条件に適合し、同一経路で比較した全36組で両方式の採択と結果が一致した。上位5件の方が速かった条件は12件中10件。接合ダブレットのWebとCUDA併用では0.1秒未満の増加だった。ダブルガウスは両方式ともF1.7に到達し、RMS半径の目標100 µmは未達。最終設計は同じ開始処方から全候補でも比較する。

## 12月19日　開発版の最適化

[Windowsの最適化とGPU照準](native-validation.md#windowsの最適化とgpu照準)で初回と再実行を分けた。50 mm F1.665の輪帯1,024本で10反復したとき、同じNative版で1スレッド11.698秒、16スレッド2.823秒、Webの6 Workerは6.089秒。各4回の中央値。GPUの初期化を含む初回と再実行で差がある。公開F2は1,024本と4,096本を比較し、各経路の最終処方でOptilandと照合した。開口が可変の系や別の最適化方法には固有の費用がかかる。

## 自動開口とコバ厚の変更時に確認した範囲

- 自動開口10面のダブルガウスで、Web・Windowsがそれぞれ採択した最終処方を相互に再評価。6枚のコバ厚の差は10⁻¹⁰ mm未満、評価10行の適否が一致し、各値は許容差 `10⁻⁸ + 10⁻⁸ × |参照値|` 以内だった。各入口で最初から最適化すると採択の履歴と最終処方は異なった。WindowsはRayonを使ってもWebより遅かった。微分と評価の時間から、次は横収差・歪曲の差分、再追跡、IPCの内訳を計測する。
- Webで保存した処方をCLIとMCPで開き、コバ厚6値とその最小・最大、中心厚6値、最小空気間隔、焦点距離、Fナンバー、歪曲率の18項目を照合した。両者の出力値が一致し、10面の開口半径もWebと一致。保存処方の再評価までを確認した。個人の処方は配布用のテストデータに含めない。
- Windows x64の[Desktop検査](../../diagnostics/ci/desktop.mjs)で、メニューの24解析にNative Rustの実行記録があり、光学WASMの使用は0件。PSF、多視野PSF、視野別MTF、色収差マップ、結像シミュレーションの5件でRayonを観測した。処理量や設定で変わる。クックトリプレットのKKT-SQPは8×8・2反復で2採択、スポット24バッチにRayonを使用し最大8スレッド。処理の制御にはTypeScriptも含む。
- [IPCの定義](../../src/desktop/ipc/kernel-signatures.ts) 181件の名前を [Rust側](../../rust-wasm/src/desktop.rs) と照合。名前の欠落は0件。引数の完全な互換性と各処理の速度は別途試験する。
- 保存モデルのMTF 96値で最大絶対差は5.56×10⁻¹¹未満、許容差は10⁻⁹。Webを参照したPSF 6枚の最大強度差は6.00×10⁻¹⁵未満。波面RMS 4条件と像側アフォーカルの基準平面・角度単位も検査した。
- ローカルのCLI・MCP試験3件とオフライン実行・アフォーカル試験7件が合格。Optiland 0.6.3の保存値を用いた評価・制約の80比較が合格。別の公開4処方で566判定、失敗0、表示精度の注意4。この時点の検査にはOptilandとOpTaliXの再計算、Mac実機、GPU実機、公開先の確認を含めていない。
- GPUの判断材料には[過去のWindows測定](native-validation.md)がある。512²複素FFTの反復時間はRayon 7.29 ms、cuFFT 6.96 ms、CubeCL/CUDA 38.45 ms。最適化全体の速度とは分けて扱う。

### 再確認するコマンド

リポジトリ直下で、[検証環境の準備](../../diagnostics/ci/README.md) を済ませてから実行する。Web画面の試験には検証対象の `dist`、Desktop試験には対象OSのビルド環境が必要。

```powershell
npm run co-opt -- catalog
npm run verify:surface
npm run verify:browser -- edge-details
npm run build:desktop-ui
npm run verify:local-api
npm run verify:workspace-api
npm run verify:desktop
npm run verify:cross-tool
npm --prefix tools/development run check
npm run verify:diagrams
```

構成図、登録表、参照値の件数が変わったら、[実装図](co-opt.c4)、[制約の検証範囲](requirement-validation.md)、本表を同じ変更で見直す。
