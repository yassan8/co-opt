# 面の設定と物理光学の解析

[01｜開発方針](README.md) · [操作手順](../manual/ja/physical-optics.html) · [CLIとMCP](../local-analysis.md) · [LikeC4](co-opt.c4) の `physicalOptics`

## 入口と保存

［ナビゲーター］と［解析］から[個別のウインドウ](../../src/app/physical/tools.ts)を開く。［光源スペクトル］は波長・重みの表。光源の位置、方向、入射偏光と追跡条件は［光源配置］で指定する。［センサー設定］は受光面の寸法・位置と信号変換を扱う。レンズデータエディタの［薄膜］列は選択面の［薄膜設定］へ移る。拡張データエディタからは［薄膜設定］［面の偏光設定］［回折面設定］［面のSAG］を同じ面で開ける。

［設計に適用］はそのウインドウの担当項目を検証し、最新の設計に反映する。1回の適用が取消しの1単位になる。同じ面で別の効果を編集しても相互に上書きしない。設定中の項目そのものが別操作で変わった場合には再読込を促す。旧設計の読込時に膜や偏光素子は追加しない。

| 設定 | 確認する解析 |
| --- | --- |
| 鏡筒、遮光板、使用中の光源とセンサー | [co-light・迷光解析](co-light.md)（直達光・反射迷光、放射照度、光量収支） |
| 光源配置、センサー設定 | 受光分布（mW、W/m²、画素応答、投影点）、物理光学伝搬（相対強度） |
| 面の偏光設定、光源配置の入射偏光 | 偏光解析（指定光線と受光面） |
| 薄膜設定 | 薄膜特性（波長、角度、分光マップ） |
| 回折面設定 | 回折効率（局所次数）、面のSAG（段差と断面） |

### 保存と解析条件

| 場所 | 内容 |
| --- | --- |
| 逐次面の `physical` | 入射順の `film.layers`、反射面の `film.backing`、偏光素子 `plate`、位相面 `diffraction`、同時最適化の `fit` |
| 構成の `physicalOptics` | 使用中の光源とセンサー、波長・視野の選択、従来の読取光線と回折像窓、投光表示。既存の膜目標も維持する |
| `emitterSetups`、`sensorSetups` | 複製・命名時に作る任意項目。`active` は選択位置、`name` は選択名、`others` は残りの名前と値。選択中の状態を二重保存しない |
| 解析結果 | 光線数、損失理由、受光分布、位相やStokes量、計算経路と照合誤差。解析の配列を設計JSONに保存しない |

[切替処理](../../src/app/physical/setups.ts)は使用中の条件を従来の項目に展開する。［受光分布］［偏光解析］［物理光学伝搬］では別の組合せを一時選択できる。アスタリスクは設計が使う条件を示す。解析だけで変えた組合せ、指定光線や観測面の移動量は、保存・配置図・最適化の条件を書き換えない。

[入力変換](../../src/analysis/surface-model.mjs) は既存のガラスと面を使い、波長ごとに屈折率を解決する。[共通Rust](../../rust-shared/surface_v1/physical/mod.rs) で5つの操作を実装し、画面、保存設計API、CLI、MCPが同じ条件を渡す。レンズの交点は [逐次追跡](../../rust-shared/surface_v1/train.rs) を使う。GUIやCLIに膜や格子の別計算を置かない。

## 膜と偏光

