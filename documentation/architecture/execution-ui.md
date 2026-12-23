# 05・06｜計算経路の読み方と画面設計

**計算後に「計算経路」を開くと、その実行で結果を返した処理を確認できる。** 解析と最適化は実行ボタンの近くに要約を置く。上段に複数の方式が並んだときは、内訳の「波面」「PSF」「スポット径の微分」「方程式の解法」などを確認する。

## Cooke Triplet Start で試す

1. `Examples/Cooke Triplet Start.json` を読み込む。構成1、波長486.1327、587.5618、656.2725 nm、像高指定8視野の初期設計を使う。
2. 最適化でKKT-SQP、最大反復10、格子32×32、自動微分ありを選び、実行する。反復回数、評価値、最良値、採択と棄却の回数を見比べる。スポット径の微分で数値微分を併用した数は「実行の詳細」に出る。
3. 「計算経路」をクリックするか、Tabで移動しEnterを押す。Desktopではスポット光線追跡・微分と方程式の解法でNative Rustを使う。並列処理への参加はRayonの表示で確認する。標準Web版ではRust-WASMとWeb Workersを使う。ワーカーの参加数は実行ごとに変わり得る。
4. 同じ初期ファイルを開き直す。PSFを全波長で実行し、波面・検出器・PSFと波長合成を見比べる。多視野PSFでは個々の視野の失敗や像面外の警告も確認する。[適用範囲と照合条件](README.md#psf多視野psfの実行経路)に従う。
5. 中止できる処理では停止も試す。実行中の計算が応答を返すまで時間がかかる場合がある。次の実行へ前回の結果を引き継がない。最適化の自動描画は既に開いている光学配置を更新する。

## 最適化の監視表示

「監視表示」でco-opt内の最適化ウインドウを最大386 × 246 pxに縮める。移動やリサイズもできる。「設定に戻る」で切替前の配置に復元する。独立したブラウザータブの外寸には手を加えない。実行中も切替可能で、停止と実行はスクロール領域の外に置く。計算法と格子、反復上限、制約、自動微分などはそのまま残る。途中結果の書き出しは「実行の詳細」にある。

[画面の試験](../../tests/optimizer-controls.spec.ts)では、幅516 pxと515 px、360 × 300 px、大域探索、実行中の往復、停止・再実行、最大化の復元を確認する。

## 結果から判断できること

| 表示 | 根拠と読み方 |
| --- | --- |
| Native Rust | PCのネイティブプロセスから返った計算結果。Desktopの中でも該当する段階だけに表示する。 |
| Rust-WASM | WebAssemblyの光学計算関数が返した結果。WebとCLI・MCPのオフライン解析で使用。 |
| JavaScript | 画面側で行った波長合成などの計算。TypeScriptから変換された処理も含む。グラフ描画や単なるデータ転送は数えない。 |
| Rayon × n | 1バッチの計算に参加したRayonワーカーの最大実測数。1なら参加は確認済み。複数スレッドの同時稼働時間や速度向上はこの数字だけでは測れない。 |
| Web Workers × n | アプリが分担させ、応答を受けたWeb Workerの最大数。Rustのスレッドプールと区別する。両者を足してCPU使用数にはできない。 |
| GPU・CUDA | [Windowsの実行記録](native-validation.md#cuda-oxide-release)で光線追跡用のCubeCL／CUDA、cuda-oxideと、FFT用のcuFFTを区別。最適化では［実行の詳細］に照準／追跡／微分の各段階で採用した延べ光線数を表示。同じ光線を含むため、この3値は加算しない。CPUに戻した演算はGPU使用に含めない。画面描画やOS全体のGPU負荷は含まない。 |
| 未確認 | 未実行、実行中、停止、失敗、一部の結果のみ、または実行記録なし。結果が返った段階は表示し、根拠のない否定を避ける。 |
| 再利用 | 保存した計算値や光線を再表示した場合。新しい計算と分けて示す。ガラスマップはカタログ値の表示と明示する。 |

計算経路は、その実行で観測できた光学処理の内訳。プログラム内の全命令、CPU稼働率や機器の搭載情報を表すものではない。レンズ、波長、視野、格子、実行環境が変われば同じ解析名でも処理は変わる。経路表示の一致と数値精度は別々に検証する。

## 同じ解析で計算経路が変わるとき

同じ単レンズでも、処方にガラス名を使った場合は波長別に屈折率を解決する。屈折率を1.5168に固定すれば分散条件が変わる。Desktopのスポット図ではどちらもNative Rustを使い、実際に参加したRayonのワーカー数を記録する。

通常の複素瞳MTFでは両方の単レンズでDesktopのNative Rustを使う。1視野を周波数方向に表示するときは直列、視野別MTFでは視野をRayonで分担する。比較条件は[MTF・視野別MTFの実行経路](README.md#mtf視野別mtfの実行経路)を参照。

## 光学配置の十字光線

絞りが指定されているときは、各視野の主光線を絞り中心に合わせる。十字の端は絞り面の局所 X・Y 軸上で決める。3D では上下左右、X-Z と Y-Z ではそれぞれの方向を使う。光線数が 1 のときは主光線だけを描く。「面外の光線を断面に投影」を外すと、断面に入らない視野の光線を隠す。

- 無限遠では視野角を保ったまま入射位置を解く。像高指定では逆算した角度を保つ。有限物点では物点を固定して出射方向を解く。
- 照準のための微小変化では一時的に開口の外を調べられる。表示には各面の開口を含めて再追跡した光線を使う。別の面で遮られれば絞り端まで線を延長しない。
- [光線の照準](../../optical/ray-renderer.ts)と[絞り端の表示試験](../../tests/layout-stop-rim.spec.ts)で、視野ごとの通過点と入射条件を確認する。円形では半径、矩形・楕円では方向別の半幅を使う。

## 波面RMSの自動評価

評価値合計と評価表は、隣り合う同一構成の `OPD_RMS_WAVES` と `OPD_RMS_UM` を視野・波長ごとに分担する。像高からの角度決定と結果の反映は元の行順を保つ。後続の `REQMATH` は確定した行を参照する。大きな瞳格子を含む計算では、合計欄に処理済みの行数と総行数を表示する。

- Web は `src/desktop/ipc/opd-rms-pool.ts` で端末のCPUとメモリに応じて最大4個のWorkerを使う。最大格子は1視野ずつ処理する。Workerを無効にした場合や読み込めない場合は、同じRust-WASMを画面側で実行する。
- 視野ごとのRMSと参照条件は `rust-wasm/src/opd_scalar.rs` で集計する。Windows CLIのNative Rustと同じ集計順。波面図を要求したときだけ従来のマップ経路を使う。光学的なエラーは呼び出し元へ返す。
- 自動評価では、準備済みの入力が完全一致する視野の結果を件数・容量制限付きで再利用する。設計切替時に前の自動評価を止め、保存済みの設計には書き戻さない。最適化の試行や確定時の再検査は表示用の保存結果を使わない。
- 光学配置と光学諸量の子画面は、非表示の評価表を初期化しない。評価値合計の計算はメイン画面が受け持つ。[子画面の試験](../../tests/execution-panels.spec.ts)で確認する。
- [回帰試験](../../tests/real-exit-pupil.spec.ts)で直列とWorker、視野の順序、単位、計算中の設計切替を照合する。波面図のRMS、参照球半径、射出瞳位置とも比較する。

## 画面をそろえる基準

「いま何を設定し、どこから実行し、何が終わったか」をどの画面でも同じ順で読めるようにする。グラフ、表、最適化の履歴など、判断に必要な情報には解析ごとの専用表示を使う。

| 設計対象 | co-optへの適用 | 参考にした資料 |
| --- | --- | --- |
| 領域の分け方 | 主要条件と主操作を上部に置く。計算経路と図表を別の領域とし、狭い幅では条件と要約を折り返す。 | SolidCraftの[画面構成](https://docs.solidcraft.io/guide/ui-tour.html)と[パネルの設計](https://docs.solidcraft.io/dev/ui-kit.html) |
| 設定と操作 | 頻用する条件を先に出す。最適化では計算法、最大反復回数、光線格子数を並べる。実行オプションと詳細を折り畳み、Tabでたどれるようにする。 | [SOLIDWORKS PropertyManager](https://help.solidworks.com/2024/English/solidworks/sldworks/r_pm_overview.htm) |
| 状態の通知 | 実行、停止要求、完了、失敗をその場に表示する。最適化の進捗と採否の数は途中でも読めるようにする。自動更新で別窓を生成しない。 | [Shneidermanの設計原則](https://www.cs.umd.edu/users/ben/goldenrules.html)と[Nielsenのユーザビリティ原則](https://www.nngroup.com/articles/ten-usability-heuristics/) |
| 読み取り | 色とテキストを併用する。状態の変更はフォーカス移動を伴わずに通知する。 | W3Cの[色の使用](https://www.w3.org/WAI/WCAG22/Understanding/use-of-color.html)と[ステータスメッセージ](https://www.w3.org/WAI/WCAG22/Understanding/status-messages.html) |
| 操作のしやすさ | 共通の実行ボタンと計算経路の見出しは高さ32pxを基準にする。展開状態、キーボード操作、フォーカス枠を確認する。 | W3Cの[ターゲットの大きさ](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html)と[開閉パターン](https://www.w3.org/WAI/ARIA/apg/patterns/disclosure/) |

上記はco-optで選んだ設計方針。32pxは本製品の基準である。自動検査で画面の操作性すべてを判断したり、WCAGへの適合を認定したりはできない。次の利用者評価では「PSFを実行」「最適化を停止して再実行」「GPUを使った段階を判定」の3課題を、説明なしで完了できるか、誤操作と所要時間で確認する。

## 機能を追加するとき

1. 画面で[共通の実行ボタン](../../src/app/AnalysisRunButton.tsx)、[追加条件](../../src/app/AnalysisOptions.tsx)、[計算経路](../../src/app/ExecutionPanel.tsx)を使う。停止できる処理にだけ停止操作を付ける。光学計算を表示側に複製しない。
2. [実行単位の記録](../../src/shared/execution.ts)を開始し、非同期処理は開始した実行へ結果を返す。再利用、停止、失敗、一部のみの完了を区別する。共通の[計算関数の記録](../../src/shared/kernel-observation.ts)に対象を登録し、通信の失敗、初期化、機能検出を計算に数えない。
3. 並列処理では[Native Rustの計測](../../src-tauri/src/commands/execution.rs)のように処理に参加したワーカーを記録する。GPUを使う処理では、実行が成功したカーネルから方式とデバイスを返す。CubeCLとcuda-oxideのどちらからCUDAを使ったかを識別し、CPUへ切り替わった場合も検査する。
4. 画面と[Webコマンド](../web-commands.md)の `execution` を照合する。個々のステップを自動判定するには `steps[].stage` と `steps[].engine` を使う。`computeLabel` は表示言語の影響を受ける。[CLI・MCP](../local-analysis.md)でも同じ条件で確認する。
5. [実行の単体試験](../../tests/execution.test.mjs)、[画面試験](../../tests/execution-panels.spec.ts)、[全画面の幅と操作領域](../../tests/analysis-layout.spec.ts)、[Webの全解析](../../diagnostics/web-commands-coverage.mjs)、[Desktop検証](../../diagnostics/ci/desktop-probe.mjs)に加え、入力、評価単位、数値許容差を固定した回帰試験を行う。日本語と英語、明暗、狭い画面、停止後の再実行も確認する。

### 並列版の追加試験

標準Web版にはRustのスレッドプールを組み込んでいない。任意の並列版は[wasm-bindgen-rayonのビルド条件](https://github.com/RReverser/wasm-bindgen-rayon/blob/main/README.md)に沿って別フォルダーで試験する。Rust nightlyとrust-src、wasm32-unknown-unknown、Cargo.lockに対応するwasm-bindgen CLI、Node.js 24、EdgeまたはPlaywright Chromiumを用意する。通常版を先に作成し、`npm run verify:wasm-threads` を実行する。nightlyを固定する場合は `COOPT_WASM_NIGHTLY` に `nightly-YYYY-MM-DD` 形式で指定する。

[試験](../../diagnostics/ci/wasm-threads.mjs)ではオリジンを分離したページで、65×65の合成OPD、550 nm、F4、0〜120 lp/mm、タンジェンシャルとサジタル各241点を比較する。全482点の絶対差を10⁻¹²以内とし、通常版でRayonの参加がなく、並列版で1〜3ワーカーの参加があることを確かめる。初期化だけでは参加に数えない。出力は `.tmp/wasm-rayon-test/comparison.json`。試験で標準配布用のWASMを置き換えることはない。
