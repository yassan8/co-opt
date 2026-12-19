# Desktop の計算と精度試験

2026年12月14〜16日のローカル測定。Windows x64、論理CPU 16、GeForce RTX 5060 Laptop GPU 8 GB。Apple Siliconにはこの所要時間を適用しない。

## 経路を確認する

- Web、CLIとMCPのオフライン解析はブラウザーのRust-WASMを使う。Desktopは同じ光学計算のソースをホスト用にビルドし、画面から直接呼ぶ。DesktopからMCPを経由する開発は行わない。MCPは外部クライアントの自動操作を担当する。
- TypeScriptはモデルの準備、画面、結果の合成、探索の制御などを担う。Rustで計算した範囲は画面の「計算経路」で確認する。WASM資材を同梱するオフライン画面もあるため、ファイルの有無だけでは判断できない。
- 長時間の波長・視野計算はTauriコマンドを使う。同期演算は[型を限定した入力](../../src/desktop/ipc/kernel-signatures.ts)から[ホストの関数](../../rust-wasm/src/desktop.rs)へ渡す。外部にポートは開かない。Windowsの小さな反復計算にはWebView2共有バッファ、非対応時はアプリ内スキームを使う。
- 相対照度、ゴースト、平面波信号は画面からホストに非同期で計算を依頼する。色収差マップは像面と焦点の断面を指定して複素瞳MTFと同じTauriコマンドを使う。ブラウザーのWorker環境を前提にしない。
- CPUが標準。Rayonの数字は一つのバッチに参加したワーカー数の最大値。描画やライブラリの読み込みをGPU計算に数えない。FFTがGPUで完了したときだけ、方式をPSFの結果や演算記録に載せる。照準ではCPUの照合を通ったGPUの予測だけを数える。CUDAだけが使用ならcuFFT、両方が使用ならCubeCLのCUDAバックエンドを確認する。

## クックトリプレットの最適化

12月16日に球面の [Cooke Triplet Start.json](../../Examples/Cooke%20Triplet%20Start.json) で KKT-SQP を実行した。設定は自動微分あり、格子32×32、上限10反復。輪帯スポットは像高0～21.633 mmの8視野、486.1327・587.5618・656.2725 nmの3波長で各1,024本。各条件で主光線からのRMS半径を求め、24個の二乗平均平方根を比較した。焦点距離49.95～50.05 mm、像側F4.6の制約を適用した。

| 集計した量 | Web | Windows x64 |
|---|---:|---:|
| 最終RMS半径（µm） | 29.708352830 | 29.708352835 |
| 採択数 | 8 | 8 |
| 自動微分したスポット行数 | 216 | 216 |
| 差分に切り替えたスポット行数 | 0 | 0 |

最終RMS半径の差は 4.61×10⁻⁹ µm 未満で、許容差 10⁻⁶ µm 以内。Web 側は画面表示を丸める前の値を保存したモデルから再計算した。Windows 側は最適化の完了応答を使った。9回のヤコビ行列の組み立てで毎回24行を確認した。Windowsではスポット追跡と微分に最大8スレッドが参加し、Native RustとRayonで318回の一括処理を完了した。WASM と Web Worker の実行記録は0件。

[実行試験](../../diagnostics/ci/desktop.mjs)の通常設定は8×8・2反復で、修正前の直列と修正後の並列は同じ評価値38.96098388110314だった。環境変数 `COOPT_DESKTOP_OPT_FULL=1` で上表の10反復と多視野PSFを検査できる。スレッド参加数や一括処理の回数は測定値で、他の機種の合格条件に固定しない。

## 同じ光学条件で照合する

`npm run build:desktop-ui` の後に `npm run verify:desktop` を実行する。ChromiumでWeb計算を別に行い、非公開の検証用ビルドだけがその参照値を読む。WebViewでは24解析とKKT-SQPのNative Rust実行を確認し、WASMの実行記録や光学WASMの読み込みがあれば失敗させる。試験データとモデルは[検証コード](../../diagnostics/ci/desktop.mjs)からたどれる。

| 比較 | 条件と判定 | Windows測定結果 |
|---|---|---|
| PSF | Cooke Triplet Startと開口直径2 mmの単レンズ、瞳32、各3波長。正規化強度2×10⁻⁶、半値幅とOPD RMS各10⁻⁵ µm以内、透過数一致 | CPU、CubeCL、cuFFTの各6枚、各835,584画素。Webに対する最大差4.56×10⁻¹⁵未満。半値幅とOPD RMSの差は0 µm。GPUを使用したのは各GPU版とも回折FFT方式の3枚 |
| 複素瞳MTF | 96点の絶対差10⁻⁹以内 | 最大5.56×10⁻¹¹未満 |
| 移植時の23解析 | 結果と図表から抽出した1,591値で、各値の差が10⁻⁸＋10⁻⁹×基準の絶対値以内 | Windowsの標準転送と共通転送で全抽出値が合格。描画時間や日時は除外 |