- `filmSpectrum` は各層の物理膜厚（nm）と複素屈折率を用いる。時間因子を exp(−iωt)、吸収媒質を n + ik とする。波長分散は各層の `[波長nm,n,k]` を昇順に指定し、表外に外挿しない。基板側から見た有効振幅を界面ごとに更新し、往復位相と吸収を含める。入射側のパワーを1とし、透過は境界を通る法線方向のエネルギー流で規格化する。透過先が吸収性の半無限基板なら T は基板へ入る割合を示す。
- 等方・平滑で層内の干渉を保つ0〜128層。各層の厚さは局所法線方向。反射面の膜には半無限基板を指定する。膜を除いた理想鏡と、裸の誘電体界面を区別する。裏面で同じ成膜順にしたいときは光線が出会う順が逆になる。ゴーストも各反射点の入射側と往復方向に応じて各層をたどる。
- `filmDesign` は既存の保存設計とAPIの互換用に残す。層順を固定して波長・入射角・量（R、T、Rs、Rp、Ts、Tp）の重み付き残差を減らす。最大40変数、256目標、150反復。GUIの膜設計はco-filmに集約した。
- `lightTrace` は `physicalTrace` と共通の最終面までの逐次追跡を利用する。鏡筒の内壁・遮光板の反射は独立の機構計算で扱う。保存先は構成ごとの `physicalOptics.coLight`。通常の受光分布や最適化には自動適用しない。［光源配置］の配光表は両方の計算に使用できる。
- `physicalTrace` は各面で実際の光線を局所 s/p 基底に変換し、Jones行列、偏光板、位相板、選択回折次数を合成する。部分偏光もコヒーレンシー行列で伝搬する。V の符号は 2 Im(conj(Ex) Ey)。入射 I=1。受光面で共通座標へ移してから波長・光線ごとのStokes量を加算する。指定光線の偏光とセンサー全体の偏光を別々に返す。

## 回折とSAG

- `diffractionOrders` はマクロな基底面の法線と位相勾配から接線波数を更新する。直線格子、回折レンズ（焦点距離と4次項）の連続・多段レリーフを扱う。位相1周期のフーリエ係数から効率を求める。伝搬しない次数には方向を割り当てない。実追跡は面ごとに指定した1次数。複数次数を同時に分岐追跡する機能は含まない。
- `physicalProfile` で任意の断面をmm、µmで取得できる。光学配置ではマルチゾーンの境界と段差の両側をサンプルする。SAGと段差の誇張倍率は表示専用。実寸の交点と位相は変えない。描画用分解能を超えるときは表示の注意を出し、専用画面の局所断面を使う。
- `physicalTrace.waveMap` は選択した物点の相対回折像。波長ごとに光路差から複素振幅を合成し、異なる波長は強度で加算する。回折像は幾何的な受光分布のmWやW/m²と分ける。有限窓で評価するので半値全幅とMTFは光線数、窓幅と点数を変えて確認する。高NAのベクトル回折、サブ波長溝の厳密な電磁場、散乱、複数の物点間の干渉を仮定しない。従来のSeidelとゴーストでは回折面を含む系を明示的に対象外とする。

## 照射・投影と受光

| モード | 光束と主な評価 |
| --- | --- |
| `pupil` | 視野と絞りに合わせた瞳。通過率、偏光、受光量、回折像 |
| `illumination` | 点、円、矩形、ガウス分布。平行、ランバート、立体角一様、ガウス配光。照度分布、均斉度、変動係数、光束。平行束では回折像も選択可 |
| `projection` | ドット、格子、縞、任意の非負重み。各点から第1面の頂点平面上の円内に照射。投影寸法、アフィン残差、各点のRMS半径とMTF、1物点の回折像 |

入射光束は指定した分布と角度範囲内の合計。物点と波長の重みを規格化する。光学配置の投光表示では代表光線を抜き出し、緑の受光枠を実際の位置と傾きで描く。投影は断面で各座標の中心に近い発光点を最大17点、3Dで最大25点表示する。放射量の積分には本来の物点と光線を使う。

センサー寸法、画素数、取り付け姿勢、受光角、量子効率、開口率、露光、飽和電子数、読出雑音、暗電流、ゲイン、ADCを保存できる。画素数と集計セル数は独立。電子数とDNはセル内の1画素あたりの期待値。SNRはモデル予測で、個々の画素の確率画像や実測校正を意味しない。レンズによるクリップ、受光範囲外と受光角による失効、検出後の効率を確認する。投影点が欠けた場合、全パターンの評価は不成立とする。

