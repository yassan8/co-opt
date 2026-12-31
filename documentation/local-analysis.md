# 保存設計の解析を自動化する

保存したco-optのJSONを `inspect` で確認してから、同じ設計と条件を使って計算する。CLIとMCPサーバーはPC上で動作する。CLIにAIの契約は不要。MCPでは接続するクライアントの利用条件を確認し、モデル名や計算結果を共有してよい範囲のフォルダーを選ぶ。

| 操作 | CLI | MCP |
| --- | --- | --- |
| 構成、面数、視野数、波長、入射瞳径、参照球の確認 | `inspect` | `coopt_inspect_design` |
| [自由曲面と瞳の評価・設計感度](architecture/surface-pupil-ad.md) | `surface` | `coopt_surface` |
| [co-filmと選択面の積層・基板を交換](architecture/physical-optics.md#co-film) | `export-coating` / `apply-coating` | ファイル生成はCLIのみ |
| [co-lightの鏡筒・遮光板による迷光比較](architecture/co-light.md) | `surface` の `lightTrace` | `coopt_surface` |
| [多層膜・偏光・回折・投光の光線追跡、膜厚の調整](architecture/physical-optics.md) | `surface` | `coopt_surface` |
| 主光線基準のスポットRMS半径（µm） | `spot-rms` | `coopt_spot_rms` |
| 波面RMSと有効サンプル数 | `wavefront-rms` | `coopt_wavefront_rms` |
| 像高別のサジタル・タンジェンシャルMTF | `mtf` | `coopt_mtf` |
| 入力仕様、コマンド、解析ID一覧 | `catalog` | `coopt_catalog` |
| 19種類の計算器に直接入力 | `calculate` | `coopt_calculate` |
| 保存した設計から24種類の解析 | `analyze` | `coopt_analyze` |
| 保存した変数と要件で最適化 | `optimize` | `coopt_optimize` |
| 編集や評価、解析を連続実行 | `workflow` | `coopt_workflow` |

自由曲面 v1 はこのソース版で追加した機能。配布済みのツールで使う前に `catalog` またはMCPの操作一覧で対応を確認する。既存の `analyze` のスポット・OPDと `optimize` では、`surfaceV1` を明示して同じ計算を呼び出せる。[通常のスポット・収差・結像](architecture/surface-pupil-ad.md#特殊面を含む通常の解析)は、追加の指定がなくても保存したXYやNURBS等の実面を追跡する。色収差マップでピークが表示範囲の端にある場合は、有効な数値とともに `warnings` を返す。

## 配布ZIPから試す

[ダウンロード画面](https://yassan8.github.io/co-opt/download/?lang=ja)に安定版がある場合は、Windows x64またはMac（Apple Silicon）の「CLI・MCPサーバー」を選ぶ。SHA-256を照合してZIP全体を展開し、ターミナルで `co-opt-cli-mcp` フォルダーに移動する。Node.js 24は同梱。別途のNode.js、npm、Webサーバー、AI契約は不要。未公開の場合は次のソース版を使用する。

```powershell
.\co-opt.cmd catalog
.\co-opt.cmd inspect --model examples/model.json
.\co-opt.cmd calculate --model examples/model.json --conditions examples/paraxial.json --out paraxial.csv
.\co-opt.cmd wavefront-rms --model examples/model.json --conditions examples/wavefront.json --out wave.csv
.\co-opt.cmd mtf --model examples/model.json --conditions examples/conditions.json --out mtf.json
```

Macは各行の先頭の `.\co-opt.cmd` を `./co-opt` に変更する。この例は同梱の公開モデル用である。自分の設計では必ず `inspect` の出力を確認し、条件を合わせる。

MCPで使う場合は `codex.example.toml` を参照し、同梱の実行ファイル、サーバー、読み取り対象のフォルダーの絶対パスを自分の環境に合わせる。既存の設定は自動変更しない。

## CLIでSLSQPをRustから直接実行する

v0.1.12から、 `optimize --engine native --direct-slsqp` はブラウザを起動しない。Node.js が保存形式を検査し、処方と要件を一度だけローカルの `co-opt-engine` に渡す。Rust が実光線、近軸量、歪曲、波面の計算、差分、直線探索、制約境界の再評価を担当する。反復中にブラウザやWASMを呼び出さない。未対応の条件はエラーで終了する。従来の経路は `--direct-slsqp` を省いて利用できる。

v0.1.13から[Desktopと直接実行のエンジンを共用](architecture/slsqp.md)している。Macの波面差分は自動選択で、小さな計算はCPUで処理する。対象となる大きな計算では最初にCPUで所要時間を測る。Metalの初回を除き、同じ規模の差分処理がCPUより5%以上遅ければ残りはCPUで計算する。比較には環境変数 `COOPT_SLSQP_METAL=0`（倍精度CPU）と `COOPT_SLSQP_METAL=1`（サイズと精度の条件を満たす範囲でMetalを優先）を使う。CUDAの指定は不要。

`execution.derivatives` に差分の一括処理回数 `probeBatches`、同時評価点数の最大値 `maxProbes`、実際に使ったMetal光線数 `metalRays`、最大同時処理視野数（差分点を含む）`maxMetalGroup`、CPU再計算視野数 `fallbackFields`、境界の再評価回数 `boundaryChecks` と切り替え理由 `metalPolicy` を記録する。従来の `gpuCompiled` はWindows向けCUDAのビルド情報。

Apple Silicon搭載MacとWindows x64の配布キットに、テスト用に作った単レンズとその最適化条件を同梱している。Macでは次の2行を実行する。Windowsでは先頭の `./co-opt` を `.\co-opt.cmd` に置き換える。

```sh
./co-opt inspect --model examples/direct-singlet.json
./co-opt optimize --engine native --direct-slsqp --threads 2 --model examples/direct-singlet.json --conditions examples/direct-slsqp.json --out direct.json
```

この例は波長587.6 nm、半画角0°と4°の単レンズで、絞り半径を変数にする。実入射瞳径（mm）と最大半画角（度）の積の目標は28。視野2の波面RMSを32格子で評価する。両OSの配布試験では積の誤差を0.00001未満とし、入力ファイルの保存内容が変わらないことを確かめる。

ソースから使う場合のビルドと動作確認は次の通り。

```sh
cargo build --locked --release --manifest-path src-tauri/Cargo.toml -p co-opt-engine
node --import tsx diagnostics/direct-slsqp.mjs
node --import tsx tools/cli/main.mjs optimize --engine native --direct-slsqp --threads 3 \
  --model design.json --conditions '{"configurationId":1,"method":"slsqp","grid":32,"maxIterations":5,"inequalityConstraints":true,"includeModel":true}'
```

- 対応範囲は、単一構成・単一波長、無限遠、Y方向の非負の半画角、数値屈折率と空気、球面・平面、円形開口、実絞り1面、実射出瞳基準。各面の識別子と、構成内外で整合した光源・画角・要件表が必要。変数は曲率半径、厚さ・間隔、開口半径。各変数に `mode="V"`、正の `scale` と有限の上下限を設定する。
- 対応する要件は `REAY`、`ENPD_REAL`、`HFOV`、先行行の四則演算 `REQMATH`、`EFL`、`TSL`、`THIC` と要素・空気の最小縁厚、最大画角の `DIST_AT`、`OPD_RMS_WAVES`。有効な目的行は等号、制約行は不等号とする。波面は32以上の対応格子でピストンと傾きのみ除去する。毎回算出した近軸瞳を波面格子に使い、実入射瞳径は実光線で個別に評価する。
- 出力はJSONのみ。`session.runtime` が `native-rust`、`session.browser` が `null` になる。差分計算点は採用しない。最良の実行可能点を最終再評価し、条件を満たす点がなければ入力を保ったままエラーを返す。最適化後は必要な分解能で性能を再確認する。


## 25視野の波面検算と鏡映対称性

`wavefront-rms` は複数の条件を配列で受け、対応する視野をRustで一括計算する。CPUでは `--threads` を上限に並列処理する。Native CPUは同軸の球面・平面系で、実際の入射位置と方向がYZ面に対して鏡映一致する光線に限り、追跡結果を再利用する。瞳格子の全サンプルで参照球補正と集計を行う。比較時には環境変数 `COOPT_OPD_MIRROR_X=0` で再利用を無効化できる。配布試験で同梱トリプレットの25視野すべてについて、通過数と参照球半径の一致、波面RMS差が10⁻¹²波未満であることを確認する。

## Windows x64とApple Silicon搭載Macで並列計算する

両OSともZIPを丸ごと展開し、同梱の25視野トリプレットで試せる。`--engine native` は両OSでCPUを使用する。Windows版はさらに `--engine cuda` はCubeCL、`--engine cuda-oxide` はCUDA Rustで対応する光線を追跡する。未指定時は従来のWASMを使う。以下のGPU用コマンドをMacで実行する場合は `--engine native` に変更する。

```powershell
.\co-opt.cmd inspect --model examples/native-triplet.json
.\co-opt.cmd wavefront-rms --model examples/native-triplet.json --conditions examples/native-wavefront.json --engine native --threads 8 --out wave-cpu.json
.\co-opt.cmd spot-rms --model examples/native-triplet.json --conditions examples/native-spot.json --engine cuda-oxide --threads 8 --out spots.csv
.\co-opt.cmd optimize --model examples/native-triplet.json --conditions examples/native-optimize.json --engine cuda --threads 8 --out opt-gpu.json
```

JSONの `execution` にRayonの実参加数、採用したGPU光線数、CPUに戻った理由を出す。このオプションはCLIで指定する。Desktopでは設定と最適化から選択できる。[適用範囲・比較手順・出力項目](architecture/cli-native.md)を参照。

## ソースから試す

Node.js 24を使用する。ターミナルでリポジトリ直下に移動し、初回に `npm ci` で依存関係を準備する。次の例は公開テストモデルを使用する。MTFの全条件の計算には数分かかる。

```powershell
$example = 'tests/fixtures/mtf-comparison'
node --import tsx tools/cli/main.mjs inspect --model "$example/model.json"
node --import tsx tools/cli/main.mjs wavefront-rms --model "$example/model.json" --conditions "$example/wavefront.json" --out wavefront.csv
node --import tsx tools/cli/main.mjs mtf --model "$example/model.json" --conditions "$example/conditions.json" --out mtf.json
```

`--conditions` にはファイル名かJSONを指定する。PowerShellから `.cmd` に直接JSONを渡すと引用符が消えることがあるため、Windowsの例では同梱のUTF-8の条件ファイルを使う。`--out` を省略すると標準出力へ書き出す。`--format csv` でCSVを選べる。結果ファイルの拡張子は `.json` か `.csv`。成功時は終了コード0、失敗時は1。既存ファイルの上書きは行わない。入力の識別にはJSONファイルのSHA-256を使う。計算条件やスペクトル、診断を保存するときはJSONを残す。

## 像側アフォーカルを指定する

[2倍望遠鏡](../Examples/Afocal%20Telescope.json)を例に、まず保存条件を確認する。次に視野2（2°）で像側空間の回折MTFを計算する。次のコマンドはPowerShell 7.3以降で実行できる。

```powershell
$model = 'Examples/Afocal Telescope.json'
node --import tsx tools/cli/main.mjs inspect --model $model
node --import tsx tools/cli/main.mjs wavefront-rms --model $model --conditions '[{"field":2,"wavelengthNm":550,"gridSize":33}]' --format csv
node --import tsx tools/cli/main.mjs calculate --model $model --conditions '{"name":"angular-mtf","parameters":{"objectIndex":1,"wavelengths":[0.45,0.55,0.65],"weights":[1,2,1],"gridSize":128,"frequenciesCyclesPerMrad":[0,1,2,4,8]}}'
```

- `wavefront-rms` は構成の `imageSpace: "afocal"` に従い、各視野の基準主光線に垂直な平面を使う。明示指定は `referenceMode: "afocal-image-space"`。位置は `afocalReferencePlane: "exit-pupil"` または `"image-plane"`。CSVには原点、法線、基準波長を含む。
- `calculate` とMCPの `coopt_calculate` は同じ条件を使う。視野の `objectIndex` は0始まり、波長はµm。角度PSFは名前を `angular-psf` に変え、周波数を省く。JSONの `pixelSizeMrad` は1画素当たりの角度。角度MTFは `method` に `diffraction` または `geometric` を指定する。収束度は `defocusDiopters`（D、正が収束）。[基準の定義と検算](architecture/afocal.md)。

## 開口による遮蔽を考慮してスポットと波面を求める

`surface` の `pupilRule.boundary` に `transmitted` を指定する。次は推定モデルの広角、視野1、587.5618 nm、入射面 Z = −10 mm、8リング・36方位、像面固定。スポットは主光線基準。波面は検出面でピストンのみを除く。構成・視野・波長などは `inspect` で確認してから指定する。

```powershell
$file = 'Examples/WO2023090050A1_NIKKOR_Z_28-400mm_f4-8_VR_Estimated.json'
node --import tsx tools/cli/main.mjs inspect --model $file
$conditions = '{"op":"traceWithJacobian","configurationId":"1","fieldNumber":1,"wavelengthNm":587.5618000000001,"originZMm":-10,"spotReference":"chief","includeReference":true,"gradient":{"mode":"valueOnly"},"returnRays":false,"pupilRule":{"boundary":"transmitted","rings":8,"spokes":36,"radialScan":16,"domain":"entrance","radialVariable":"squaredRadius","innerRatio":0,"phaseRad":0},"wavefront":{"reference":{"kind":"detector"},"sign":"rayMinusChief","remove":["piston"]}}'
node --import tsx tools/cli/main.mjs surface --model $file --conditions $conditions
node --import tsx tools/cli/main.mjs surface --model $file --conditions $conditions --format csv
```

JSONに `result.pupilBoundary` として通過面積率、各方位の通過区間、制限面、探索数を含む。CSVは主な評価値と感度の表。MCPの `coopt_surface` では、許可した `--root` 内の設計ファイルの絶対パスを `path` に、同じ条件オブジェクトを `conditions` に渡す。設計JSONに設定を保存した場合は、明示しなかった条件を保存値から補う。[軸外の中心合わせ、使用範囲と数値比較](architecture/surface-v1/transmitted-pupil.md)を参照。

## 設計からPSFを求める

通常の `analyze`、`optimize`、`workflow` は、PC上のEdge、Chrome、またはPlaywright Chromiumを画面を出さずに使う。ソース版では先に `npm run build:desktop-ui` を実行する。ZIPにはオフライン用画面を同梱する。サーバーの起動やブラウザーの自動ダウンロードは行わない。`analyze` のスポット・OPDと `optimize` に直接 `surfaceV1` を指定した場合は、保存設計APIを呼び出す。その他の操作はブラウザー不要。Windowsで計算方式を指定した場合は同梱のRustプロセスも使用する。MCPの接続先で一部の操作しか見えないときは、起動したサーバーの版と `tools/list` を確認する。

```powershell
.\co-opt.cmd catalog --conditions examples/psf-input.json
.\co-opt.cmd analyze --model examples/model.json --conditions examples/psf.json --out metrics.csv
.\co-opt.cmd analyze --model examples/model.json --conditions examples/multi-field-psf.json
```

`analyze` は初期設定で要約を返す。大きな表や画像には `omitted` を付ける。`detail` を `full` とすると全データを取得できる。`pick` は要約前の結果からJSON Pointerで値を選ぶ。単一視野PSFでは `/responses/0/result/psf` が強度配列、`/responses/0/result/pixelSizeUm` が像面の画素ピッチ（µm）。多視野PSFの各点は `responses` に並ぶ。計算できない点の `field-psf-error` も確認する。32点は動作確認用で、解析の収束は格子を増やして確認する。

`calculate` は数値計算器を直接呼ぶ。例えば `{"name":"spot","parameters":{"rayCount":257,"wavelengthMode":"primary"}}`。面番号と物点番号は0始まり、波長はµm。`calculate` の `psf` は波面配列と瞳マスクを、`mtf` はPSF配列と画素ピッチを入力する。入力項目は `catalog --conditions examples/psf-input.json` で確認できる。既存の `wavefront-rms` と `mtf` は引き続きnmで波長を指定する。

### このPCで使った計算方式を調べる

`analyze` と `optimize` で `pick` を省くと `result.execution` に[画面と共通の計算記録](architecture/execution-ui.md)が入る。条件ファイルを `{"name":"psf","pick":"/execution"}` とすれば `analyze` で計算記録だけを取得できる。`workflow` の通常の出力では該当する行の `results[i].data.execution` を見る。ローカルブラウザーの処理はWeb版と同じ方式で動く。Tauriのネイティブ計算を確認するときはDesktopで実行する。数値計算器を直接呼ぶ `calculate` などは画面の記録の対象外。

## 最適化と複数の操作

[離散変数グループ](discrete-groups.md)では `workflow` の `discrete-groups` で市販レンズの表を登録・生成し、`optimize` の `discrete` で同時交換数と再最適化を設定できる。

```powershell
.\co-opt.cmd optimize --model "Cooke Triplet Start.json" --conditions examples/kkt-sqp.json --out cooke-run.json
```

同梱の `examples/kkt-sqp.json` は格子32、自動微分併用、最大10反復、最適化後の設計を出力する設定。上の例では手元の設計に保存した変数、連動、制約、評価項目を使う。`result.responses` の `optimize` に評価値、反復数、演算の実績を返す。`includeModel` を有効にした場合は `optimizedModel` に変更後の設計を含める。入力ファイルはそのまま残る。

ガラスを V にした処方では、`optimize` と `coopt_optimize` の条件に `rankGlass` を指定できる。以下は最終の硝材・曲率探索で、各面の交換候補を学習順位の上位5件から試す例。

```json
{"method":"kkt-sqp","grid":32,"maxIterations":10,"autoDiff":true,"inequalityConstraints":true,"rankGlass":true,"includeModel":true}
```

`false` で全候補を使う。省略時は設計の設定を維持し、未設定なら全候補を使う。SQP・AL系の単一構成の球面で利用できる。固定形状の探索は変えない。接合相手と同じ屈折率になる候補も調べる。自動開口では、接合面の屈折率差の符号、急傾斜の球面、上位候補の屈折率が近い場合を考慮して検査対象を補う。開口更新で暫定の改善が全て失われたときは残りの候補まで調べる。同じ開始設計と保存条件で全候補の結果も照合する。[候補の順位と採択の詳細](architecture/glass-vector-study.md)

`workflow` は1回の呼び出しの中で同じ設計を続けて操作する。操作例は[Webコマンド](web-commands.md)を参照。次のJSONを条件ファイルとして渡す。

```json
{"steps":[
  {"op":"configure","id":1},
  {"op":"operand","name":"EFL","parameters":{"param3":"Y"}},
  {"op":"analyze","name":"spot-diagram","pick":"/responses/0/result/series/0/rmsUm"}
]}
```

画面上の選択肢は `view` と `controls` で調べ、`options` に `target` と `value` を渡す。ファイルを扱うステップには内容を渡す。入力JSONで外部の保存先やブラウザー起動オプションを指定することはできない。呼び出しごとに新規の作業環境を用意し、終了時に閉じる。既定の制限時間は180秒、`timeoutMs` の上限は1800000。各画面の計算パスはWeb版と同じ。デスクトップ固有のネイティブ計算やOSのダイアログを呼ぶ操作には対応しない。

大きな配列はJSON内の `__cooptBinary`、`dtype`、`shape`、`base64` で型と次元を保持する。新操作のCSVは `pointer,value` の2列で、配列も行・列の順に展開する。設計確認、波面RMS、MTFでは従来の表形式を維持する。

## 条件と単位

- 設計ファイルは50 MiBまでの通常のJSONファイル。編集中の変更は保存してから読み直す。Webでは[コンソール](web-commands.md)から編集中の設計を指定できる。
- 波面の [条件例](../tests/fixtures/mtf-comparison/wavefront.json) は1始まりの `field`、nm単位の `wavelengthNm`、格子辺長 `gridSize` を指定する。格子の範囲は17～2049、省略時は1025。最大24条件。構成IDを省くと保存されたアクティブ構成を使う。保存像面を使用し、再合焦しない。
- `exit-pupil` と `image-sphere` は生のOPDのRMS。`optalix-direct` は有効点の平均を除いたRMS。参照球半径は保存値または指定した `referenceSphereRadiusMm` を使い、不明なら計算を止める。波長別に異なる半径を推定で補わない。結像モードで基準を省略した場合、有効な保存・指定半径があれば `optalix-direct`、それ以外は `exit-pupil` になる。
- [MTF条件例](../tests/fixtures/mtf-comparison/conditions.json) の焦点距離と像高はmm、周波数はlp/mm、単色波長はnm。`source` は保存した光源の重みを使用する。像高を `atan(像高 / 焦点距離)` でY方向の画角に換算する。別の設計を評価するときは焦点距離をその設計に合わせる。

## MCPで接続する

ホストから標準入出力で直接起動する。ソース版は以下のようにプロジェクトを作業フォルダーとして指定する。パスは自分の環境に合わせる。

```toml
[mcp_servers.co-opt]
command = "node"
args = ["--import", "tsx", "tools/cli/main.mjs", "mcp", "--root", "C:/optics/designs"]
cwd = "C:/optics/co-opt"
```

`coopt_catalog` は設計ファイルを必要としない。単独の入力仕様は `{"conditions":{"calculator":"spot"}}` や `{"conditions":{"step":"analyze"}}` で取得できる。ほかのツールの `path` に指定するのは `--root` 内の設計の絶対パス。省略した場合のルートはプロセスの作業フォルダー。波面の `conditions` は配列、MTFはオブジェクト。サーバーの標準出力はMCP専用で、診断は標準エラー出力に送る。自動でAIアカウントを作成したり、既存のクライアント設定を書き換えたりしない。

## 開発時の確認

`npm run verify:local-api` で実際のCLIとMCPを起動し、同じ入力から返るJSONを照合する。公開設計の波面4条件とMTF 96値は[08の基準](../diagnostics/ci/README.md)とも照合する。操作の追加時は [登録表](../src/analysis/operation-schema.mjs)、[共通API](../src/analysis/saved-design.mjs)、CSV表の列、試験をそろえる。

全解析は `npm run build:desktop-ui` の後、`npm run verify:workspace-api` で確認する。3波長の単レンズとMichelson干渉計を使う。光学的な正しさの判定は[他ソフトとの比較検証](../diagnostics/cross-tool/README.md)を別に行う。
