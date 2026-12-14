# Desktop の計算と精度試験

2026年12月14〜15日のローカル測定。Windows x64、論理CPU 16、GeForce RTX 5060 Laptop GPU 8 GB。Apple Siliconにはこの所要時間を適用しない。

## 経路を確認する

- Web、CLIとMCPのオフライン解析はブラウザーのRust-WASMを使う。Desktopは同じ光学計算のソースをホスト用にビルドし、画面から直接呼ぶ。DesktopからMCPを経由する開発は行わない。MCPは外部クライアントの自動操作を担当する。
- TypeScriptはモデルの準備、画面、結果の合成、探索の制御などを担う。Rustで計算した範囲は画面の「計算経路」で確認する。WASM資材を同梱するオフライン画面もあるため、ファイルの有無だけでは判断できない。
- 長時間の波長・視野計算はTauriコマンドを使う。同期演算は[型を限定した入力](../../src/desktop/ipc/kernel-signatures.ts)から[ホストの関数](../../rust-wasm/src/desktop.rs)へ渡す。外部にポートは開かない。Windowsの小さな反復計算にはWebView2共有バッファ、非対応時はアプリ内スキームを使う。
- 相対照度、ゴースト、平面波信号は画面からホストに非同期で計算を依頼する。色収差マップは像面と焦点の断面を指定して複素瞳MTFと同じTauriコマンドを使う。ブラウザーのWorker環境を前提にしない。
- CPUが標準。Rayonの数字は一つのバッチに参加したワーカー数の最大値。描画やライブラリの読み込みをGPU計算に数えない。FFTがGPUで完了したときだけ、方式をPSFの結果や演算記録に載せる。CUDAだけが使用ならcuFFT、両方が使用ならCubeCLのCUDAバックエンドを確認する。

## 同じ光学条件で照合する

`npm run build:desktop-ui` の後に `npm run verify:desktop` を実行する。ChromiumでWeb計算を別に行い、非公開の検証用ビルドだけがその参照値を読む。WebViewでは23解析とKKT-SQPのNative Rust実行を確認し、WASMの実行記録や光学WASMの読み込みがあれば失敗させる。試験データとモデルは[検証コード](../../diagnostics/ci/desktop.mjs)からたどれる。

| 比較 | 条件と判定 | Windows測定結果 |
|---|---|---|
| PSF | Cooke Triplet Startと開口直径2 mmの単レンズ、瞳32、各3波長。正規化強度2×10⁻⁶、半値幅とOPD RMS各10⁻⁵ µm以内、透過数一致 | CPU、CubeCL、cuFFTの各6枚、各835,584画素。Webに対する最大差4.56×10⁻¹⁵未満。半値幅とOPD RMSの差は0 µm。GPUを使用したのは各GPU版とも回折FFT方式の3枚 |
| 複素瞳MTF | 96点の絶対差10⁻⁹以内 | 最大5.56×10⁻¹¹未満 |
| 移植前後の23解析 | 結果と図表から抽出した1,591値で、各値の差が10⁻⁸＋10⁻⁹×基準の絶対値以内 | Windowsの標準転送と共通転送で全抽出値が合格。描画時間や日時は除外 |

`COOPT_DESKTOP_OPT_FULL=1` は5×5視野・3波長を加える。光学条件や参照球半径はそのまま使う。性能の比較には同じモデル、視野、波長、瞳、透過光線数、出力配列を用い、初回と反復を分ける。

## 画面を通した測定

移植時点（射出瞳や照準の修正前）に同じ検証画面で移植前と移植後を各1回比較した。PSFは693→429 ms、多視野PSFは5,905→4,311 ms、結像シミュレーションは19,388→14,903 ms。非点収差は2,035→2,480 ms、総合収差は2,246→2,894 msで増えた。画面の描画やバックグラウンド動作の影響を含むため、速度の保証には使わない。

Cooke Triplet Start、KKT-SQP、8×8、2反復の評価値は移植前80.4525484077、移植後80.4525572125、採択は各2回。照準の微小差が残る。Windowsで共有バッファを使わない試験でも評価値は移植後と同じ。共通転送だけでは球面収差と総合収差の通信に時間を要する。

## 設計要件の転送時間を含む測定

[75項目の検査](requirement-validation.md)で、光線列の一括処理と瞳の通過限界の一括探索を順に追加した。Windowsのホスト呼び出しは1回の検査あたり23,030→11,409→605回。中間版を含む単独反復の中央値はNativeが396.1→189.1→118.7 ms、Webが144.4→119.5→84.9 ms。最後の比較は各13回。これは転送回数を減らした段階での測定値。小さな計算を連続して呼ぶ場合はホストとの往復時間が残る。GPU試験と区別する。

## CPU演算の比較

[試験](../../rust-wasm/src/parallel.rs)のリリースビルドで準備後に計算順序を交替し、各9回の中央値を計測。時間単位はミリ秒。入出力や画面描画の時間は含まない。全出力が直列と一致することを確認した。

| 演算 | 直列 | Rayon | 速度比 | 参加数 |
|---|---:|---:|---:|---:|
| 光線65,536本 | 25.9583 | 5.8115 | 4.47 | 16 |
| 複素FFT 512² | 6.9884 | 5.6210 | 1.24 | 16 |
| 歪曲補正 512² | 35.1356 | 6.3894 | 5.50 | 13 |
| 畳み込み 512²・121点 | 37.5104 | 6.7681 | 5.54 | 16 |

```sh
cargo test --locked --release --manifest-path rust-wasm/Cargo.toml --features native-rayon --lib benchmark_native_physics -- --ignored --nocapture --test-threads=1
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

通常版はCPUのみ。Windowsでオプションをビルドするときは `cargo build --release --locked --manifest-path src-tauri/Cargo.toml --features tauri/custom-protocol,cuda,cubecl-cuda` を使う。起動前の `COOPT_GPU` に `cufft` または `cubecl` を指定する。対象は一辺64〜4096の2のべき乗の正方複素FFT。非対応の形状、GPUがない場合、変換の失敗時は元の入力からRustFFTで計算する。検証モードでは要求したGPUの記録が欠ければ失敗させる。
