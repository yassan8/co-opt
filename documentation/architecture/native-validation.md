# Desktop の計算と精度試験

2026年12月14〜19日のローカル測定。Windows x64、論理CPU 16、GeForce RTX 5060 Laptop GPU 8 GB。Apple Siliconにはこの所要時間を適用しない。

## 経路を確認する

- Web、CLIとMCPのオフライン解析はブラウザーのRust-WASMを使う。Desktopは同じ光学計算のソースをホスト用にビルドし、画面から直接呼ぶ。DesktopからMCPを経由する開発は行わない。MCPは外部クライアントの自動操作を担当する。
- TypeScriptはモデルの準備、画面、結果の合成、探索の制御などを担う。Rustで計算した範囲は画面の「計算経路」で確認する。WASM資材を同梱するオフライン画面もあるため、ファイルの有無だけでは判断できない。
- 長時間の波長・視野計算はTauriコマンドを使う。同期演算は[型を限定した入力](../../src/desktop/ipc/kernel-signatures.ts)から[ホストの関数](../../rust-wasm/src/desktop.rs)へ渡す。外部にポートは開かない。Windowsの小さな反復計算にはWebView2共有バッファ、非対応時はアプリ内スキームを使う。
- 相対照度、ゴースト、平面波信号は画面からホストに非同期で計算を依頼する。色収差マップは像面と焦点の断面を指定して複素瞳MTFと同じTauriコマンドを使う。ブラウザーのWorker環境を前提にしない。
- CPUが標準。Rayonの数字は一つのバッチに参加したワーカー数の最大値。描画やライブラリの読み込みをGPU計算に数えない。FFTがGPUで完了したときだけ、方式をPSFの結果や演算記録に載せる。最適化では採用した光線だけを照準・像面追跡・微分の段階ごとに数える。CUDAだけが使用ならcuFFT、両方が使用ならCubeCLのCUDAバックエンドを確認する。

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

Windows x64では最適化の［実行オプション］で［スポット計算にCUDAを使用］を選択できる。選択はウィンドウ内で有効。CPUが標準で、起動時に `COOPT_GPU=cubecl` を指定した場合は選択済み。設定の変更はほかの解析や保存処方に影響しない。［実行の詳細］の3つの値は、GPUで照準・追跡・微分した延べ光線数。照準は初期値だけに使った光線も含む。追跡は開口で遮光された光線も含む。微分は通過した光線を1本と数え、列数は掛けない。