### 光路と視野の考え方

1. 光源を増やしても、逐次追跡の面順は変わらない。結像では光源ごとに共通の視野表から必要な行を選ぶ。照射と投影は位置・配光や物体上の点を使い、不要な視野表を複製しない。
2. 現行版で追跡するのはアクティブな逐次系の光源1件とセンサー1件。異なる光源の同時発光、枝ごとの自動経路探索や複数センサーへの同時集計は行わない。今後、接続した系ごとに対象が違う場合は、入口、出射先、光源、センサー、必要なときだけ視野行を結ぶ条件を追加する。
3. 迷光、鏡筒、散乱、多重反射などで次に当たる物体を毎回探す必要が出た段階で、入出射ポートを持つ別の追跡モジュールを検討する。幾何、材料、膜とセンサーは共用し、既存の逐次最適化に交差探索の負担を掛けない。[混合光学系の参考例](https://optics.ansys.com/hc/ja/articles/42661747249043)

［物理光学伝搬］は1物点から得た光線の最終面から観測平面までの複素振幅を合成する。Δz はセンサーの位置を基準とする一時的な移動量。各面間で複素場を再サンプリングする[面ごとの波動伝搬](https://optics.ansys.com/hc/ja/articles/42661957754131)は未実装。

## 制約と最適化

[オペランド定義](../../data/physical-operands.ts) と [評価アダプタ](../../src/analysis/physical-merit.ts) は37項目を共用する。反射率・効率・飽和率は比。位相と回折角は度、投影歪みは%、寸法はmm、RMS半径と半値全幅はµm。波長が空なら膜と次数は主波長、光線束は保存時の光源を使う。

- `FILM_*` と `DOE_*` に波長、局所入射角、面番号を指定する。回折は局所X、Yも指定可能。
- `POL_*`、`RAY_T`、`RX_*`、`PROJ_*`、`WAVE_*` は保存した物体・光源・センサーを使う。第2引数は結像時の視野番号、投影の回折像では1から始まる点番号。`RX_MTF_X/Y` は幾何光線に画素開口を含め、`WAVE_MTF_X/Y` は回折像を画素積分前に評価する。
- [同時最適化](../../data/physical-fit.ts) は各面で有効にする。膜設計のVを有効にしただけではレンズ最適化の変数にならない。偏光軸、位相差、段差、格子密度、分散方向、回折焦点距離、4次項を選択できる。離散的な段数・次数・層の順序は固定する。評価関数の値と採否の判定はFP64に保つ。

通常の幾何スポット評価では、薄膜や偏光素子だけを理由に簡略化した逐次追跡を無効にしない。方向を変える回折面は除外する。偏光・光量の評価には常に必要な物理追跡を使う。[評価アダプタ](../../src/analysis/physical-merit.ts)は入力を一度シリアル化し、同じ設計・光源・波長・開口・センサーと計算条件の結果を再利用する。物理評価を無効化して見かけの得点を変えるスイッチは設けない。

## co-film

### 膜とレンズの分担

膜の設計原本はco-filmに保存する。材料の選択、積層順の探索、膜厚調整、製造誤差と歩留まりをそこで管理できる。co-optは光学系の正本を管理し、各光線の入射角で偏光と効率を再計算する。膜厚とレンズの連成調整に限り、co-opt内の変数としても扱える。

[Web画面](../../src/app/physical/FilmTransferPanel.tsx) と [CLI](../../tools/cli/apply-coating.mjs) は[同じ入出力定義](../../data/coating-transfer.ts)を使う。co-film本体や材料カタログはco-optに同梱しない。

### 同一オリジンの別タブ

- co-optのVite開発・プレビューでは、隣接プロジェクトの生成済み `../../co-film/co-film.html` がある場合だけ、ループバックの `/co-film/` でこの1ファイルを配信する。`COOPT_LOCAL_FILM=0` で無効になる。両アプリを異なるオリジンで開く場合、単体HTML、Desktop、CLIはJSONを使う。
- ［薄膜設定］→［co-filmで設計・JSON書出］→［co-filmを開く］を押す。[連携処理](../../src/app/physical/cofilm.ts)はセッションごとに別の `BroadcastChannel` を作る。URLのフラグメントには一時識別子だけを載せ、受信時に取り除く。光学系、設計ファイルのパスや他面の情報を送らない。
- ［S番号 · co-opt に戻す］で比較を始める。返却が完了したら通信を閉じる。面の選択を変えたり元の積層や媒質を変更した場合、古いタブからそのまま取り込めない。画面で対象面への取込と［設計に適用］を別々に行う。受信した層の変数範囲はco-filmの全体探索範囲と区別し、範囲外の厚さに変えた場合はその厚さまで拡げる。

### 交換用JSON

| 操作 | ファイルと扱い |
| --- | --- |
| co-opt の［JSON保存］、`export-coating` | 指定面の膜とその波長ごとの前後媒質だけを `filmSpectrum` JSONにする。光学系全体、硝種名、センサー設定は含めない。膜名と層名には機密情報を付けない。 |
| co-film で開く | 目標、材料と膜厚範囲を設定して設計する。`refine` は層順と固定厚を保つ。全構成を探索する `design` は固定層も置き換える。再現用の設計JSONもco-filmで保存する。 |
| co-film の［co-opt 用に書き出す］、`co-opt` | 裏面合算を外す。各面の多重反射はレンズ側のゴースト解析で評価する。膜層の中の干渉は保持する。 |
| co-opt の［JSON読込］、`apply-coating` | 評価用のJSONのみ受け付ける。元の媒質での応答と装着後の応答を照合する。透過面の硝材は維持し、鏡面には基板の分散を保存する。適用後は独立したコピーになる。 |

交換時に含めるのは積層順、名前、各層の物理厚さ、定数または分散表、変数フラグ、数値の範囲と照合条件。元の資料ID、目標関数、製造誤差の分布や候補履歴はco-film側に残る。編集を繰り返すと波長の標本点が変わり得る。必要な帯域の端、狭い共振と設計波長で必ず再検証する。レンズと同時に最適化する設定は、新しい膜を取り込んだ後で明示的に有効にする。

- 面の表側であれば空気から基板に向かう順に渡す。裏面を外側から設計する場合、書出と読込の両方に `--reverse` を付ける。GUIの反転チェックは入出射の屈折率から推奨する初期値。成膜方向は実物に合わせて確認する。外側の角度はレンズ内の入射角と同じ値にはならない。
- co-filmの入射側は一定の実屈折率を要する。両側が分散する場合は広帯域の設計条件を出力しない。吸収性の基板を入射側に使わない。出力グリッドの上限は通常2,049点で、鏡面の基板表の補間点を含め4,096点。分散を定数で近似して受け渡す処理は行わない。
- GUIでは比較CSVに全波長の s/p、R、T と位相差を出力する。選択面への取込は下書きであり［設計に適用］まで原本は変わらない。CLIの出力は新規JSONに限る。ロックした構成、適用先の不明な上書き構成を拒否する。MCPは保存設計の計算に限定し、書き込みを行わない。

### ソース版CLIでの往復

co-filmは別途用意する。次の例では隣のプロジェクトに配置し、PowerShell 7の連結演算子で成功した時だけ次へ進む。別配置なら `$film` を変更する。使用するサンプルは3層AR、410〜690 nm、垂直入射、S1。出力名は毎回新しくする。

```powershell
$film = '../../co-film/co-film.cjs'
$cli = 'tools/cli/main.mjs'
$lens = 'Examples/Multilayer AR Lens.json'
node --import tsx $cli inspect --model $lens &&
node --import tsx $cli export-coating --model $lens --surface S1 --out front.json &&
node $film refine front.json --out refined.json &&
node $film co-opt refined.json --out coating.json &&
node --import tsx $cli apply-coating --model $lens --surface S1 --conditions coating.json --out coated-lens.json &&
node --import tsx $cli inspect --model coated-lens.json &&
node --import tsx $cli surface --model coated-lens.json --conditions '{"op":"physicalTrace","summaryOnly":true}'
```

CLIの `referenceR` と `installedR` は主波長に一番近い交換ファイル内のサンプル、`maxAbsDeltaR` は交換グリッド上の無偏光反射率の最大絶対差。単位はいずれも比で、%表示は100倍する。分光計算の履歴とレンズ側の総合評価を分けて残す。

## 計算経路

| 処理 | CPU | GPUを選んだ場合 |
| --- | --- | --- |
| 交点、複素膜応答、位相、光量、センサー、目標評価 | Rust FP64。Nativeは光線束の計算にRayonを使用 | CPUを維持 |
| 波長 × 入射角の s/p 分光マップ | FP64。Nativeは行の並列計算 | 等方・非吸収で臨界角から離れた誘電体膜をWGSLで計算 |
| 物点別の回折像 | 光路差と複素和をFP64で計算 | 光路差をFP64で準備して複素和をWGSLで計算。強度の合成と指標は再びFP64 |

[ブラウザー](../../src/analysis/physical-gpu.mjs) は専用WorkerからWebGPU、[Native](../../rust-shared/physical_gpu.rs) はWindowsでVulkan、Apple SiliconでMetalを選ぶ。共通シェーダーは [film.wgsl](../../rust-shared/surface_v1/physical/film.wgsl) と [wave.wgsl](../../rust-shared/surface_v1/physical/wave.wgsl)。装置の有無と実際の採用を区別する。GPU非対応や照合不合格のときはFP64へ戻し、理由を返す。

- 分光マップは角度の行、波長の列で最大65,536セル。全セルの範囲とエネルギー収支を確認し、格子状の点、極値と急変箇所をFP64と照合する。パワーの絶対誤差上限は照合点で 2×10⁻⁵。狭帯域の最終値は読取位置のFP64を使う。
- 回折像は格子とピークで複素和の一致を確認する。照合のしきい値は 5×10⁻⁵。全ピクセルでこの誤差を保証するものではない。計算窓は奇数 9〜257、光線数は1点あたり最大65,536本。総和の計算量にも上限を設ける。放射量の追跡は1ジョブあたり4,194,304本まで。
- 実行情報は `conditions.backend`、`conditions.precision`、`result.angleMap.engine`、`result.waveMap.engines`、`rayonWorkers` に残す。`engine` は `cpu`、`gpu`、`auto` から選ぶ。 `gpu` は利用を優先する指定。速度が目的なら初回の機器準備と2回目以降を分けて測る。

## 再現コマンド

作業ディレクトリはリポジトリのルート。PowerShell 7 で実行する。入力は読み取り専用。結果を保存する場合は `--out` に新しいファイルを指定する。

連携試験はビルド済みのWeb版で `npm run verify:browser -- tests/physical-optics.spec.ts` を実行する。通常のCIは独立した受信ページで通信と面の選択を検証する。隣接プロジェクトを用意して `$env:COOPT_TEST_REAL_FILM='1'` を指定すると、実際のco-filmで裏面の3層膜を変更し、積層順・変数範囲・硝材・再読込まで照合する。

```powershell
$model = 'Examples/Dielectric Mirror 12 Layers.json'
node --import tsx tools/cli/main.mjs inspect --model $model
$band = '{"op":"filmSpectrum","surfaceIndex":1,"samples":[{"wavelengthNm":450},{"wavelengthNm":550},{"wavelengthNm":650}],"angleMap":{"anglesDeg":[0,25,65],"engine":"cpu"}}'
node --import tsx tools/cli/main.mjs surface --model $model --conditions $band --format csv
$model = 'Examples/Pattern Projection.json'
node --import tsx tools/cli/main.mjs inspect --model $model
$beam = '{"op":"physicalTrace","summaryOnly":true,"waveMap":{"engine":"gpu","grid":65,"widthUm":100,"heightUm":100,"pointNumber":8}}'
node --import tsx tools/cli/main.mjs surface --model $model --conditions $beam --engine native --threads 6
```

`--engine native` は同じ版の co-opt-engine が必要。 `cargo build --locked --release --manifest-path src-tauri/cli-engine/Cargo.toml` を使う。環境変数 `CARGO_TARGET_DIR` がない場合はソース版CLIが参照する `src-tauri/target` に出力する。MCPでは許可したルート内の絶対パスに対して `coopt_inspect_design` を呼び、同じ `path` と上の `conditions` オブジェクトを `coopt_surface` に渡す。ファイルを変更せず、応答から条件、単位とバックエンドを確認する。

## 照合と再現条件

2026-12-26のローカル検証。以下は計算の再現例で、実部品の測定値ではない。

| サンプル | 確かめる点 | 条件と結果 |
| --- | --- | --- |
| Multilayer AR Lens | 3層の積層順と透過 | S1、法線入射、550 nm、R = 0.062825%。5波長20,480本の受光効率98.4217% |
| Dielectric Mirror 12 Layers | 6組のλ/4膜の解析解 | 空気から高屈折率層、基板1.52。550 nmで Y = 1.52 × (2.25 / 1.45)¹²、R = ((Y−1)/(Y+1))² = 98.658734%。FP64と絶対差 2×10⁻¹⁵ 未満 |
| Polarizers and Quarter Wave Plate | 偏光状態とパワー | 550 nmで偏光度1、受光効率25%。450・550・650 nmを合わせると25.8559% |
| Kinoform 8 Levels | 階段位相の設計次数 | 550 nm、一次効率 (sin(π/8)/(π/8))² = 94.9641%。4,096本、回折像のX半値全幅28.31 µm |
| Linear Grating Spectrum | 波長別の回折角 | 450・550・650 nmの一次回折。受光効率75.2594% |
| Gaussian Laser Focus | 平行なガウス光束の振幅重み | 550 nm、4,096本。X半値全幅51.78 µm |
| LED Collimator | 光源範囲、受光分布とROI | 3波長、98,304本。受光効率98.2718%、変動係数0.453。目標0.30は未達で、設計改善用の開始点 |
| Pattern Projection | 5×3点、欠落判定と最適化 | 550 nm、1点1,024本、KKT-SQP 6反復で最大RMS半径86.436 → 43.180 µm、投影幅9.920 → 9.684 mm |

- 各JSONの第1構成をそのまま使用。光線数、検出数の一致と、受光分布、損失、スペクトルなどの数値をRust-WASMとNative Rust（Rayon 6スレッド）で比較し、最大差は `|a−b| / max(1, |a|)` で 1.8×10⁻¹¹ 未満。回折像は別途 I、Q、U、V の全画素を比較。投影は第8点、幅100 µm、65×65。上記3例のVulkanとFP64の最大絶対差は5.2×10⁻⁷未満。
- 3層ARと12層鏡の分光マップは257波長×201角度の全点で Rs、Rp、Ts、Tp を確認。WindowsのVulkanとRust-WASMの差はそれぞれ3.77×10⁻⁷、6.16×10⁻⁶未満。吸収膜、臨界角、照合に失敗した128層の例はCPUに戻る。Apple Silicon向けには両WGSLをNagaでMetal Shading Languageに変換して検査した。Macでの実行精度・実行速度は未検証。
- 軸上の3層ARでセンサー16.64 × 11.09 mm、瞳128²本相当。S1とS2で反射する2反射ゴーストは入射光の約2.254 ppm。反射率を一律4%に固定した比較では約126.81 ppm。直接光に対する比と混同しない。
- 同時調整例では、S1の曲率半径と第1層の厚さを変数にして残る2層を固定。変更した開始状態からEFL 50.4974 → 51.00001 mm、550 nm反射率 1.5097 → 0.06531%。格子密度と位相板の変数も個別に検証。
- co-film CLIの4層膜2例を各504波長、45°で分光CSVと比較。反射・透過・吸収のパワー比の最大絶対差は5.1×10⁻¹⁴未満、定義された反射・透過位相の周期を考慮した差は5.1×10⁻¹¹°未満。1例では基板をレンズ硝材に替えると550 nmのRが0.48837%から0.48569%に変わり、400 nmでは約0.640ポイントの差が出た。
- co-opt → co-film CLI → co-opt を3層ARのS1、S2、12層鏡のS1、未コートのCooke Triplet StartのS1で実行。膜を変えずに戻した場合、元の標本点でのRの差は0。co-film側の再標本化グリッド上では基板分散の補間による差があり、最大1.09×10⁻⁷未満。
- 上記 `refine` の例では、3層ARの膜厚95、127、75 nmから90.7、116.2、57.6 nmへ調整。410〜690 nmの2 nm間隔141点で平均Rは0.23831 → 0.18028%、最大Rは1.02409 → 0.80822%。550 nm単独のRは0.06283 → 0.17761%と上がる。5波長、20,480本の受光効率は98.42169 → 98.48621%。帯域目標と単一波長の両方を確認する。

設計例の保存、回帰試験、計算経路の確認は [Rust単体試験](../../rust-shared/surface_v1/physical/tests.rs)、[解析API](../../tests/physical-optics.test.mjs)、[ブラウザー](../../tests/physical-optics.spec.ts)、[CLIとMCP](../../tests/local-api.test.mjs)、[Desktop](../../diagnostics/ci/desktop-probe.mjs) を参照。テストにはco-filmのインストールや外部の光学定数データベースを要求せず、独自の数値で交換形式を固定した。

## 調査と出典

[紹介されたOSS一覧](https://x.com/kenonews/status/2136241891033133295)を起点に、各プロジェクトの公開説明・仕様とライセンスを調べた。次表は用途を比較するための調査記録。これらの製品の光学計算コード、サンプル、画像、硝材データを移植・同梱していない。アルゴリズムは文献の数式と独自のテスト条件で実装した。表示は各リポジトリの調査時点の情報で、すべての依存物やデータの再配布許諾を意味しない。

| 調査先 | 今回の検討点 | プロジェクトのライセンス表示 |
| --- | --- | --- |
| [Optiland](https://github.com/optiland/optiland) | 偏光を光線に持たせ、界面のコーティングを面に割り当てる手順。 | MIT |
| [DeepLens](https://github.com/vccimaging/DeepLens) | レンズとセンサーを同時に評価する対象の整理。 | Apache-2.0 |
| [ray-optics](https://github.com/mjhoptics/ray-optics) | マクロな面形状と回折の位相の分離。 | BSD-3-Clause |
| [Chromatix](https://github.com/chromatix-team/chromatix) | 位相と強度、コヒーレント合成の区別。 | MIT |
| [Meep](https://github.com/NanoComp/meep) | 回折次数別の電力分解と、電磁場解法が必要な領域。 | GPL-2.0 |
| [POPPY](https://github.com/spacetelescope/poppy) | 波長とサンプリングによる回折像の確認。 | BSD-3-Clause |
| [prysm](https://github.com/brandondube/prysm) | 薄膜応答、PSFとMTFの測定単位。 | MIT |
| [LightPipes](https://github.com/opticspy/lightpipes) | ガウスビームと回折像の独立試験の考え方。 | BSD-3-Clause |
| [gdsfactory](https://github.com/gdsfactory/gdsfactory) | 製造レイアウトと光学計算の境界。 | Apache-2.0 / MIT |
| [Mitsuba 3](https://github.com/mitsuba-renderer/mitsuba3) | 偏光の基底回転と検出器基準。 | [BSD-3-Clause](https://github.com/mitsuba-renderer/mitsuba3/blob/master/LICENSE)（依存物別） |
| [LuxCore](https://github.com/LuxCoreRender/LuxCore) | 光源、レンズ、受光面の役割の整理。 | Apache-2.0 |
| [CadQuery](https://github.com/CadQuery/cadquery) | 実寸と形状の表示強調を分けて扱う考え方。 | [Apache-2.0](https://github.com/CadQuery/cadquery/blob/master/LICENSE) |
| [Poke](https://github.com/Jashcraf/poke) | 光線ごとのJones行列と座標系。 | BSD-3-Clause |
| [tmm](https://github.com/sbyrnes321/tmm) | 多層膜の透過率、吸収、複素位相の規約。 | MIT |
| [Diffractio](https://github.com/aocg-ucm/diffractio) | 位相レリーフ、スカラー近似とベクトル解法の範囲。 | [GPL-3.0以降](https://github.com/aocg-ucm/diffractio/blob/main/LICENSE) |

### 計算規約の確認先

- S. J. Byrnes, [Multilayer optical calculations](https://arxiv.org/abs/1603.02720) と [prysm の thinfilm](https://prysm.readthedocs.io/en/latest/api/thinfilm.html)。入射角、複素屈折率、反射・透過のパワーと位相の規約を確認。
- [Poke の偏光追跡](https://poke.readthedocs.io/en/stable/notebooks/introtopolarization.html)、[Mitsuba の偏光座標系](https://mitsuba.readthedocs.io/en/latest/src/key_topics/polarization.html)、[Optiland のコーティング](https://docs.optiland.org/api/api_coatings.html)。各界面の s/p 基底と共通観測基底の切替。
- [ray-optics の位相素子](https://ray-optics.readthedocs.io/en/stable/api/rayoptics.oprops.doe.html)、[OpticStudio の直線回折格子](https://ansyshelp.ansys.com/public/Views/Secured/Zemax/v26103/en/OpticStudio_User_Guide/OpticStudio_Help/topics/Diffraction_Grating_sequential_surfaces_lens_data_editor.html)、U. Levyほか [Efficiency analysis of diffractive lenses](https://openscholar.huji.ac.il/sites/default/files/uriellevy/files/efficiency_analysis_of_diffractive_lenses.pdf)。選択次数、面の位相勾配、段数による効率とスカラー近似の限界。
- [Meep の回折次数解析](https://meep.readthedocs.io/en/latest/Python_Tutorials/Mode_Decomposition/)、[POPPY の伝搬計算](https://poppy-optics.readthedocs.io/en/latest/fresnel.html)。光線モデルと波動モデルを比較する際の境界条件と標本化。
- [EMVA 1288 Release 4.0 Linear](https://www.emva.org/wp-content/uploads/EMVA1288Linear_4.0Release.pdf)。センサーの光子、電子、雑音と飽和の関係。規格測定への適合を主張しない。
- [Apple Metal](https://developer.apple.com/documentation/metal/performing-calculations-on-a-gpu)。実行先ごとのデバイス・計算パイプラインを区別。

配布対象のRust依存は [ライセンス出力](../../scripts/release/rust-notices.mjs) でCLIとDesktopごとに調べる。WindowsでCUDA機能なしの両方の依存ツリーについて、wgpu、Naga、bytemuck、futures-lite、num-complex、Rayonの表示があることを確認した。co-filmで選んだ材料の出典と条件はco-filmの設計原本に保管し、外部に渡す交換データと分けて管理する。
