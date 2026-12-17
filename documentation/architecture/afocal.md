# 像側アフォーカルの波面・角度PSF・MTF

## 設定と単位

「設定 → 波面・OPD → 像側の設定」で「像側アフォーカル」を選ぶ。各構成の `systemData.imageSpace` に `afocal`、`afocalReferencePlane` に `exit-pupil` または `image-plane` を保存する。既存ファイルの未指定時は従来の結像モードを維持する。出射光のコリメーションは設計で与える。設定を選んでもレンズ間隔や視野の定義は変化しない。

- [像側アフォーカルでの基準波と単位](https://ansyshelp.ansys.com/public/Views/Secured/Zemax/v252/en/OpticStudio_User_Guide/OpticStudio_Help/topics/Afocal_Image_Space.html)を参考に、視野ごとに基準波長の射出主光線に垂直な平面を作る。全波長で共用し、色による角度ずれを残す。原点は主光線と[射出瞳の位置](https://ansyshelp.ansys.com/public/Views/Secured/Zemax/v26102/en/OpticStudio_User_Guide/OpticStudio_Help/topics/Exit_Pupil.html)の交点か、同じ主光線と像面の交点。平面上の座標は mm、法線は単位ベクトル。有限の射出瞳を定義できない場合は像面を選択する。
- 射出媒質を均一とし、光線位置を P、方向を d、平面の原点を Q、法線を u とする。延長量 `s = (Q−P)·u / (d·u)` は符号付き。各光線に `n s` を加えた光路長を主光線から引く。無限遠物体では光線始点の違いを入射平面波の位相で補正する。参照球半径は不要。無効点を統計から除外する。
- OPD画面ではピストンと傾きを除去し、必要に応じてデフォーカスも除去する。角度PSFは生の位相と実際に射出した瞳を使う。`wavefront-rms` は項を除去しない。画面と比較するときは `calculate` の `opd-rms` で `opdDisplayMode: "pistonTiltRemoved"` を使い、瞳格子と波長をそろえる。
- 角度PSFでは平面上の実際の光線交点を三角形に分け、位相を折り返す前のOPDを補間する。入射と射出の光束断面積比の平方根で振幅を補正する。瞳上ピッチ Δx [mm]、FFT幅 N に対し画素間隔は λ [µm] / (n N Δx) [mrad]。多波長では各単色の強度総和を1とし、共通の角度目盛へ光量を配分して加算する。多視野表示の範囲は全視野で共通、明るさの最大値は視野ごとに1。
- 回折MTFは波長ごとに共通の角度空間周波数で複素OTFを求め、重み付き平均の絶対値を取る。幾何MTFは出射方向から直接計算する。ともに cycles/mrad。T・S は視野方向とその直交方向。軸上は Y・X。[焦点掃引](https://ansyshelp.ansys.com/public/views/secured/zemax/v26103/en/opticstudio_user_guide/OpticStudio_Help/topics/Geometric_Through_Focus_MTF.html)の横軸は収束度 D。正は収束、無限遠を0とし、媒質内の焦点距離 R [mm] = 1000 n / D。D=0 からの波面差は `D r² / (1 + sqrt(1 + (D r / (1000 n))²))` [µm] として桁落ちを避ける。
- 適用範囲は逐次光学系、スカラー回折、単一の射出瞳面。出射方向に大きく広がる系、多価になる瞳の折り返し、偏光やベクトル回折が効く系では結果を採用する前に適用条件を確認する。瞳の折り返しを検出した回折計算は中断する。格子の隣接位相差が0.5 λを超えたら警告する。警告が出なくても格子を倍にして収束を確認する。瞳格子17～512、FFT幅は瞳幅の2倍以上の2のべき乗かつ1024以下。スペクトルは最大64本。画面では最大512の格子を選ぶ。

## 検証条件と許容差

[Afocal Telescope.json](../../Examples/Afocal%20Telescope.json) は検算用に独自に定義したケプラー式望遠鏡。入射瞳径8 mm、空気中、固定屈折率1.5の正レンズ2枚。面の屈折力は 1/100 と 1/50 mm⁻¹。屈折力のある面の換算間隔は 3/1.5 + 146 + 3/1.5 = 150 mm で、近軸角倍率は −2。視野0°・2°。450、550、650 nm を1、2、1で合成する。分散を除いて幾何と角度単位を検証するモデル。

独立検算では検出面を20 mmずらして出射直線を各点で求め、通常の像面OPDに平面までの光路補正を加える。550 nm、33×33、瞳外を除外してピストンと傾きを最小二乗で除去。判定基準は各有効点の補正前後の照合で絶対差 10⁻⁸ λ 以下。次表の照合対象は「像面位置の基準平面」と「独立検算」。射出瞳位置の値は別の評価条件。

| 光学系 | 角度 | 有効点 | 像面位置の基準平面 RMS [λ] | 独立検算 RMS [λ] | 射出瞳位置 RMS [λ] |
|---|---:|---:|---:|---:|---:|
| 自由空間 | 0 | 797 | 0 | 0 | 0 |
| 自由空間 | 10 | 791 | 4.2837131662e-12 | 4.1658522157e-12 | 5.3481084077e-12 |
| 望遠鏡 | 0 | 797 | 0.060031515534 | 0.060031515534 | 0.059349777852 |
| 望遠鏡 | 2 | 795 | 1.0658169224 | 1.0658169224 | 0.97375156233 |

別に直径4 mmの円形開口で解析解と照合する。550 nm、瞳64・FFT256で角度ピッチ0.034375 mrad、光量総和1（差10⁻¹⁰以内）。瞳128で回折遮断周波数 4/0.55 cycles/mrad の0、25、50、75、100、200%における円形瞳の無収差MTFに対する絶対差0.006未満。平行束の幾何MTFは同じ周波数で1との差10⁻¹⁰未満。

有限物体もスネルの法則と直線・球面の交点から独立に照合する。物体高0、1 mm、物面から平面絞りまで48 mm、直径4 mm、屈折率1.5、厚さ3 mm、後面半径 −25 mm のコリメータ。550 nm、33×33、各797点。後面から20 mmと40 mmに検出面を置き、後面頂点の25/12 mm手前にある射出瞳位置の基準平面で項を除去する前のOPDを比較した。4条件の最大絶対差は4.87×10⁻¹¹ λ以下（許容差10⁻⁸ λ）、法線ベクトルの差は1.2×10⁻¹⁶以下（許容差10⁻¹⁰）。

## 再現

```sh
cargo test --manifest-path rust-wasm/Cargo.toml --locked --lib afocal
cargo test --manifest-path rust-wasm/Cargo.toml --locked --lib --features native-rayon afocal
node diagnostics/ci/afocal-planes.mjs
node --import tsx --test tests/afocal.test.mjs
npm run verify:local-api
npm run verify:browser -- afocal.spec.ts
```

共通実装は [基準平面](../../rust-wasm/src/afocal.rs) と [角度応答](../../rust-wasm/src/angular.rs)。WASMとDesktopのRustカーネルが同じ計算を呼び出す。CLIとMCPは [保存設計API](../local-analysis.md) から使用する。
