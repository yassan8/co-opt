# 07｜Windows x64とApple SiliconのCLI光学計算

v0.1.12から、MacのCLIにも `runtime/co-opt-engine` と依存物の許諾文を同梱する。両OSで `--engine native` の並列CPU計算と [ブラウザを使わない直接実行](../local-analysis.md) に対応する。直接実行は `optimize --engine native --direct-slsqp` で指定する。対応条件を満たさない入力は終了コード1で失敗する。通常の最適化は従来の経路を維持する。MacのMetalによる数値微分は[直接実行の説明](slsqp.md)を参照。以下のCUDAの例はWindows向け。

## Windowsでの使い方

[配布ページ](https://yassan8.github.io/co-opt/download/?lang=ja)の Windows x64 用「CLI・MCP」を**フォルダーごと展開**する。v0.1.6から、`runtime/co-opt-engine.exe` と `legal/native-rust.txt` が入っている。Node.js、Rustのビルド環境、AI契約は追加不要。最適化にはインストール済みの Edge、Chrome、Playwright Chromium のいずれかをオフラインで使う。波面・スポットのRMSはブラウザー不要。v0.1.9ではCUDA Rust方式を追加した。

## 最初に試す

PowerShellで `co-opt-cli-mcp` を開き、同じモデルと条件を使う。出力先は実行ごとに新しいファイル名にする。

```powershell
$model = 'examples/native-triplet.json'
$waves = 'examples/native-wavefront.json'
$opt = 'examples/native-optimize.json'
.\co-opt.cmd inspect --model $model
.\co-opt.cmd wavefront-rms --model $model --conditions $waves --engine wasm --out wave-wasm.json
.\co-opt.cmd wavefront-rms --model $model --conditions $waves --engine native --threads 8 --out wave-cpu.json
.\co-opt.cmd wavefront-rms --model $model --conditions $waves --engine cuda --threads 8 --out wave-gpu.json
.\co-opt.cmd wavefront-rms --model $model --conditions $waves --engine cuda-oxide --threads 8 --out wave-oxide.json
.\co-opt.cmd spot-rms --model $model --conditions examples/native-spot.json --engine cuda-oxide --threads 8 --out spot.csv
.\co-opt.cmd optimize --model $model --conditions $opt --engine cuda --threads 8 --out opt-gpu.json
$r = Get-Content -LiteralPath opt-gpu.json -Raw -Encoding utf8 | ConvertFrom-Json
$r.execution | ConvertTo-Json -Depth 6
$r.result.responses[0].result | Select-Object method,iterations,score,best,aborted
```

[トリプレット](../../tests/fixtures/native-triplet.json)は無限遠、3波長、0〜12°の25視野。上記の波面比較は587.5618 nm、129×129、実射出瞳、固定像面でピストンとチルトを除去しデフォーカスを保持する。周辺視野の参考値は約1.8395369344 λ。[SLSQPの例](../../tests/fixtures/native-optimize.json)ではS1半径だけを動かす。各 `OPD_RMS_WAVES` 行の `param3` は65で、最適化の一般設定 `grid` と独立している。3反復で評価値は約18.04659541、半径は約22.86001482 mm。反復上限で止める比較試験のため、収束判定は別に確認する。

## 計算方式

| CLIの指定 | 動作 |
| --- | --- |
| 省略 | 従来のWASMと出力形式を維持 |
| `--engine wasm` | 従来経路と比較する。実行記録を追加する |
| `--engine native` | Native RustとRayonを使用。GPUは使用しない |
| `--engine cuda` | 対応する光線をCubeCL／CUDAで処理。処理できない光線や視野はCPUで計算 |
| `--engine cuda-oxide` | 同梱のCUDA Rustカーネルで対応光線を処理する。照合失敗時はCPUに戻す |
| `--engine auto` | 同梱のNative CPUを優先。実行ファイルがなければWASM |
| `--threads 8` | Rayonの上限。1〜64。未指定ならOSが提示する並列度を上限64で使用。これだけを指定するとauto |

対象は `wavefront-rms`、`spot-rms`、`optimize` と `workflow` 内の対象処理。環境変数 `COOPT_CLI_ENGINE` と `COOPT_CLI_THREADS` でも設定できる。同じ項目はコマンドライン指定を優先する。WASMとスレッド数の同時指定はエラー。native、cuda、cuda-oxideの明示時に実行ファイルが欠けていれば展開状態を確認する。Macの配布版とMCPは従来の計算経路を使う。Desktopの起動や通信サーバーは不要。

### 計算の範囲

- `spot-rms` は保存した像面で、物理絞り中心を通る主光線を基準にしたRMS半径（µm）を返す。入力は1〜64件の配列。各行は `configurationId`、1始まりの `field`、`wavelengthNm` を指定する。`pattern` は輪帯 `annular`（既定）または矩形 `grid`。`rayCount` は既定1,024、輪帯のみ `ringCount` を指定できる（既定10）。CSVの `batchAccelerator` はその行を含むバッチで使用した方式。個々の光線の採否はJSONの `batches` に集計する。像側アフォーカル系の角度スポットは対象外。
- `wavefront-rms` と評価行の `OPD_RMS_WAVES`、`OPD_RMS_UM` は主光線・瞳・波面基準を共通化する。近軸射出瞳、実射出瞳、像面基準、明示半径、像側アフォーカルの基準平面を扱う。OpTaliX互換の明示半径には設計の保存値または入力の正の半径を使い、ピストンだけを除去する。保存のない半径は推定しない。像面再合焦は行わない。
- 独立した視野と瞳格子の行をRayonで処理し、近似係数とRMSは格子順で集計する。複数の条件を1つのJSON配列で指定すると同一プロセスで実行できる。1送信は最大64条件、格子面積の合計8,500,000点。1条件の格子辺は17〜2049。複数の応答が混ざらないように入力順で返す。
- SLSQPは同梱プロセスで状態を維持する。KKT-SQPやAL＋Gauss–Newtonでも、対象の波面やスポット計算には同じプロセスを使う。スポットはDesktopと同じ照準・追跡・微分の適用条件に従う。物理絞りへの照準が指定されていない角度視野など、一部の評価はブラウザー側に残る。
- 設計の読み込み、像高からの方向決定、主光線の準備、評価表の制御、他のソルバーや非対応オペランドにはTypeScript・WASM・Web Workerも使う。単独の `analyze`、PSF・MTFのFFT、`surfaceV1` 専用要求は今回のCLI切り替えの対象外。理想薄レンズのみの系や専用の表示補正は従来の波面計算を維持する。
- 波面用GPUカーネルは同軸、円形開口、球面・平面の前進屈折系を対象にする。非球面・偏心・反射など条件外の処方はNative CPUへ戻す。開口ぎりぎり、交点や屈折の判定が不安定な光線もCPUで再追跡する。GPUの各分割結果をCPUと抜き取り照合し、差や出力長の異常があれば視野全体をCPUでやり直す。波面の基準球補正・基準平面への投影と集計はCPUで行う。

### 実行記録の読み方

| JSONの `execution` 内 | 意味 |
| --- | --- |
| `requested`、`engine` | 指定と、対象カーネルで採用された方式。最適化全体の段階別記録は `result.computeLabel` や `result.responses[0].result.compute` も参照 |
| `threads`、`rayonWorkersObserved` | プール設定数と、1回のバッチで実際に仕事を受け持った異なるRayonワーカーの最大数 |
| `rayonPeakActive` | 波面の行を同時に処理中だったワーカーの最大数。OSの物理コア使用率やスポット単独の同時数は表さない |
| `gpuCompiled`、`cuda`、`cubecl`、`cudaOxide` | 選択方式の組み込み有無と実行結果。`cuda` はCUDAを利用した場合、`cubecl` または `cudaOxide` は各方式で光線を実際に採用した場合だけ真 |
| `wavefront.nativeFields`、`wasmFields`、`batches`、`maxBatch` | 視野の延べ計算数、送信回数、最大同時送信視野数。WASM単独の最適化で集計していない項目はnull |
| `wavefront.cudaFields`、`cudaRays`、`cpuRetriedRays` | GPUを使った視野数、採用したGPU光線数、併用時に個別にCPUで再追跡した本数。遮光判定も含む |
| `spots.cpuReferenceFields` | cuda-oxideで軸上微分の丸め誤差を抑えるためCPUへ割り当てた視野・波長の延べ件数 |
| `spots`、`slsqpSteps` | スポットの実行回数・GPUの照準／追跡／微分光線数と、Native SLSQPへの応答回数。反復回数は別に出力 |
| `fallbacks` | `unsupported-prescription`、`cuda-unavailable-or-failed`、`cuda-cpu-check-failed`、`spot-cpu`、`wasm-opd-unsupported` などの件数 |

波面の各条件には `results[i].conditions.backend` と `results[i].diagnostics` がある。CSVでも計算方式を指定した場合は視野別の実績を付ける。GPU指定だけで高速化は保証できない。小さい瞳格子では初期化と転送の影響が大きい。1、4、8、16スレッドを同じ条件で比較し、初回と再実行を別に記録する。速度と併せて有効点数、RMS、評価値、最終処方を照合する。

## Windows Desktop

［設定］または［最適化］の［光線追跡の計算方式］から、Native Rust + Rayon、CubeCL + CUDA、cuda-oxideを選択する。既定はCPU。設定は端末内で共有し、設計JSONには書き込まない。最適化中の選択は開始時に固定する。計算経路の表示で採用した方式とRayonの実参加数、最適化の詳細で照準・追跡・微分の本数を確認する。

波面マップ・波面RMS・スポット図と、対応する評価行の最適化で使用する。絞り基準の波面マップには最大1,025角まで対応し、CPUでは領域を分けてRayonで処理する。無限遠の同軸球面・平面系の像面スポット図では、輪帯または格子で1系列256本以上、最大24系列、合計4,096〜131,072本のとき、Rustで光線を準備し、通過した像面座標を画面へまとめて返す。個別の光線を渡す従来の経路は1系列256〜262,144本でGPUを試す。特殊面・特殊な補正や強制された別経路ではCPUを使用する。FFTの方式はこの指定の対象外。WebとMacにはこの選択欄を表示しない。[実機検証の条件と結果](native-validation.md#cuda-oxide-release)を参照。

## 大半径の球面を含む系

v0.1.6では、曲率半径が大きい球面で `cuda-cpu-check-failed` が続き、CUDAを指定しても全視野でCPUの結果を返すことがあった。球面交点の計算では半径の二乗に近い項を引き算する。前の面での方向のわずかな違いや、乗算と加減算をまとめる際の[丸め順の違い](https://docs.nvidia.com/cuda/floating-point/index.html#the-fused-multiply-add-fma)が、追跡後の光路長差として現れる。面数だけでは発生を予測できない。

v0.1.7では波面用カーネルの交点、法線、屈折、方向の正規化、光路長の積算で、FP64の積をCPUと同じ位置で丸める。CPU照合の判定は維持した。サンプル光線の通過・遮光を照合し、通過光線では光路長の絶対差2×10⁻⁹ µm、位置の各成分10⁻¹⁰ mm、方向余弦の各成分10⁻¹²を上限とする。範囲を超える場合はその視野をCPUで計算し直す。

[配布試験](../../scripts/release/check-native-cli.mjs)では、弱い曲面を持つ32枚の板と単レンズからなる69面の合成系を生成する。0〜6°の5視野、587.5618 nm、65×65、実射出瞳基準でピストンとチルトを除去する。各視野でWASMの有効点数・補正点数との一致、RMS差10⁻⁸ λ以内、基準球半径差10⁻⁸ mm以内を確認する。視野6°の参考値は1.5238429333 λ。

WindowsのCUDA対応実機で配布前に検査する場合は、`npm run package:tools` の後に以下を実行する。この設定は配布試験だけに適用し、69面系の全視野でGPUの採用を必須とする。通常利用時のCPUへの切り替えは変更しない。

```powershell
$env:COOPT_TEST_REQUIRE_CUDA = '1'
try { npm run verify:package } finally { Remove-Item Env:COOPT_TEST_REQUIRE_CUDA }
```

## 保守と検証

[CLIの呼び出し](../../tools/local/native-engine.mjs)は、数値要求のみを標準入出力で[同梱プロセス](../../src-tauri/cli-engine/src/main.rs)に渡す。エンジンの実行ファイル、ライブラリ、外部コマンドを設計側から指定する機能はない。[共通の波面集計](../../rust-wasm/src/opd_scalar.rs)、[GPU選択と照合](../../rust-wasm/src/opd_device.rs)、[球面追跡](../../crates/co-opt-gpu/src/wavefront.rs)、[スポットの共有処理](../../rust-shared/spot_host.rs)を参照。

ソースからは `cargo build --release --locked --manifest-path src-tauri/cli-engine/Cargo.toml --features cuda,cubecl-cuda,cuda-oxide` を使う。CLIは `CARGO_TARGET_DIR` または `src-tauri/target` の `release` を探す。最適化には `npm run build:desktop-ui` も必要。

[配布試験](../../scripts/release/check-native-cli.mjs)は展開した実行ファイルから25視野を検査する。各視野の有効点数は完全一致、WASMとの差はRMS 10⁻⁸ λ以内、参照球半径10⁻⁸ mm以内、SLSQPの評価値とS1半径の参考値との差はそれぞれ10⁻⁶以内とする。GPUのないCIではCPUへの切り替えを検査し、CUDAを実際に使用したかは実機で確認する。
