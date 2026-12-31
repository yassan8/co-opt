# 01｜開発方針

[実装状況・未実装の機能と開発優先順位](implementation-status.md)　2026年12月19日更新

LikeC4 の `implementationStatus` で入口・計算・検証の差を、`priorities` で次に進める順番を確認できる。自動開口とコバ厚の採否は `autoEdgeChecks`、硝材の変更と計算の省略条件は `glassSearch` を参照。

実案件の光学判断を、保存したモデルと評価条件から再現できるようにする。焦点距離150 mmのレンズ反転比較とZ 28–400mmのMTF比較を、計算結果と条件の再現性を確認するケースに使う。

[Desktopの利用状況の共有](desktop-privacy.md)は初回起動時の同意制。LikeC4の `desktopPrivacy` に計測範囲と撤回時の動作を示す。設計データは渡さない。

## 00｜運用・Codexへの依頼先

00は参照用の目次。方針・仕様とその経緯は01に残す。設計図の正本は [co-opt.c4](co-opt.c4)。手元の開発環境では検査後に `tools/development/generated/likec4/index.html` を開くと、サーバーなしで全図を参照できる。図を更新したら `npm --prefix tools/development run check -- architecture` で再生成する。

**担当が分かればそのチャットへ直接、判断に迷えば01へ。** 01は総合窓口としても使える。1つの依頼は、関連するファイルが複数あっても最初のチャットで調査・修正・検証・報告まで進める。別チャットへの自動転送や履歴共有は前提にしない。

| 主な目的 | 依頼先 | 依頼の例 |
| --- | --- | --- |
| 方針、優先順位、共通仕様、担当が不明 | 01 開発方針 | コンソールとCLIの両方で使う解析ジョブの仕様を決めたい。 |
| 計算結果の妥当性や計算式 | 02 光学計算 | Z 28–400mm望遠端のMTF差を調べ、モデルと瞳条件を固定して修正前後を比較して。 |
| CPU計算の高速化 | 03 CPU・Rayon | 同じ波面RMSを保って並列化し、事前に決めた許容差と処理時間を報告して。 |
| GPU実装 | 04 GPU・CubeCL・cuda-oxide | FFTの試作をCPUのFP64基準と比較して。 |
| 画面、システムコンソール、WASM | 05 Web・WASM | MTFの表をコンソールからCSV保存できるようにして。 |
| デスクトップアプリ固有の動作 | 06 Desktop・Tauri | 保存モデルを再度開いたときの設定復元を調べて。 |
| 外部プログラムやCodexとの接続 | 07 MCP・CLI | 同じジョブで複数のモデルを処理し、失敗したファイルを判別できるようにして。 |
| テストの仕組みや比較基準そのもの | 08 テスト・性能評価 | 波面RMSの基準モデルと許容差を決めて回帰試験に追加して。 |
| 配布や公開の作業 | 09 公開 | Pages公開前の検査を確認し、公開せずに結果を報告して。 |

依頼文は「何を判断したいか」「どのモデル・条件か」「何を確認できたら完了か」で十分。例は依頼文のサンプルで、実行指示ではない。毎回の検証は各担当が行う。共通の設計判断が変わったら、この文書と[LikeC4](co-opt.c4)に残す。作業開始時にリポジトリの場所、ブランチ、未コミット変更を確認し、別の作業ツリーの検査結果を混ぜない。

## 共通光学計算API

Web、Desktop、CLI、MCPが同じ意味の入力を渡し、同じ形式で計算条件と結果を受け取る。APIは処理とデータの契約を指し、WebはWASMバインディング、DesktopはWebView内の保存設計APIとTauri IPC、CLIとMCPはローカルの呼び出し口を利用する。

入力は保存モデルと構成、波長・重み、視野または実像高、開口、像面と焦点、波面基準と除去項、サンプリングを扱う。結果は値と単位、実際に適用した条件、実行バックエンド、警告やエラーを返す。最初は波面RMSとMTFで契約を固める。