- [同軸の前群](../../rust-shared/surface_v1/aim/prefix.rs)は、絞りまでの交点の枝と範囲を確認して球面・円錐面の2座標を計算する。偏心、反射、特殊面、範囲外などは汎用処理へ戻す。視野や波長をまたいだ推定値の再利用はしない。
- [視野と波長のまとめ方](../../src/desktop/ipc/surface-spots.ts)は1要求4,096光線以下なら最大24件、超える場合は最大8件。CPUはRayonで束ごとに処理し、結果は入力順に返す。[Windowsの共有バッファ](../../src-tauri/src/optical_buffer.rs)で再試行できるのは、セッションを進めない演算に制限している。
- [計算の分担](../../rust-shared/surface_v1/requirement/device.rs)の単位は計4,096〜524,288本。8条件以上、8,192本以上、4スレッド以上なら、視野の大きい側から約1/4の条件をRayonで同時に追跡する。単一の条件を抜き出した精度比較と、分担・転送を含む時間比較を分ける。
- [光学系の変換](../../rust-shared/surface_v1/requirement/device/bundle.rs)ではCPUが主光線を解く。像高指定ではその方向の変化も微分する。物体が無限遠、同軸・同心の円形開口、球面または平面、共通の瞳座標、像面が対象の束をまとめる。処方と波長別の屈折率を毎回再取得する。対象外では絞りまでの球面列が同じ4,096本以上の群で照準予測だけを使える場合がある。この場合は[元の方程式](../../rust-shared/surface_v1/aim.rs)の残差が2×10⁻⁷ mm以下の初期値からCPUが解き直す。
- [CubeCLとCUDAの実装](../../crates/co-opt-gpu/src/spot.rs)では、2方向の照準微分を同じ光線で求める。収束時の交点とスネルの法則の微分係数をGPUに保持し、最大32変数の偏微分を光線と変数で並列処理する。絞り上のヒットを S、像面のヒットを P、入射位置を h、目標を T とすると、変数 v に対して dP/dv = Pᵥ + Pₕ(Sₕ)⁻¹(Tᵥ − Sᵥ)。Tᵥ は可変の絞り半径も含む。履歴は1回の要求内で完結し、出力と作業領域の上限は各128 MiB。
- 対応範囲を外れる処方はCPUで処理する。各条件で主光線以外の通過点をCPUと照合し、像面座標差が10⁻¹⁰ mm以上ならその条件にGPU結果を使わない。光線ごとに残差・条件数・収束・微分の有限性を確認する。開口境界、全反射付近、逆方向、縮小ステップが必要な照準もCPUで解く。集計と正規行列はCPUで入力順を維持する。視野や波長を混ぜた加算、候補をまたぐGPU交点の再利用は行わない。
- 参考にしたのは[OptilandのRMSからの微分](https://docs.optiland.org/examples/Tutorial_7a_Differentiable_Ray_Tracing_Hello_World.html)、[FREDmpcの一括光線処理](https://photonengr.com/fredmpc)、[Wangらの交点の陰関数微分](https://vccimaging.org/Publications/Wang2022DiffOptics/Wang2022DiffOptics.pdf)、[NVIDIAのメモリ転送指針](https://docs.nvidia.com/cuda/cuda-c-best-practices-guide/index.html#data-transfer-between-host-and-device)。アルゴリズムの検討に使用し、実装は共通のRustの式から作成した。
- [NVIDIAの浮動小数点演算仕様](https://docs.nvidia.com/cuda/cuda-programming-guide/05-appendices/mathematical-functions.html)、[CubeCL](https://tracel.ai/cubecl/)、[Rayonのスレッド設定](https://docs.rs/rayon/latest/rayon/struct.ThreadPoolBuilder.html)を参照。光線の通過集合、微分、採択後の評価値も個別に照合する。

### 光線追跡と微分をGPUに移した後の実測

2026年12月19日、Core Ultra 9 386H、GeForce RTX 5060 Laptop、Windows x64。KKT-SQP、前進モード自動微分、8視野×3波長、輪帯、10反復。Tauri検証用release（LTO無効、codegen-units=8、Rayon 16スレッド）とEdgeで静的ビルドを実行。ファイル読込後の実行指示から完了表示までを計った。各4回の中央値、単位は秒。Desktopは「起動後の初回 / 同じ初期処方を読み直した2回目」、Webは毎回新しいブラウザーで6 Workerを使用した初回。初回はGPUの初期化も含む。

| 処方と1条件の本数 | Native CPU | Native CPU＋CUDA | Web | GPU併用による2回目の変化 |
|---|---:|---:|---:|---:|
| 50 mm F1.665・1,024本 | 2.823 / 3.137 | 2.866 / 2.433 | 6.089 | 22.4%短縮 |
| 公開F2・1,024本 | 1.814 / 2.642 | 1.767 / 1.819 | 5.105 | 31.1%短縮 |
| 公開F2・4,096本 | 6.276 / 6.368 | 3.395 / 3.641 | 14.071 | 42.8%短縮 |

50 mm F1.665では同じ実行形式でRayonを1スレッドに制限すると初回11.698秒。16スレッドでは4.14倍速く、採択した10処方とスコアはすべて一致。初期値予測だけのGPU経路（CPU並列化後の d2e45bb7）を同じ順序試験に含めると 3.198 / 3.337 秒。今回のGPU経路はCPU並列に対して初回は1.5%増加、2回目は22.4%短縮。GPUの初期化、転送、光線数、CPUとGPUの負荷で結果は変わる。異なる測定回の秒数を割って改善率としない。

72試行はすべて10回採択。同じ経路内ですべての採択処方と評価値が再現した。50 mm F1.665の最終RMS半径はCPU 38.522596350 µm、GPU併用 38.522596329 µm。公開F2の1,024本はCPU 36.703086053 µm、GPU併用 36.703074075 µm、4,096本はCPU 36.565581744 µm、GPU併用 36.566550173 µm。各経路の代表処方を独立にOptiland 0.6.3で再追跡した。屈折率・波長・視野・瞳座標をそろえ、通過本数差は0、RMS差は最大1.293×10⁻¹¹ µm未満（許容差10⁻⁶ µm未満）。最適化で到達した処方どうしの差と、同じ処方を追跡したときの誤差は分けて扱う。

Windowsで `COOPT_GPU=cubecl` と `COOPT_DESKTOP_OPT_FULL=1` を設定し `npm run verify:desktop` を実行すると、[クックトリプレットでの実機検査](../../diagnostics/ci/desktop.mjs)が3段階の本数、画面表示、処理別の実行記録を照合する。上記の端末では照準と追跡が各1,141,539本、微分は146,691本。採択7回、Native Rust、光学WASM未使用。処方や端末が変わるため本数や採択回数は固定せず、微分にGPUを使用していなければ検査は失敗する。

### 照準の初期値だけをGPUで求めた版の記録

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

追加の屈折率・面間隔・入射方向の検査では、上の生成コマンドに `--mixed` を付け、別の出力先を使う。1、2、4、10、16列、515本の輪帯、角度と保存視野を検査する。光線の順序と各輪の位相を維持し、整数の半ステップから鏡映対を生成する。照準予測の差分も鏡映した方向に取る。対称軸に垂直な入射方向と曲率の相互項に丸めが蓄積するのを抑えるためである。

2026年12月19日、公開の2処方で通常16組と追加20組の各24条件を、同じ入力のRust-WASMと照合した。CPU直列とRayonは全結果一致。GPUで追跡・微分を併用した場合も通過集合、通過数、遮光数、失敗数は一致。RMS差7.69×10⁻¹² µm以下、最大径差9.09×10⁻¹¹ µm以下。偏微分と正規行列の要素差をそれぞれ 1＋参照値の絶対値で割った最大値は5.32×10⁻¹⁰、3.18×10⁻¹⁰。合格基準はRMS差10⁻⁶ µm未満、最大径差10⁻⁵ µm未満、微分・正規行列の上記の差各10⁻⁷未満、絞りでの最大残差10⁻⁹ mm未満。GPUを使用した本数が0のままなら検証用プログラムを失敗させる。

17、21、32変数を検査する場合は、上の生成コマンドに `--wide "Examples/Double Gauss F2 Reference Start.json"` を付ける。GPUでは1回の追跡に対し最大32列分の感度を返す。CPUでは16列ずつに分けて集計する。後半の列が不正でも該当光線は全列をCPUで計算し直す。光線ごとの正規行列を使う上限は16変数のまま。通常のヤコビ行列ではこの範囲を超える変数を扱える。

公開のF2と内部検証のF1.4の2処方、各2種類の視野指定と3種類の変数数で432条件を確認。GPUで165,507本を微分した。Rust-WASMに対するGPU併用時のRMS差は1.04×10⁻¹¹ µm未満、最大径差9.09×10⁻¹¹ µm未満。偏微分の要素差を 1＋参照値の絶対値で割った最大値は3.71×10⁻¹⁰未満。通過光線集合も一致した。

## Optiland CUDAとの共通試験

公開用の50 mm F2ダブルガウスで、絞り以外の10面の曲率 c（mm⁻¹）をAdamで10回更新する。各反復で同じ24条件を両側で別々に解いた。各条件の主光線基準のスポットRMS半径 R を求め、目的関数は √(Σ R² / 24)（µm）。径、ガラス、各面間隔、絞り半径、像面を初期値に固定する。最適化画面のKKT-SQPでは制約の補正や再合焦も行うため、この試験の倍率は画面操作全体には適用できない。

- 実像高 0〜18.19851171331 mm の等間隔8点、F・d・C 線（486.1327、587.5618、656.2725 nm）。主光線を含めた10輪帯、1条件当たり1,024本または4,096本。実絞りへの照準、各面の開口、通過光線による評価を両方で実行する。
- Optiland 0.6.3とPyTorch 2.12.0+cu130の独立環境で、3波長の屈折率表と24条件分の光線をまとめてCUDA上で計算した。主光線は絞りの中心と指定像高、他の光線は指定した絞り座標を満たすように解く。照準の反復を自動微分の計算履歴に残さず、収束した位置で2×2の陰関数微分を接続。局所ヤコビアンは中央差分で求めた。光学面での追跡と逆伝播には公開APIを使った。
- co-optは[計測用の入口](../../crates/co-opt-gpu/examples/spot_oracle.rs)から共通Rustの評価・前進微分を使用。Rayon 16スレッドと、同じCPUにCubeCL・CUDAを加えた経路を比較した。未対応の光線はCPUで解く。CUDAで微分した光線数は各11評価で計196,050本と784,983本。いずれも倍精度。
- 両側で同じPyTorch Adam（学習率2.5×10⁻⁶、初期モーメント0）を使用。初回準備と初期値の照合を分離し、光学計算、更新、co-optとのプロセス間の送受信、最終再評価までを実時間で測定。GPUの完了を同期し、実行順を入れ替えた3巡の中央値を記録した。

| 光線数 / 条件 | co-opt Rayon | co-opt Rayon＋CUDA | Optiland CUDA | 初期 → 更新後のRMS |
| ---: | ---: | ---: | ---: | ---: |
| 1,024 | 0.811 s | 0.268 s | 6.567 s | 70.516942 → 60.196516 µm |
| 4,096 | 3.712 s | 1.096 s | 10.158 s | 70.339571 → 60.062389 µm |

各巡の初期と10回の更新で、合計1,584組の視野・波長別通過本数が両方のco-opt経路とOptilandで一致した。RMS差は最大1.34×10⁻¹¹ µm、勾配差を (1＋|参照成分|) で割った値は最大2.33×10⁻¹¹、曲率差は6.94×10⁻¹⁸ mm⁻¹。試験の上限は順に10⁻⁶ µm、10⁻⁵、10⁻¹⁰ mm⁻¹。目標は同じ更新を行えるかの確認であり、光学設計の最終的な制約適合は別に確認する。

Optiland標準のTorchAdamOptimizerは、学習率0.0001で10回の更新に152.124秒、最終再評価まで160.987秒。標準オペランドの重み付き二乗和は0.534179から0.365863に変化した。 8視野を0°から20°に等分した角度指定、3波長、六角配置1,027本、10面の半径変数を使用。最初の試行（学習率0.005）は6回目で非数となり中止した。標準機能の比較では瞳、変数、評価式が異なるため上表の速度比から除外した。

### 再測定

Windows x64、CUDA対応の独立したPython環境とRustのビルド環境を用意する。実行例はリポジトリのルートで、`$work` を空の測定用ディレクトリとして使う。既存の測定ファイルには上書きしない。各試行は299秒で打ち切り、最終の評価をJSON Linesに残す。

```powershell
node --import tsx diagnostics/optimizer/surface-batches.mjs "$work/standard.json" "Examples/Double Gauss F2 Reference Start.json"
$env:RAYON_NUM_THREADS = '16'
$env:CARGO_TARGET_DIR = "$work/cargo"
cargo build --locked --release --manifest-path crates/co-opt-gpu/Cargo.toml --features cubecl-cuda --example spot_oracle
$exe = "$env:CARGO_TARGET_DIR/release/examples/spot_oracle.exe"
python diagnostics/optimizer/compare_cuda.py "$work/standard.json" $exe "$work/adam1024.jsonl"
python diagnostics/optimizer/compare_cuda.py "$work/standard.json" $exe "$work/adam4096.jsonl" --rays 4096
python diagnostics/optimizer/compare_cuda.py "$work/standard.json" $exe "$work/native-adam.jsonl" --builtin --repeats 1
```

[Optilandの微分可能な最適化](https://docs.optiland.org/examples/Tutorial_7b_Differentiable_Lens_Optimization.html)、[Optilandの最適化ガイド](https://docs.optiland.org/optimization_guide.html)、[PyTorchのCUDA同期](https://docs.pytorch.org/docs/stable/notes/cuda.html#asynchronous-execution)を参照。製品本体の依存関係にOptilandとPyTorchは含めない。

## ガラス変数と横収差

ガラスに付けた V はカタログの選択変数。現材を含めて最大12種を1面ずつ比較する。同じ光学特性の別名は重複して試さない。各変数の候補が12種でも、6面を1巡する試行数は最大66回。数値の反復中と、交換に合わせて可変半径を補正する最終比較を区別する。［設定］→［表示］→［デバッグモード］を有効にし、［デバッグ］で候補数・採択・制約での除外・横収差での除外・全評価の回数を確認できる。補正時間はガラス評価時間の内数。

### 比較方法を選んだ理由

- [Optiland Glass Expert](https://docs.optiland.org/developers_guide/optimization_framework.html) のように硝材の近傍を評価する手法と、[連続的なモデルガラスを使う例](https://docs.optiland.org/examples/Tutorial_3g_Model_Glass_Nd_Vd_Optimization.html)および [Côtéらの連続変数と実ガラスを対応させる手法](https://openaccess.thecvf.com/content/CVPR2023/papers/Cote_The_Differentiable_Lens_Compound_Lens_Search_Over_Glass_Surfaces_and_CVPR_2023_paper.pdf#page=5)を検討した。
- n<sub>d</sub> と ν<sub>d</sub> だけでは部分分散が一意に決まらない。co-optは候補を数値で絞り、[実ガラスを交換して形状を調整する考え方](https://optics.ansys.com/hc/en-us/articles/42661830811795-How-to-use-glass-substitution-to-optimize-the-glasses-in-your-optical-design)を採用。硝材名の微分や架空の硝材の採択は行わない。最終候補では接合面も含め、R′ = R × Δn′ / Δn を可変半径の初期推定に使う。符号が変わる面や屈折率が得られない面を無理に動かさない。評価は実際の n(λ) と全視野で行う。
- 硝材ごとに制約を再構築し、基準処方の残差と制約値を通常計算に照合。歪曲測定に必要な主光線が失われた仮の処方では、半径変更幅を縮小する。追跡失敗に割り当てた固定値から勾配を求めない。補正できない場合も元の寸法でその候補を調べる。
- 採択済みの処方が適合なら、対応する必須近軸条件を外れる候補は省く。通常の加算評価で、計算済みの横収差だけで最良値を超える場合は、スポットを省ける。制約補正と枝の判定は候補の絞り込み。採択には全項目と更新後の開口での再確認が必要。

### 検算と適用範囲

- WindowsのDesktopでは、[同期呼び出し](../../src/desktop/ipc/optical-slot.ts)と[WebView2の受信側](../../src-tauri/src/optical_buffer.rs)の両方で、像高の主光線、横収差RMS、開口の放射状探索の3関数を指定する。小さな反復要求は128 KiBの共有バッファを使う。探索本数、面数、境界の二分回数で大きな要求を除く。画面側の待ち時間が上限を超えた場合は、同じ入力から決まる処理だけをアプリ内の通常経路で再計算できる。最適化状態を更新する処理は対象外。Apple SiliconとWebの計算経路は変わらない。
- 無限遠、同軸、円形開口、Y像高指定の横収差は絞り中心と像高を同時に満たす主光線をRustで求める。解析図で波長を重ねるときは主波長の入射方向を保つ。単色で像高を指定した評価ではその波長で求める。比較するときは物体方向をそろえる。評価と図の境界探索は12段。更新棄却後の感度再計算では、対応する自動開口の全レンズコバ厚制約があるときに差分の両側を32段で測り直せる。表示値と採択には元の分解能を使う。
- 開口の自動設定では波長ごとに放射状の探索をRust内で行い、各面の最大高さと光線数を返す。全光路を取り出す従来経路と丸め後の全半径、追跡数、通過数を照合する。動的な境界での補正は各レンズの不等式に展開し、再追跡時に再検査する。開始時点で自動開口に依存する必須コバ厚違反がある場合、KKT-SQPの初期信頼領域の既定値を0.5から0.25にする。ユーザー指定を優先する。
- 8像高、3波長、F1.4の内部検証系で、最終2処方の輪帯スポットをOptiland 0.6.3と照合。各条件1,024本、10輪、主光線基準。48条件の通過本数は一致し、RMS半径の最大差は5.83×10⁻¹¹ µm未満。横収差は各方向51点、主光線を含めて二乗和と本数を集計。CPUとCUDAの処方各2件の96条件で、独立に絞りを狙ったOptilandとの差は0.000009 µm未満。これは同じ処方・波長別屈折率に対する追跡の検証。別々に最適化した設計同士の一致や、光学性能の目標達成を意味しない。個別の検証設計は配布物に含めない。
- `npm run verify:surface` で球面の交点、微分、制約補正、開口、横収差と単色の図を検査する。ガラスの範囲、半径補正、追跡の再試行は `tests/lens-cell-controls.spec.ts` で検証する。1回の最適化試験の上限は300秒。時間切れには最後に採択した評価・制約値を記録する。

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