`COOPT_DESKTOP_OPT_FULL=1` は5×5視野・3波長を加える。光学条件や参照球半径はそのまま使う。性能の比較には同じモデル、視野、波長、瞳、透過光線数、出力配列を用い、初回と反復を分ける。

## 多視野PSFの座標と転送

「表示」を押した時点のモデル、視野の単位、X・Yの範囲を組み合わせて計算する。ウインドウを開いた直後でも、モデルの像高を角度の初期値として計算しない。Cooke Triplet Startの矩形格子ではXとYをそれぞれ −21.633、−10.8165、0、10.8165、21.633 mmに固定し、両環境の全座標と順序を照合する。円形像面の外にある診断点も含む。波長は各視野で587.5618、486.1327、656.2725 nm、瞳は32×32。

[Windowsの転送](../../src-tauri/src/optical_buffer.rs)では、256 KiB以上のPSFを信頼済みの画面に限って[読み取り専用の共有バッファ](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2_17#postsharedbuffertoscript)で返す。[受信側](../../src/desktop/ipc/psf-packet.ts)は要求ごとに識別子を照合し、配列を一度コピーして解放する。WebView2で共有できなければ同じバイト列を通常のTauri応答で返す。Macも通常の応答を使う。どちらもFP64を保持し、計算をやり直さない。

### 転送を含む計算時間

Windowsの同一PCで計測。単位はms。WebはEdge、DesktopはWebView2。標準CPU版は各視野でRayonの3ワーカーを観測した。1視野は9回、25視野は各視野を同じ順に呼んで3周した中央値。初回の要求を保存して同じ入力を再利用し、入力準備・計算・結果の受け取りを含めた。表示やファイル読み込みは含めない。標準転送は共有対応前の測定。環境負荷で変動するため、時点が異なる列の小さな差には意味を持たせない。

| 条件 | Web直列 | Web 3ワーカー | Desktop標準転送 | Desktop共有転送 |
|---|---:|---:|---:|---:|
| 単レンズ、回折FFT 128²、1視野 | 18.04 | 12.15 | 16.1 | 8.6 |
| Cooke、幾何・回折併用 512²、1視野 | 117.79 | 69.71 | 153.2 | 38.1 |
| Cooke、同条件で25視野 | 未測定 | 1,678.63 | 3,405.8 | 1,678.4 |

25視野の初回の計算時間はWeb 3ワーカーで2,589 ms、Desktop共有転送で2,267 ms。画面を開くところから結果取得までを含めると各4,719 ms、3,776 ms。反復では両者がほぼ同速だった。小さい回折FFTを使う単レンズではCubeCL版の中央値は160.8 ms、cuFFT版は13.6 msで、CPU版の8.6 msが最短だった。Cookeの幾何・回折併用では両GPU版もCPUを使う。

### 全画素での判定

Windowsで `COOPT_DESKTOP_OPT_FULL=1` と `COOPT_VERIFY_SHARED_PSF=1` を併用すると、81枚すべての共有転送も検査する。CPU・CubeCL・cuFFTの各版で20,496,384画素を照合し、最大差は強度6.13×10⁻¹⁰未満、半値幅1.20×10⁻¹⁰ µm未満、OPD RMS 0 µm。各GPU版の81枚のうちGPUでFFTを実行したのは単レンズの3枚。残り78枚はCPUで計算した。

当時のApple Siliconの検証ではCIの標準6枚を比較し、強度の最大差は4.56×10⁻¹⁵未満、半値幅とOPD RMSの差は0 µm。複素瞳MTF 96点は最大差5.56×10⁻¹¹未満。23解析、評価・制約75項目、Optiland参照80比較とKKT-SQPの実行も確認した。

## 画面を通した測定

移植時点（射出瞳や照準の修正前）に同じ検証画面で移植前と移植後を各1回比較した。PSFは693→429 ms、多視野PSFは5,905→4,311 ms、結像シミュレーションは19,388→14,903 ms。非点収差は2,035→2,480 ms、総合収差は2,246→2,894 msで増えた。画面の描画やバックグラウンド動作の影響を含むため、速度の保証には使わない。

Cooke Triplet Start、KKT-SQP、8×8、2反復の評価値は移植前80.4525484077、移植後80.4525572125、採択は各2回。照準の微小差が残る。Windowsで共有バッファを使わない試験でも評価値は移植後と同じ。共通転送だけでは球面収差と総合収差の通信に時間を要する。

## 評価・制約の転送時間を含む測定

[75項目の検査](requirement-validation.md)で、光線列の一括処理と瞳の通過限界の一括探索を順に追加した。Windowsのホスト呼び出しは1回の検査あたり23,030→11,409→605回。中間版を含む単独反復の中央値はNativeが396.1→189.1→118.7 ms、Webが144.4→119.5→84.9 ms。最後の比較は各13回。これは転送回数を減らした段階での測定値。小さな計算を連続して呼ぶ場合はホストとの往復時間が残る。GPU試験と区別する。

## CPU演算の比較

[試験](../../rust-wasm/src/parallel.rs)のリリースビルドで準備後に計算順序を交替し、各9回の中央値を計測。時間単位はミリ秒。入出力や画面描画の時間は含まない。全出力が直列と一致することを確認した。

| 演算 | 直列 | Rayon | 速度比 | 参加数 |
|---|---:|---:|---:|---:|
| 光線65,536本 | 27.7036 | 5.8084 | 4.77 | 15 |
| 複素FFT 512² | 7.5170 | 5.7577 | 1.31 | 15 |
| 歪曲補正 512² | 36.7435 | 4.8885 | 7.52 | 16 |
| 畳み込み 512²・121点 | 38.8431 | 6.1702 | 6.30 | 16 |

```sh
cargo test --locked --release --manifest-path rust-wasm/Cargo.toml --features native-rayon --lib benchmark_native_physics -- --ignored --nocapture --test-threads=1
```

## Windowsの最適化とGPU照準

Windows x64では最適化の［実行オプション］で［瞳の照準にCUDAを使用］を選択できる。選択はウィンドウ内で有効。CPUが標準で、起動時に `COOPT_GPU=cubecl` を指定した場合は選択済み。設定の変更はほかの解析や保存処方に影響しない。［実行の詳細］で採用した照準予測の延べ光線数を確認する。

- [同軸の前群](../../rust-shared/surface_v1/aim/prefix.rs)は、絞りまでの交点の枝と範囲を確認して球面・円錐面の2座標を計算する。偏心、反射、特殊面、範囲外などは汎用処理へ戻す。視野や波長をまたいだ推定値の再利用はしない。
- [視野と波長のまとめ方](../../src/desktop/ipc/surface-spots.ts)は1要求4,096光線以下なら最大24件、超える場合は最大8件。CPUはRayonで束ごとに処理し、結果は入力順に返す。[Windowsの共有バッファ](../../src-tauri/src/optical_buffer.rs)で再試行できるのは、セッションを進めない演算に制限している。
- [実面の評価](../../rust-shared/surface_v1/requirement/device.rs)でGPU予測の対象になるのは計4,096〜524,288本、1群4,096本以上の光線。絞りまでの同じ球面・平面列をまとめる。有限物体、非球面の前群など対象外の照準はCPUで実行する。CPUは[元の絞り方程式](../../rust-shared/surface_v1/aim.rs)で残差を照合し、2×10⁻⁷ mm以下の予測だけを初期値に使う。収束は通常計算と同じ基準。透過判定、微分、制約評価と求解はCPU。GPUが利用できない場合はCPUで再計算し、採用数は0本と表示する。
- [NVIDIAの浮動小数点演算仕様](https://docs.nvidia.com/cuda/cuda-programming-guide/05-appendices/mathematical-functions.html)、[CubeCL](https://tracel.ai/cubecl/)、[Rayonのスレッド設定](https://docs.rs/rayon/latest/rayon/struct.ThreadPoolBuilder.html)を参照。光線の通過集合、微分、採択後の評価値も個別に照合する。

### 速度と精度の測定

2026年12月19日、Windows x64、Core Ultra 9 386H、GeForce RTX 5060 Laptop。50 mm、F1.665の4群6枚、8視野×3波長、各1,024光線、KKT-SQP 10反復。レンズの開口は固定し、球面10面の曲率半径と絞り半径を可変にした。各方式4回、実行順を巡回し、表示・転送込みで比較した。Webは開発サーバーをEdgeのヘッドレスモードで、WindowsはTauriの検証用実行形式を使用。Rustは検証用のrelease設定でLTO無効、codegen-units=8。インストーラーの速度を保証する試験ではない。

| 方式 | 中央値（秒） | 終了時RMS（µm） | GPU予測を採用した光線数 |
|---|---:|---:|---:|
| Windows・Rayon 1スレッド | 20.9400 | 38.522596354 | 0 |
| Windows・Rayon 16スレッド | 6.2370 | 38.522596354 | 0 |
| Windows・Rayon 16＋CubeCL | 7.4505 | 38.522596327 | 887,283 |
| Web・Rust-WASM | 6.6955 | 38.522596343 | 0 |

WindowsのCPU並列は1スレッドに対して3.36倍。GPUの初期化、予測の転送・検証を含めるとこの処方ではCPU並列の方が速い。16回の実行すべてで10回採択、各方式内の終了処方は同一。4処方をOptiland 0.6.3で再追跡し、24条件ずつで通過本数の差は0、RMS半径差は最大1.21×10⁻¹¹ µm未満。探索が長くなると丸めによる制約の判定や探索方向の違いが累積しうる。異なる環境で比較するときは同じ処方を両方で評価する。

[公開F2処方](optimization-benchmarks.md)とCooke Tripletを使った追試は以下の手順。入力ファイルには評価対象の処方が入るため、非公開の設計を指定した場合は共有しない。照準位置、RMS、最大径、勾配、正規行列と通過集合を既存WASMの計算と照合する。

```powershell
$batch = Join-Path $env:TEMP ('coopt-spots-' + [Guid]::NewGuid() + '.json')
node --import tsx diagnostics/optimizer/surface-batches.mjs $batch
cargo run --release --locked --manifest-path crates/co-opt-gpu/Cargo.toml --features cuda,cubecl-cuda --example compare_surface -- $batch 1
```

## GPUへの往復を含む比較

[共通の複素瞳](../../crates/co-opt-gpu/examples/compare.rs)を各方式に入力。半径0.8の円形マスク内で球面収差、コマと傾きを含む位相を与える。1回目を分けた後、4方式の実行順を変えて各9回の中央値を求めた。時間単位はミリ秒。CPUの前表とは入力、メモリー配置、測定時点が異なる。

| 幅 | 直列 | Rayon | CubeCL / CUDA | cuFFT |
|---:|---:|---:|---:|---:|
| 128 | 0.1573 | 0.1425 | 29.1090 | 0.8009 |
| 256 | 1.5743 | 1.7771 | 28.7917 | 2.2118 |
| 512 | 8.5642 | 7.2917 | 38.4471 | 6.9627 |
| 1024 | 42.0704 | 30.1927 | 68.3684 | 26.1449 |
| 2048 | 198.6217 | 117.8816 | 191.8591 | 99.8835 |

各方式・各寸法の全10回について複素振幅の差を基準ピーク振幅で、強度の差を基準ピーク強度で割り、最大値がそれぞれ10⁻¹⁰未満であることを検査する。FFT単体の速度比はPSF全体の速度比とは異なる。128²の初回はCubeCL 228.27 ms、cuFFT 56.10 ms。同一プロセスでの先行GPU初期化の影響がある。小さい格子や単発の処理はCPUを基本とする。

Windowsで対応するNVIDIAドライバーとライブラリが利用できるときだけ次を試す。検証ではCUDA 13系のcuFFTとnvJitLinkをプロセス専用のPATHに用意した。ドライバーとNVIDIA配布バイナリはリポジトリに含めない。

```powershell
cargo run --locked --release --manifest-path crates/co-opt-gpu/Cargo.toml --features cuda,cubecl-cuda --example compare
$env:COOPT_GPU = 'cufft'
npm.cmd run verify:desktop
$env:COOPT_GPU = 'cubecl'
npm.cmd run verify:desktop
Remove-Item Env:COOPT_GPU
```

Windows x64配布ビルドはGPU機能を含み、初期設定はCPU。macOS arm64はCPU。Windowsで同じGPU機能をビルドするときは `cargo build --release --locked --manifest-path src-tauri/Cargo.toml --features tauri/custom-protocol,cuda,cubecl-cuda` を使う。FFTでGPUを使うには起動前の `COOPT_GPU` に `cufft` または `cubecl` を指定する。対象は一辺64〜4096の2のべき乗の正方複素FFT。非対応の形状、GPUがない場合、変換の失敗時は元の入力からRustFFTで計算する。検証モードでは要求したGPUの記録が欠ければ失敗させる。