入射瞳径は「開口・瞳」で選ぶ。既存の `ENPD` は近軸値を維持する。`ENPD_REAL` は軸上平行光を物理絞りの上下端に照準し、第1面のY座標の差の絶対値を返す。[照合条件](requirement-validation.md#entrance-pupil)と[操作例](../manual/ja/operand-paraxial.html#enpd-real)を参照。

[結像系のOPD参照球](real-exit-pupil.md) は構成に保存する。近軸射出瞳と、視野・波長ごとの実主光線と光軸の交点を選べる。固定像面でピストン・チルトを除去し、デフォーカスを残す条件でOPDマップ、評価・制約、最適化、CLIを照合する。

[像側アフォーカル](afocal.md) は構成別に保存する。OPDとゼルニケは視野ごとの基準平面、PSF・MTFは角度で比較し、Web・Desktop・CLI・MCPで同じRust関数を呼び出す。

[干渉縞解析](../coherent-interferometer.md) は単一波面の瞳と2光路の観測面を区別する。LikeC4の `interferogram` から基準面、光路差と照合条件をたどれる。

[面の設定と物理光学の解析](physical-optics.md) では、光源配置とセンサーは構成、薄膜・偏光・回折は面に保存する。ナビゲーターと［解析］から設定5種と、co-lightを含む解析6種を個別に開ける。光線の通過順が決まる光学系は逐次追跡を使う。複数の光源・センサーの条件から一組を選択でき、受光分布と物理光学伝搬は別の結果として扱う。LikeC4 の `physicalOptics` に入口、Rustの計算経路、検証範囲を示す。

[co-lightの開発方針と検証](co-light.md)を LikeC4 の `coLight` に対応させた。co-light は専用のWeb画面と、co-optの［解析］から同じ設計を扱える。光学系・光源・センサーはco-optが保持し、co-lightは鏡筒と遮光板の比較を担当する。最終面までの逐次追跡を再利用し、出射光線だけを非逐次の機構追跡に渡す。結果は光量で合計し、干渉縞用の複素振幅合成から分離する。

[co-lightのWeb版](https://yassan8.github.io/co-light/) は [専用の配布リポジトリ](https://github.com/yassan8/co-light) の main から GitHub Pages で配信する。開発プロジェクトは co-opt と並ぶ `co-light`。Web配布用のGitと開発用のGitを分け、co-optのビルドには単独版を含めない。

LikeC4 の `coLightWorkspace` に画面の関係を、`coLightTransfer` に [受け渡しと適用の順序](co-light.md#co-optと別タブの受け渡し) を示す。co-optから使用中の構成を渡し、co-lightで比較した機構だけを返す。光学系・光源・センサーはco-optが管理する。表示設定は同一サイトのco-optと共有し、編集履歴とウィンドウ配置はアプリ別に保持する。

初回の検証は LED Collimator.json の鏡筒なし、鏡筒のみ、遮光板ありの比較。先に機構の寸法と反射特性を実測値に置き換える。次は必要な実例に応じ、戻り光の再入射、任意CAD形状の取込み、最適化やGPU経路の順に検討する。光学系と膜の編集は各アプリで続け、解析用に複製しない。

膜設計と公差検討の正本はco-filmに置く。ローカルWebでは指定面の積層と周囲の媒質を同一オリジンの別タブと直接交換する。JSONでの交換も継続し、透過面の硝材はco-optで維持する。実入射での応答、受光量とレンズの同時最適化はco-optが担当する。

### コマンドを作る人と実行する場所

1. **普段はWebのシステムコンソール。** 手書きの光学コマンド、JSON、またはAIの下書きを確認して実行する。計算はco-optが担当。実行後は生の結果JSONを保存できる。複数ステップも1つのジョブにできる。
2. **外部から繰り返す場合はCLI。** PythonやPowerShellからジョブとモデルを渡し、出力先と終了コードで処理を管理する。[CLI](../local-analysis.md) は共通APIを呼び、JSONとCSVを出力できる。
3. **Codexから直接ツールを呼ぶ場合はMCP。** 設計の確認や対応する計算を登録済みのツールで実行する。速度と精度は計算エンジン側で測る。

AIは任意の補助。コマンド作成だけなら、無料枠のあるチャットでも対応できる。機密のレンズ処方を送らず、必要な操作の定義だけを示す。例えば「この一覧にある操作だけで、開いている設計を変更せずにMTFを計算するJSONを作って。条件が不足していれば先に教えて」と依頼する。生成された操作、構成や単位、書き込みの有無を確認してから使う。PowerShellやPythonのコードを直接Webの入力欄に貼ることはできない。

[Web版コマンド](../web-commands.md)の `{"op":"catalog"}` で一覧を取得できる。`mtf` は共通の解析操作。`conditions` で計算条件を指定し、開いている設計またはステップに渡した `model` を評価する。製品固有の入力は検証用の `tests/fixtures/mtf-comparison/` に分け、コマンドの選択肢には含めない。

**CSVだけが必要な場合。** Webの単独MTFジョブの結果を「JSONを保存」でローカルの作業フォルダーに置き、同じ場所のPowerShellで次を実行できる。条件・スペクトルを含む元JSONは保管する。CSVは表の部分だけを取り出したものになる。

```powershell
$job = Get-Content -LiteralPath .\co-opt-result.json -Raw -Encoding utf8 | ConvertFrom-Json
if (-not $job.ok -or $job.results[0].op -ne 'mtf' -or -not $job.results[0].data.records) {
    throw 'MTFの結果を確認してください'
}
$job.results[0].data.records | Export-Csv -LiteralPath .\mtf.csv -NoTypeInformation -Encoding utf8 -NoClobber
```

Webの表への共通CSV保存は、入出力を共通化する段階で検討する。WebとCLIの全ジョブに互換性があるとは限らない。波面RMS・MTFは同じ条件で回帰試験を実行する。

## 実装状況

| 項目 | 実装を確認した範囲 | 次に確認・実装する範囲 |
| --- | --- | --- |
| Web・Desktop | 保存設計APIの波面RMS・MTFを両画面で同条件で照合。DesktopのRust IPCは2点像でも独立に照合。 | ネイティブ計算の保存モデル照合を増やす。 |
| CPU | Rustの倍精度計算、Rayonによる一部の並列処理、RustFFT、`rust-shared/` の共有コードがある。 | 実行環境に依存しない処理をRustの `co-opt-core` に段階的に集約し、FP64基準を固定する。 |
| [自由曲面・瞳・設計感度](surface-pupil-ad.md) | 版を明示して使用。基底と変形、NURBS高さ・XYZ、円と輪帯、重み付きスポット・波面、方向別一次写像、製造性、複数構成の共通変数、前進モードADとKKT-SQP。Web・CLI・MCPはWASM、DesktopはNative。 | 旧設計は従来方式を維持。Windowsで4入口を照合。Apple Siliconでの実機照合と、非対応の面・解析を個別に進める。 |
| [特殊面を含む通常の解析](surface-pupil-ad.md#特殊面を含む通常の解析) | XY、Biconic、Forbes Q、NURBSなどを共通Rustで追跡。標準スポットは全視野を表示。像高から求めた入射方向を保ち、照準後に実開口で判定する。評価・制約と解析で方向別の入射瞳を照合する。ガウス求積はスポット・OPDで選択する。 | LikeC4 の `surfaceEditing` → `surfaceAnalysis`。面種ごとの通過点・波面・収差と、等価な球面での再現を確認。 |
| [自由曲面の最適化と評価・制約](surface-pupil-ad.md#自由曲面の最適化と評価・制約) | LDEのVで可変項目を指定し、評価・制約で数値変数の範囲と目標を指定。拡張データエディタで面係数とその範囲を編集。通常の最適化で実面の輪帯・格子スポットを評価。無限遠・像高指定の同軸配置と円形絞りに対応する処方では、従来面と特殊面のスポットを共通のRust計算で照合。基底曲率 c とXY係数 A を個別に可変化。KKT-SQPで平面からの初期候補と16変数までの光線ごとの感度を使い、最終設計を再検証。［KKT-SQP（面係数の試算）］は拡張データのVと専用の試算条件を使い、瞳積分と制約を確認後、利用者が適用した候補だけを設計へ反映。 | LikeC4 の `surfaceEditing` → `optimizerWorkflow`。クックトリプレットのS1を切り替えて8視野×3波長を再評価。通常のCIはAL-GN、面種変更、ファイルを読み替えたときの照準を検査する。[全18面種×6方式の試験](surface-pupil-ad.md#s1-matrix)に加え、上限40回、非ゼロ係数、大域探索2周も個別に実行できる。 |
| [SLSQPによる連続変数の最適化](slsqp.md) | WebはWASM。Mac・WindowsのDesktopとCLIで直接実行のRustエンジンを共用し、Macでは対応する波面差分をMetalで並列計算する。等式・不等式と上下限を扱い、採択した点を光学評価で再確認。Pythonは不要。 | LikeC4 の `optimizerWorkflow`。数理問題、クックトリプレットの有効焦点距離、停止・保存、配布時の許諾文を検査。 |
| [通過瞳と特殊面の編集](surface-pupil-ad.md) | LDEで面種、拡張データエディタで係数・TeXの式・設計値を確認。「設定 → 瞳のガウス求積」で境界を選ぶ。 | LikeC4の `surfaceEditing` → `surfaceShapeReview` と `pupilAiming`。絞りへの照準は168本中失敗0本、透過141本、遮蔽27本。 |
| [同心ゾーンと屈折力](zone-power.md) | 拡張データエディタで半径・係数・目標Dptrを設定。球面収差図と評価・制約で面／単レンズ／光学系全体を区別。 | 共通の zonePower を4経路で共有。ゾーン屈折力は各高さで目標Dptrに合わせ、最も厳しい点で判定。境界移動の勾配、単レンズ、像面位置、デフォーカスを検算。 |
| [レンズ図面](../manual/ja/lens-drawing.html) | JIS B 0090-1・-10を参照。外径と有効径を区別し、単体図と接合組立図をA4 PDFと実寸DXFで出力。DXFは寸法・表付き、輪郭、回転用半断面を選択。接合N枚は組立図と単体図の計N+1枚。既定は個別DXFをZIPにまとめ、文字はFreeCAD向けの輪郭線。編集可能なTEXTも選択可。 | 構成の `lensDrawings` に図番・外径・注記・出力設定を面ID列で保存。面仕様は面ID、厚さ公差は前後の面IDで共有。断面・非球面式・変位表は現在の処方から再生成。共通Rustの `sagMap` で `sectionYMm` を指定すると X=0 の断面だけを取得。通常の格子出力も維持。CADの横軸は+Z、縦軸は+Y。平面は直線、球面は原則として円弧、非球面は同じSAG値のポリライン。製造承認は対象外。 |
| [面のSAG](surface-pupil-ad.md#面のsag) | 確定した面のローカル座標で基底面と変形を合わせて評価。 | LikeC4の `surfaceShapeReview`。Rustの `sagMap` から等高線・XY断面・全格子CSVを作成。 |
| [通過瞳の精度と速度](surface-v1/transmitted-speed.md) | [共通APIの瞳条件](surface-v1/transmitted-pupil.md)で3構成×8視野。Optilandの独立積分と24/24一致。 | `pupilIntegration` → `pupilAcceleration` → `pupilVerification`。同じ960点で軸外21条件の中央値合計がNative 29.62倍、WASM 33.13倍。 |
| [CLI](cli-native.md) | `tools/cli/`。設計確認、波面・スポットRMS、MTF、自由曲面、19計算器、一覧、24解析、最適化、連続操作。Windows x64はNative RustとRayon、対応する光線にCubeCL／CUDAまたはcuda-oxideを選択できる。 | LikeC4の `windowsCli`。25視野のトリプレット、69面の大半径球面系、採択後の評価、実際の計算経路を配布ZIPで検査する。 |
| MCP | `tools/mcp/`。CLIと同じ9操作をstdioで提供。指定した設計ディレクトリ内のJSONだけ読み取る。 | 既存のクライアント設定を維持する。新サーバーの起動後に一覧を更新する。 |
| [スマホ設計・数値制約](phone-design.md) | Webの表示設定、基本レンズ表、[変数の範囲](phone-design.md#lens-limits)、[許容値リスト](phone-design.md#許容値リスト)、焦点距離。数値での制約指定と結像シミュレーションのSVG原図と拡大。中央のe-SFRを共通Rustで計算。 | Webのタッチ操作と保存後の再評価をCIで確認。実機の操作性も別途確認する。 |
| [離散変数グループ](../discrete-groups.md)・[候補の生成式](../candidate-generation.md) | 1行で複数面を切り替え、感度選抜・同時交換・連続再最適化・再探索を行う。GUIとCLIが同じ処理を使う。 | 3種の市販レンズと2種のスペーサーを全列挙し、保存後の測定値・必須制約・行の対応を確認する。 |
| [数字照合](../../data/digit-audit.ts) | ［評価・制約］の［その他］から開く。保存値または採択された面の半径と間隔を文字列で点検する。 | [独立試験](../../tests/digit-audit.test.mjs)。メリット関数・勾配には加えない。 |
| [評価・制約の検証](requirement-validation.md) | 125項目の全7,750組を共通Rustで集計。逐次系の70項目は併用時の微分と採択後の合計も検査。独立検算はOptilandの固定値で61項目を含む81比較。 | 独立照合、内部回帰、定義の異なる参考値を分ける。OpTaliXの生データはローカルに限定する。 |
| [共通UIと計算経路](execution-ui.md) | 解析24種類、最適化、光学配置、光学諸量。処理別にNative Rust、Rust-WASM、JavaScript、Rayon、Web Workersを表示。 | 画面追加時は計算結果と表示の照合を同じ変更に含める。 |
| GPU | Windowsで[球面系の照準・追跡・微分と複素FFT](native-validation.md)を選択可能。標準はCPU。GPUで採用した照準・追跡・微分の光線数と、完了したFFTを記録する。 | 初回と反復を分けてCPUとの組み合わせを検証する。MacのMetal、ブラウザーのWebGPUは別途確認する。 |

LikeC4の「実装を確認した入口と計算経路」から「05・06 実際の計算経路」を開くと、実行から画面表示・自動検査までを追える。

### Webの自動評価

「評価・制約」を閉じていてもメイン画面の評価値合計を更新する。波面RMSは[共通Rustで視野別に集計](execution-ui.md#波面rmsの自動評価)し、Web Workerから数値と参照条件を返す。光学配置は視野の区切りで入力を受け付け、同じ更新の重複描画を省く。

### Desktopの標準経路

Desktopは標準でNative Rustを使い、処理の大きさに応じてRayonを用いる。MCPは外部の自動化に限定し、DesktopからMCPへの中継は開発しない。画面の準備と結果の合成にはTypeScriptも使う。Webとオフライン解析はRust-WASMを共用する。WindowsのCLIは `--engine native`、`--engine cuda`、`--engine cuda-oxide` で同梱のRustプロセスを呼べる。保存設計の波面RMS、スポットRMSと、最適化で使用するOPDやスポットの評価に適用する。既存のMCP起動設定はそのまま使える。

[実行経路・検証方法・速度表](native-validation.md)では、直列、Rayon、CubeCL、cuda-oxide、cuFFTの同一入力試験と、解析画面全体の検証を分けて記録する。LikeC4では実装図の「04 Windows GPU」から比較図を開ける。

v0.1.9ではWindows x64の[CLI](cli-native.md)から共通Rustに光線追跡方式を渡し、Desktopでも同じ照準・追跡・微分を使う。標準のDesktopはCPU、CLIの指定なしはWASMを維持する。GPUは従来のCubeCLと[NVIDIA CUDA Rustのcuda-oxide](native-validation.md#cuda-oxide-release)を選択できる。CPUとの照合を残し、GPUで採用した本数を記録する。計算単体の速さと最適化全体の速さは別々に評価する。

### PSF・多視野PSFの実行経路

[共通の計算手順](../../src/app/psf-spectrum-model.ts)から、視野ごとに[波長別の計算](../../src/desktop/ipc/psf-spectrum.ts)を呼ぶ。像高指定では基準波長で求めた物体方向を全波長で共有し、倍率色収差を残す。波長別の基準を選択したときは波長ごとに照準を合わせる。対応経路での像高照準の許容差は1 µm。参照球はモデルの指定とOPDの評価条件に従う。円形の像面を超える格子点は参考点として数を明示し、指定した格子を勝手に縮めない。

| 処理 | Webとオフライン解析 | Desktop |
|---|---|---|
| 条件、ガラス、視野、打ち出し基底 | TypeScriptとRust-WASM | TypeScriptとNative Rust |
| 対応する波面、検出面の光線、PSF | Rust-WASM。利用可能で設定が自動なら最大3個のWeb Workerで分担 | [Native Rust](../../src-tauri/src/commands/psf_kernel.rs)。同一視野の複数波長をRayonに分配。単波長バッチは直列 |
| 波長合成、表示、結果の受け渡し | 共通のTypeScript | FP64を保持してWebViewで合成。Windowsは大きな配列を読み取り専用の共有バッファで受け取り、その他は通常のTauri応答を使用 |
| 上記の範囲外、複素振幅が必要な場合 | 個別のOPD、スポット、PSF処理 | ホスト向けにビルドした共通Rustを呼び出す |

対応範囲は無限遠、軸対称の球面、単一絞り、円形開口、瞳格子32〜1024、FFT幅2048以下。DesktopはWindows x64とApple SiliconでFP64のRustFFTを標準とする。波面が瞳の標本間で十分に細かく表現できない場合などは、実際の検出面の光線を使う幾何・回折併用のPSFを返す。実際の方式は各波長の `method` に残す。半値幅は各波長の整数画素幅をµmに換算し重み付けした値で、合成後の線像を再測定した値とは異なる。対称なピークの選択では最大値から相対差 `1e-12` 以内を同じ高さと扱う。

- 解析の応答は `responses[i].result.spectrum` に波長、透過数、像面の画素ピッチ、条件、処理時間、`execution` を記録する。Web Workerの番号と、同じバッチ内で実際に観測したRayonワーカー数を分ける。複数のワーカーが参加しても全区間での同時実行は保証しない。GPU版は変換が成功したときだけ `accelerator` に方式を載せる。
- [実行環境の比較](../../diagnostics/ci/psf-parity.mjs)では同一の要求を独立したChromiumのRust-WASMと、WindowsまたはMacのDesktopのNative Rustで計算する。瞳32、Cooke Triplet Startと開口直径2 mmの単レンズ、各3波長。通常は6枚、`COOPT_DESKTOP_OPT_FULL=1` ではさらに5×5視野・3波長を比較する。25点それぞれの像高と順序がモデルの指定と一致することも検査する。共有転送の試験と所要時間は[測定記録](native-validation.md)を参照。正規化強度は全画素で絶対差2×10⁻⁶以内、Strehlは10⁻⁸以内、画素ピッチは10⁻⁸ µm以内、半値幅とOPD RMSは10⁻⁵ µm以内。瞳と検出面の透過数は一致を求める。
- `node --import tsx --test tests/psf-spectrum.test.mjs` で配列、色、画像シミュレーション、`npm run diag:multi-field-psf-ui` で従来の個別処理への切り替えを試験する。計算失敗を別条件で取り直したり、視野を省いて成功扱いにしたりしない。

### MTF・視野別MTFの実行経路

通常のHopkins-TCC（理想近軸系を除く）は[同じRust関数](../../rust-wasm/src/physical_mtf.rs)を呼ぶ。各視野の照準は基準波長で決め、同じ物体方向で各波長の複素OTFを合成してから絶対値を求める。視野別の曲線と単一視野の周波数曲線は同じ計算結果を別の軸で表示する。単色曲線の絶対値を平均して代用すると、倍率色収差による位相の影響が失われる。

- Webとオフラインの解析画面はRust-WASMで実行する。[Desktopの処理](../../src-tauri/src/commands/mtf_kernel.rs)では同一視野の全波長をまとめ、異なる視野を最大8点ずつRayonに渡す。1点の計算は直列。大きい格子では同時に保持する瞳の総標本数を抑える。
- [ゼルニケの波面比較](../../rust-wasm/src/requirements/zernike.rs)はOPDの同一格子上で全項を再構成し、実波面との差を出す。解析時のみ比較結果を追加し、最適化の係数要求は元のまま軽量に保つ。
- [2Dカラーマップ](../../src/shared/map-palette.ts)は表示設定で共有する。OPD、PSF、SAG、ゼルニケ、照度や信号の値と表示色を分離し、配色変更で光線を再計算しない。波長別の色は別モードで保持する。
- Desktopの複素瞳MTFは瞳格子1024、視野2048、波長256、周波数4096、像面番号2048までが対象。色収差マップの像面位置と焦点移動の断面もTauriから同じ計算に渡す。範囲を超える処理はホスト用の共通Rustを使う。理想近軸系、焦点移動MTF、従来のOTF方式、保存設計の `mtf` は個別の経路を持つ。
- [画面間の照合](../../diagnostics/ci/physical-mtf-parity.mjs)は、瞳32×32、486.1327・587.5618・656.2725 nm、デフォーカス除去なし。N-BK7と屈折率1.5168一定の単レンズは物体角0〜1度、波長の重みは1対2対1。[ズーム推定設計](../../Examples/WO2023090050A1_NIKKOR_Z_28-400mm_f4-8_VR_Estimated.json)の広角端は像高0〜21.633 mm、等重み。中心で0〜100 lp/mmを5 lp/mm刻み、視野方向21点で10・20・40 lp/mm。各設計で合成MTF 168点、各波長504点、回折限界168点を絶対差10⁻⁹以内、主光線位置を10⁻⁸ mm以内とし、透過数の一致を求める。
- 広角端の像高18.38805 mmで確認した瞳外周の丸め誤差は、[瞳の補間処理](../../rust-wasm/src/pupil_transfer.rs)の単体試験でも検査する。候補範囲の境界で最後の格子点を落とさず、矩形瞳を1格子ずらしたときのMTFが31/32となり、欠けのある瞳を埋めないことを確認する。

### 最適化と画面更新

[複数の開始点](../../rust-wasm/src/global_search.rs)はRustで生成と順位付けを行う。[開始点ごとの実測](../../optimization/global-starts.ts)は局所最適化と同じ制約、照準、評価を呼び出す。Web、Desktop、コンソール、CLI、MCPの方式名は `global-search` 。初期案、探索幅、シード番号を保存し、各回の結果を比較できる。

[制約の一括計算](../../rust-wasm/src/requirements/projection.rs)は、同軸球面の近軸量、主光線から求める歪曲、コバ厚などをまとめて処理する。WebはRust-WASM、DesktopはNative Rustを使い、独立した複数の候補をRayonに渡す。[変数と面の対応](../../optimization/trial-series.ts)を確認し、最初の残差と符号付き制約を通常の評価と照合する。対応する系では[実行可能な点までの反復補正](../../rust-wasm/src/requirements/restoration.rs)もRust内で行う。対象外の面、照合不一致、個別の計算不能を区別して通常評価に戻す。最適化ウインドウなどの子画面は起動時に親の構成を書き換えない。

[制約付きの更新](../../rust-wasm/src/optimizer_constraints.rs)は、KKT-SQPの線形化した制約への射影と再探索、AL-GNの上下限付き部分問題をRustで計算する。単一構成の固定開口でスポットと幾何制約を評価する場合、同一候補を全条件で計算済みのときだけ採択時の再追跡を省く。最終処方は必ず再評価する。[脱出関数](../../rust-wasm/src/optimizer_loop.rs)は局所解に対応する残差と勾配を返す。各周の保存には脱出項を外した評価値を使う。

[スポットの並列計算](optimization-benchmarks.md#スポットの並列性能を切り分ける)は、Webでは視野・波長の組、Desktopではさらに光線を分割する。Nativeの自動微分は対応するx64 CPUでAVX2を選び、その他のCPUでも同じ倍精度の式を使う。最適化後の評価表も各視野をまとめて照合する。

Web版はタブごとに編集中の設計を持つ。[保存先の制御](../../utils/local-storage-gateway.ts)で同じタブのMDIウインドウに設計データと通知先を共有する。新しいタブを開いた時点では前回の保存内容を復元できる。以後の編集、視野の再評価、干渉計と光学配置の更新は、別タブで同じ構成IDを使っていても混ぜない。[タブ間の試験](../../tests/project-tabs.spec.ts)ではQconとクックトリプレット、同じ干渉計を二つ開く場合を検査する。

WindowsのDesktop版でのみ、WebView2の共有バッファを使う短い計算の待ち方を［設定］→［計算］から選べる。既定は自動。最適化中の常時受付は端末の設定とし、光学ファイルや共通APIの引数に含めない。受付回数、休止回数、処理時間、同じ設計の採否と評価値を[検査する](optimization-benchmarks.md#native-wait)。

計算結果の通知は既存の光学配置だけを更新する。ウィンドウの生成とフォーカス移動は利用者が表示を要求したときだけ行う。最適化の実行経路は `optimization/compute-report.ts` で記録する。GPUの搭載や描画の高速化はCUDA計算の根拠にしない。Cooke Triplet Startで採択時と終了時の動作をWebとDesktopで試験する。通常のDesktop試験はグリッド8で2反復、環境変数 `COOPT_DESKTOP_OPT_FULL=1` では既定のグリッド32で10反復を実行する。

[最適化の時間と採択値の検証](optimization-benchmarks.md#時間を区切って試す)では、同じモデル・視野・波長・瞳で、ソルバーの試行、採択済みの値、最後の処方の再評価を区別する。設定のデバッグモードを有効にすると、ナビゲーターから時間内訳と反復履歴を参照できる。検証コマンドは1回300秒を上限に、途中までの評価も保存する。

#### 開口半径 A と選択面の表示

光学系編集の「開口半径」で **A** を押すと自動、もう一度押すと最後の半径で固定する。セル設定の「全レンズ」で対象面をまとめて指定できる。物体・絞り・像面と連動中の項目は一括指定から除く。開口半径の V は A に置き換わる。絞り自身の V は維持する。行を選ぶと[光学配置の輪郭](../../src/app/layout-selection.ts)を強調する。選択だけでは光線の再計算を行わない。

- [半径の計算](../../raytracing/core/auto-aperture.ts)は円形の絞りを1面持つ逐次光学系が対象。A の旧半径をマスクし、手動指定の開口を通って像面まで届く光線を調べる。全有効視野・全有効波長を対象に主光線から放射状に境界を探索し、各面の局所座標で最大となる光線高さを 0.001 mm 単位で外側に丸める。直径は表示半径の2倍。製造余裕やコバ厚は別に指定する。
- [保存と採択](../../data/auto-aperture.ts)では、連動と近軸合焦を先に解く。微分と探索の途中では直前の採択半径を維持し、候補の判定時に A を再追跡する。半径が変われば再評価する。棄却された半径は残さない。主光線を通せない場合は部分更新を避け、原因を表示する。画面で「採択時に再描画」が有効なら開いている光学配置にも同じ形状を送る。
- 瞳中心からつながった領域をサンプリングした推定値。分離した通過領域や極端に細い透過域、サポート外の面では自動値だけで有効径を保証しない。手動値と照合する。スポット照準では、絞りより手前の第1面外で遮光を確認した補助点を通過光線に含めない。交点探索範囲を明示した面ではこの補助判定を行わない。
- 平面の解析解と棄却時の復元は `node --import tsx --test tests/automatic-aperture.test.mjs`、編集・選択は `tests/automatic-aperture.spec.ts` と `tests/layout-selection.spec.ts` で確認する。

#### 自動開口と全レンズのコバ厚

- 「全レンズのコバ厚」で高さを省略した場合は、各ガラスの前面開口半径で前後面のサグ差を中心厚に加える。指定した高さがあれば全レンズでその高さを使う。接合レンズはガラスごとに数える。［詳細］と［内訳］には、面の組、評価半径、コバ厚、判定を表示する。［内訳］では硝材も確認できる。[表示の実装](../../src/ui/components/EdgeDetails.tsx)
- KKT-SQPでは、採否を決める前に候補の自動開口を更新する。最小値に対する下限、最大値に対する上限を外れた場合、[各レンズの不等式](../../optimization/auto-edge-limits.ts)で補正を試す。変数と範囲を守り、再追跡した半径で元の必須制約と評価値を検査する。コバ厚を満たしても中心厚と空気間隔は保証されない。必要な下限をそれぞれ CTCT と GAP で指定する。
- [スポットの微分](../../optimization/spot-jacobian.ts)と他の行の差分を組み合わせる。棄却後に同じ点・同じ条件から再試行するときだけ、ヤコビ行列を再利用する。採択後の評価に前の半径を流用しない。
- 下限・上限と補正不能時の棄却を [単体試験](../../tests/auto-edge-limits.test.mjs) で確認する。[ブラウザー試験](../../tests/edge-details.spec.ts) では公開可能なトリプレットの2枚が同時に薄くなる例で、採択値と再計算値を検査する。

#### 評価・制約とメイン画面の合計

- 個別編集・一括変更・スマートフォンは同じ[制約の分類](../../ui/editors/merit-function-inspector.ts)を使う。項目の名称や表示順は保存IDと評価順に影響しない。「経路・検出面」の計算には指定経路を使う。
- [ステータスバーの合計](../../src/ui/components/RequirementTotal.tsx)は表と同じ[採択時の各行](../../src/app/optimizer-lens-preview.ts)から[丸め前の寄与](../../optimization/requirement-score.ts)を集計する。無効な行、重み0の行、メモは除く。未計算・FAILまたは有効な行がない場合は「—」。表を開く前は同じ入力の初期評価を最適化画面と共有する。読み込んだファイルの評価値を再利用しない。
- 光学配置の[十字光線](execution-ui.md#光学配置の十字光線)は各視野で物理絞りに照準する。他の面で遮られる場合も、通過した範囲をそのまま表示する。
- 光学配置の3D断面は未設定・空欄なら180°を使う。入力された0°は有効な設定として保存する。

#### ガラスの交換と採否の表示

[硝材探索と実測](glass-vector-study.md)とLikeC4の `glassVectorExperiment` に、全候補と学習上位5件の切り替え、開口更新後の次点再検査を記載。既存設計では全候補を使う。最適化ウインドウとコンソール `OPT 10 SQP GLASS TOP5`、CLI・MCPの `rankGlass` で同じ設定を指定できる。[共通Rust](../../rust-wasm/src/glass_priority.rs) が順位を計算し、[共通の比較処理](../../optimization/glass-selection.ts) で実際の光線追跡に基づいて採択する。

LDEの数値媒質は [lens-medium.ts](../../data/lens-medium.ts) で屈折率と任意のアッベ数を一組として扱う。構成の共通値、上書き、復元、保存に同じ組を渡す。カタログ硝材を指定したら数値媒質の分散情報を外す。[ガラスエディタ](../../src/app/GlassEditor.tsx) の「近い順」は [共通の近傍探索](../../data/glass.ts) を使う。手動選択は「適用」まで設計を変更せず、最適化の交換範囲や候補数を変更しない。

[候補の比較](../../optimization/optimizer-mvp.ts)はガラス変数ごとに行う。同じ変数で調べた材料数にかかわらず、交換すれば1回採択、元のままなら1回棄却と数える。KKT-SQPの数値反復とは別に記録する。反復中の比較に加えて、実光線などを使う一部の要件では、停止要求がないときに最良解からガラスと半径を合わせて最終評価する。レンズ表のプレビューと直近の交換名には、採択された候補だけを反映する。

[ガラスの選択](../../optimization/glass-candidates.ts)では、現材、候補の指定、設計内の硝材、カタログの近傍などから、面ごとに最大12種を残す。屈折率 n<sub>d</sub> とアッベ数 ν<sub>d</sub> は近傍探索の座標。交換候補にはガラスマップの範囲とメーカー指定を適用し、分散式が同一のものを重複評価しない。各面を順に更新するため、全組合せの中での最適性は保証しない。

- KKT-SQPの逐次系では、最良点からの交換時に前後の可変半径を屈折率差の比で補正する。固定半径は維持。補正のため軸外主光線が通らないときは変更幅を縮小し、元の半径でも調べる。硝材が変わるたびに [制約の計算条件](../../optimization/trial-series.ts) を作り直し、評価波長の屈折率と新しい制約勾配を使う。
- 必須条件を満たした解があれば、同じ条件での必須違反や、横収差の寄与だけで最良値を超える候補を早期に除外できる。対象外の構成や演算式、比較に不確かさがある場合には通常評価を使う。採択時には実ガラス、変数、開口をまとめて再検査する。
- [横収差の二乗和](../../rust-wasm/src/transverse.rs) と [自動開口の境界探索](../../rust-wasm/src/aperture_scan.rs) は、対応する同軸系でRustの中に光線を保持する。全視野と波長を評価し、メリジオナルとサジタルの寄与を合算するときは二乗和を合計本数で割ってから平方根を取る。計算できない条件をゼロに置き換えない。
- 歪曲率の上限と下限は同じ測定値を別々に採点する。全点がそろえば [Rust](../../rust-wasm/src/requirements/observables.rs) がオフセット補正と最大視野の抽出をまとめる。Desktop は [同じ最適化中の直近結果](../../src/desktop/ipc/optimizer-packets.ts) を入力が全バイト一致した場合に限って再利用する。採択後の厳密な検算には持ち込まない。
- 全視野が必要な [スポットの評価](../../optimization/optimizer-spot-pool.ts) は、追跡に失敗した候補の未送信分だけを省く。同時に評価中の別の候補、微分の再試行、解析画面には影響させない。
- [実測の読み方](native-validation.md#ガラス変数と横収差)、[通信回数の数え方](optimization-benchmarks.md#operand-requests)とLikeC4の `glassSearch` に評価の順番を示す。

#### KKT-SQPの自動微分

公開特許の処方から組み直した[50 mm F2の基準試験](optimization-benchmarks.md#公開処方で評価関数を確認する)では、RMS半径の改善と同時に通過本数、歪曲率、最小コバ厚を照合する。独立したOptiland環境で波長ごとに照合し、アプリからの依存は増やさない。

[評価・制約を組み合わせたときの検査](requirement-validation.md#制約を組み合わせたときの検査)では、KKT-SQPとAL-GNで自動微分が使える行を維持する。LikeC4の `requirementPath` から `optimizerWorkflow` で採択時の再計算をたどれる。分岐や測定値を要する評価は専用の条件で確認する。

[Optiland CUDAとの共通試験](native-validation.md#optiland-cudaとの共通試験)では、実像高8点、3波長と実絞りをそろえ、Adamの各回で通過本数、RMS、勾配、曲率を比較する。標準の角度指定と六角配置を使う試験は計時を分ける。

[最適化の基準モデルと照合手順](optimization-benchmarks.md)では、クックとダブルガウスを使う。50 mm・F1.7を必須とする公開例は6枚が硝材名指定、5枚が交換対象。S6の開口半径は初期値4.493298 mmでV。S1〜S9には変数の上下限を設けず、S10・S11の範囲を維持する。公開例で2方式の採択を確認し、従来の上下限を使う別の試験で未達理由の表示を確認する。数値媒質のF2と旧F2.8・F4.6の結果は別に記録する。最適化の評価値と「評価・制約」の合計は、初期評価と採択時に同じ測定値から集計し、適用後に再計算して照合する。

単一構成の輪帯・格子スポットでは、[面形状と計算条件](../../src/analysis/surface-spot.mjs)で追跡方法を決める。無限遠・像高指定の同軸系で円形の絞りが1つの場合は、従来面と自由曲面に同じ[実光線と前進モードの微分](../../rust-shared/surface_v1/requirement.rs)を使う。像高と絞り上の位置を保ちながら光線を微分する。一次量の微分には変数の上下限を考慮した差分を使う。別の条件で従来の球面計算を使う場合は、[スポット計算](../../rust-wasm/src/optimizer_spot.rs)と[自動微分](../../rust-wasm/src/spot_jacobian.rs)が対になる。

Web は Rust-WASM と Web Worker を使う。Desktop は[視野・波長別の要求](../../src/desktop/ipc/surface-spots.ts)を光線4,096本以下なら最大24件、大きい束なら最大8件ずつまとめ、[Native Rust と Rayon](../../src-tauri/src/commands/spot_kernel.rs)で並列に計算する。各要求の光線の順序は保ち、入力順で評価値、微分値、照準エラーを返す。実際に処理したスレッドの数を記録する。停止後の応答を新しい設計へ適用しない。

- [ヤコビ行列の組み立て](../../optimization/spot-jacobian.ts) で、重み付けた通常の残差・制約の全行と比較する。許容差は各行で `1e-5 + 1e-7 × |残差|`。条件不一致、非有限値、特異な主光線解、未対応変数では数値微分へ戻す。
- 自動微分ではその点の透過光線集合を固定し、像高を保つ主光線と絞り通過条件の変化を含める。既存の追跡で最善の入射位置が採用され、絞り目標からのずれが1 µmを超える光線があれば、その視野・波長の行のみ、通常と同じ上下限を守る差分で再評価する。画面には全行が自動・併用・全行が数値の行列回数と、自動微分の試行中に使った各方式の行数を表示する。開口境界をまたぐ候補は再追跡して採否を決める。採択後は自動微分で全列を再構築する。更新の履歴と結果が数値微分と異なる場合がある。
- `cargo test --locked --manifest-path rust-wasm/Cargo.toml --lib spot_jacobian` で再照準した中心差分と比較する。Cooke Tripletの8視野・3波長、14変数、4量の合計1,344点。WebとDesktopでは採択、実際の使用回数、再評価、画面更新も検査する。Webでは［自動微分を使う］を外した数値微分の経路も試す。Desktop検証では、最初の有界候補から固定した[24条件の入射データ](../../diagnostics/ci/cooke-spot-frames.json)をWASMとNative Rustに渡し、透過数と照準未達数の完全一致、他の要素の差が `1e-7 + 1e-9 × |WASM値|` 以下であることを検査する。最適化の採択履歴は処理系で異なり得るので、固定入力による照合と、確定形状を再評価した結果の一致を分けて扱う。

## 08から始める自動検証と配布

LikeC4の「08・09｜検証と公開の自動化」（`automationFlow`）は、変更を検査する経路と、合格した成果物の公開先を示す。導入済みの手順は `ciToday`、今後の順番と完了条件は [01｜今後の開発優先順位](implementation-status.md) と `priorities` を参照する。Web・Desktop・CLI・MCPは `yassan8/co-opt` で管理する。

| 順 | 担当 | 完了の目安 |
| --- | --- | --- |
| 1 | 08 検証 | 導入済み。新規の型エラー、MTF 3,616値、波面RMS 4条件、統合28件、連続計算と干渉計など15件を検査する。 |
| 2 | 09 公開 | 導入済み。mainの必須チェックで失敗・未実行の検査を検出し、合格したWebビルドを再利用する。 |
| 3 | 07 CLI・MCP | 導入済み。保存した設計を共通APIで処理し、CLIとMCPの結果を照合する。 |
| 4 | 06 Desktop | 導入済み。Windows x64とMac（Apple Silicon）の実行ファイルを作り、両OSでWebViewとRustの計算を検証する。 |
| 5 | 05 Web | 導入済み。ヘルプから[ダウンロード](https://yassan8.github.io/co-opt/download/?lang=ja)へ進み、対応OS・利用方法・安定版の配布物を確認する。 |
| 6 | 09 配布 | 導入済み。手動実行で配布物を検査し、正式な版タグでGitHub Releasesへ自動配布する。 |

通常の開発でリリース用タグを自動発行しない。公開リポジトリの標準ランナーと手元のツールを使い、有料の署名・公証や外部AI契約は検証の前提にしない。個別の案件ファイルは公開テストに入れない。

### 08 で外部の光学ソフトと照合する

[公開4モデルの比較手順](../../diagnostics/cross-tool/README.md)に従う。通常の CI では `npm run verify:cross-tool` で、co-opt の光線追跡とFFTを独立した Optiland 0.6.3 の固定値と比較する。処方・屈折率・主波長・像面・基準を固定する。保存モデルやUIの回帰試験も継続する。

評価・制約については[入力条件と再現方法](requirement-validation.md)を参照する。LikeC4の「スマホとPCで設計する」の共通評価、または「GitHub Actionsとローカルの開発ツール」の数値回帰から「評価・制約と外部ソフトの照合」に進める。

精度検証と版更新時は `--full` を使い、別のPython環境でOptilandを再計算する。OpTaliXはローカルの比較マクロで追加できる。同条件の量だけ3者で判定し、瞳格子・基準の異なる回折量は参考欄に分ける。アプリと配布物には外部ソフトやライセンスを含めない。

## 機能追加・修正を各入口へ反映する仕組み

### 現状

[CI](../../.github/workflows/ci.yml) は `codex/**`・`main` へのpush、main宛てのPR、マージキュー、手動実行、`v` で始まるタグへのpushで起動する。[08の回帰試験](../../diagnostics/ci/README.md)、Rust、ガラス、実ブラウザー、構成・契約検査を実行し、`Co-opt verification` に集約する。構成図は `npm --prefix tools/development run check` で生成した後に `npm run verify:diagrams` で全ビューの表題と描画をオフラインで確認する。失敗、キャンセル、必須ジョブのスキップをすべて不合格として扱う。

[Desktop](../../.github/workflows/desktop.yml) はWindows x64のNSISインストーラーとMac arm64のアプリZIPを作る。Webと同じ実行で生成したWASM、JS、パッケージ定義のSHA-256を照合する。Desktopは専用のルートパスを使い、表と圧縮用のライブラリも同梱する。外部通信を遮断したブラウザーでも保存モデルを検証し、Desktopからの外部HTTP要求を検出する。Macはアドホック署名のみ。Windowsの証明書署名とAppleのDeveloper ID署名・公証は保留。

手元では `npm run build:desktop-ui` のあとに `npm run verify:desktop`。テスト専用の実行ファイルから製品と同じ画面とIPC登録を読み込み、非表示のWebView内で保存モデルのMTF 96値と波面RMS 4条件を検証する。別途、10 µm間隔の2点像をRustに直接渡し、0、25、50 lp/mmの2方向のMTFを理論値と照合する。同じRustカーネルでスポット値と微分も比較する。さらに24の解析について数値応答を確認する。各機能の物理精度は個別に評価する。

[Pages](../../.github/workflows/pages.yml) は合格したmainへのpushからのみ呼び出す。同じ実行で検査した `dist/` をそのまま渡す。mainの先頭が変わっていたら公開を中止する。公開後はWeb本体とダウンロード画面のHTML、WASMのSHA-256を実際の配信URLで再確認する。公開後の照合失敗は通知され、復旧は前の正常な変更を基に再検証する。

[配布画面](https://yassan8.github.io/co-opt/download/?lang=ja) は編集画面と独立したページ。GitHub Releasesの最新安定版に、Windows x64とMac arm64のDesktopおよびCLI・MCP、SHA-256一覧がそろっている場合だけ、選択したOS用のダウンロード先を表示する。未公開・情報の欠落・取得失敗時はWeb版とソースからの実行手順を案内する。設計データをGitHubに送る処理はない。

### 09 配布の条件

| きっかけ | 合格後の処理 |
| --- | --- |
| 開発ブランチ・PR・マージキュー | WebとDesktopを検査し、各OSでNode.js同梱のZIPを展開してCLI・MCPを試験する。 |
| mainへのpush | 検証済みのWebをPagesへ配信する。正式版のタグは作成しない。 |
| CIの手動実行 | Desktop 2点、CLI・MCP 2点、SHA256SUMS.txtを1日だけ保存する。Webの更新もリリースの作成も行わない。 |
| 正式な版タグのpush | 同じコミットのmain CIが合格済みで、タグと製品バージョンが一致する場合に限り、GitHub Releasesの下書きへ添付する。全ファイルとタグを再照合してから公開する。 |

[配布手順と障害時の確認](../distribution.md)に沿い、手動検証と正式版の指定を分ける。公式のMac配布対象はApple Siliconのみ。認証用の秘密鍵やAIのAPIキーは不要。

Web版の更新通知は親タブだけに表示する。［OK］で配信ファイルを再取得し、現在の設計と最適化の入力をタブ内に保存できた場合に再読み込みする。起動時に旧ビルドの評価値・解析結果・同期メッセージを破棄し、設計と設定を再利用する。［ヘルプ］→［更新を確認…］から同じ版でも再実行できる。［ファイル］→［キャッシュを消去］は作業データを含む初期化で、更新には使わない。回帰試験は [app-update.spec.ts](../../tests/app-update.spec.ts)。

[mainの保護ルール](https://github.com/yassan8/co-opt/rules/29418354) に設定した必須ステータスはGitHub Actionsの `Co-opt verification`。通常は `codex/...` の変更をpushし、検査完了後、同じコミットを早送りするかPRで統合する。Web・Desktop・CLI・MCPの数値を固定モデルの同じ基準で照合する。

[共通の操作登録表](../../src/analysis/operation-schema.mjs) からWebの例、日本語名、CLIのヘルプ、MCPの公開名と入力形式を取り出す。[共通API](../../src/analysis/saved-design.mjs) は `inspect`、`calculate`、`wavefront-rms`、`mtf` に対応。追加するときは計算処理と数値試験を実装し、登録表に記載する。MCPの通信を使った検証も `npm run verify:local-api` で実行できる。

[ローカルの操作定義](../../tools/local/operations.mjs) は保存設計APIに加えて、一覧、解析、最適化、複数ステップを登録する。ブラウザーを使う3操作では、`tools/local/workspace.mjs` が使い捨てのオフライン環境でWebと同じ `window.coopt.run` を呼ぶ。CLI・MCPのZIPにNode.jsと画面を同梱する。Edge、ChromeまたはPlaywright ChromiumはPC側で用意する。ネイティブのTauri IPCはDesktopから検証する。

解析の追加は `src/app/analysis-menu.ts` でIDを登録すると、カタログ、CLI、MCPの選択肢と全解析の試験に反映される。画面で計算を開始するときに `trackAnalysisRun`、数値が確定したら `recordAnalysisResult` を使う。ブラウザーを介さず使える計算器の追加は `src/analysis/calculator-schema.mjs` に入力と呼び出し先を登録する。数値検証には `tests/workspace-commands.test.mjs` と `diagnostics/ci/workspace-cases.mjs` に検証データと判定基準を追加する。

### ローカルで導入した検査

[tools/development](../../tools/development/) はアプリの依存関係と分けた開発用の環境。Node.js 24、Rust・Cargo、リポジトリ直下のTypeScript・tsxを使用する。初回のみアプリの依存関係が未導入なら直下で `npm ci`、続いて `npm ci --prefix tools/development --ignore-scripts --no-audit --no-fund` を実行する。通常の検査はリポジトリ直下で次の1行を使う。

```powershell
npm --prefix tools/development run check
```

| 個別実行時の末尾 | 入力と確認内容 |
| --- | --- |
| `-- architecture` | LikeC4で `documentation/architecture` の構文と参照を検証し、オフライン閲覧用のHTMLを生成。 |
| `-- workflows` | 必須ジョブの登録漏れやPagesの直接起動、検査済み成果物の取り違えを確認。 |
| `-- contracts` | Tauriの `optics.rs` から波面RMSの入出力を抽出し、SchemarsでJSON Schema、json-schema-to-typescriptで型を生成。ネイティブ項目名が `src/shared/contracts/optics.ts` にあるかを検査。 |
| `-- console` | 実装の `catalog()` で操作名と日本語名の対応、代表コマンドと計算器の登録を検査し、一覧と保存設計の操作スキーマをJSONで保存。 |

生成したファイルは `tools/development/generated/` に置き、Git管理から除外する。Nxはローカルで毎回実行し、Nx Cloudは使わない。これらの検査は型の完全一致、単位、光学性能の一致、全コマンドの実行、アプリへの自動組み込みまでは確認しない。Webには独自の任意項目があり、ネイティブのnullとTypeScriptの省略可能な値には差がある。

[追加のワークフロー](../../.github/workflows/development.yml)は、CIの呼び出しと手動実行で同じ検査を行う設定。配布処理は含めない。

### 次に導入する仕組み

| 変更したもの | 自動化する処理 | 開発者・Codexが確認すること |
| --- | --- | --- |
| 光学計算式 | 共通RustコードからWASMとネイティブ版を再ビルドし、各入口で同じ保存モデルを計算 | 基準値とのずれ、適用条件、計算方法の妥当性 |
| 解析機能・API項目 | Rustの型からJSON SchemaとTypeScript型を生成。登録表にある公開先に合わせてCLIヘルプ・MCPツール定義・仕様表を作る | 新しい計算と専用表示の実装、公開する操作、単位、既定値、旧モデルとの互換性 |
| 画面・個別操作 | 依存する製品を再ビルドし、実際の操作をテスト | 表示と操作の意味。共通画面ならWeb・Desktopの両方を確認 |

例として、波面RMSの出力に有効瞳点の割合を追加する場合、分母とゼロ件時の扱いを共通計算側で定める。各入口で項目名、単位、分母、値を照合する。旧モデルでも実行し、未対応の入口や空の結果があればPRに返す。新しい操作をMCPに公開するかは登録表で明示する。

P2で契約と検証の対象を拡大する際は、次の順に進める。

1. **まず波面RMSで全件検証を通す。** CLI・MCPは同じリポジトリで検証する。Rustの型と操作の登録表を正本にして、ローカルとGitHub Actionsで同じ生成・検証コマンドを使う。生成済みファイルの差分、未登録の操作、単位の不一致を検出する。
2. **実行結果で反映を確認する。** 公開可能な基準モデルで、Web・Desktop・CLI・MCPの各対象から同じ条件で実行する。入口間の一致と、事前に決めた独立の基準値・許容差の両方を確認する。案件固有の設計はローカルで照合する。テスト未実行も集約判定に残し、合格した版の配布物を作る。
3. **ビルド時間が課題になったら対象を絞る。** Gitの差分と、Cargo・npmの依存関係から利用側をたどる。WASM生成やIPCなどパッケージ外の依存も登録する。共通部分、影響不明、配布前は全入口を検証する。

依存関係を管理する範囲が広がった段階で、[Nx affected](https://nx.dev/docs/features/ci-features/affected)による検証対象の絞り込みを判断する。

## 単一リポジトリの配置

Codexでは、以下の担当番号とフォルダを入口に変更範囲を決める。配置先候補は対象の移行を開始する時点で作る。

| 担当 | 現行の入口 | 移行後の配置候補 |
| --- | --- | --- |
| 01 開発方針 | `README.md`、`AGENTS.md`、`documentation/architecture/` | この配置を使用 |
| 02 光学計算 | `raytracing/`、`evaluation/`、`analysis/`、`src/shared/contracts/` | `crates/co-opt-core/`、`packages/optics-contract/` |
| 03 CPU | `rust-shared/`、`rust-wasm/src/`、`src-tauri/src/commands/` | `crates/co-opt-core/` 内のCPU実装 |
| 04 GPU | `crates/co-opt-gpu/` のFP64複素FFT | 光線束・Metal・WebGPU |
| 05 Web | `src/commands/`、`src/app/`、`main.ts`、`vite.config.ts`、`rust-wasm/` | `apps/web/`、`crates/co-opt-wasm/` |
| 06 Desktop | `src/desktop/`、`src-tauri/` | `apps/desktop/` |
| 07 MCP・CLI | `tools/cli/`、`tools/mcp/`、`tools/local/` | `src/analysis/` と操作定義を共有 |
| 08 テスト | `tests/`、`diagnostics/`、`Examples/` | 既存位置を使い、公開可能な照合ケースを追加 |
| 09 公開 | `.github/workflows/`、`scripts/release/`、`src/distribution/` | 配布名と受入条件を共通化し、Pagesと版タグの公開経路を個別に検証 |

### 移行順

1. **01** リポジトリの入口とLikeC4を同じ変更で更新し、作業番号からコードを見つけられるようにする。
2. **02・07・08** 波面RMSとMTFの契約を決め、CLI、MCP、既存のWebまたはDesktopの結果を保存モデルで照合する。Z 28–400mmはモデルと波長・像高・周波数・サンプリングを固定し、保存済み曲線を基準にする。
3. **03・05・06** 照合が通った処理を共通Rustコードに移す。ディレクトリを移動する変更ごとに、Vite、Tauri、診断、Actionsのパスを更新してビルドする。
4. **04・08・09** GPU候補を同じモデル・条件でFP64基準と比較し、数値差、有効光線数、初回と反復の時間を記録する。Windows・Mac・Webの配布は環境ごとに確認する。

## LikeC4

[モデルソース](co-opt.c4)をVS CodeのLikeC4プレビューで開くか、リポジトリ直下で実行します。

「01｜開発方針」から「00｜運用・Codexへの依頼先」と「コマンドと実行方法の選び方」を参照できます。「変更の自動反映案」を開くと、変更別の流れを確認できます。「定義から自動生成」「対象の入口を再構築」「反映漏れ・数値差を検査」からそれぞれの詳細図に移動できます。

```powershell
npm --prefix tools/development run check -- architecture
node tools/development/node_modules/likec4/bin/likec4.mjs start documentation/architecture --listen 127.0.0.1 --port 5194
```
