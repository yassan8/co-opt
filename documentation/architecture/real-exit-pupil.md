# 結像系のOPD参照球

## 保存と選択

［設定］→［波面・OPD］と［解析］→［収差］→［OPD］は同じ構成の `systemData.opdReferenceMode` を編集する。位置と半径は視野・波長・処方に依存するため、保存値を別の条件に流用しない。

| モード | 保存値 | 結像系での扱い |
|---|---|---|
| 共通設定（従来） | 未指定 | 既存の計算経路、CLIの既定値、保存されたOpTaliX直接指定を維持 |
| 近軸射出瞳 | `exit-pupil` | 従来の近軸瞳面と主光線の交点で球を定める |
| 実主光線と光軸の交点 | `real-exit-pupil` | 各視野・追跡波長の物理絞り中心を通る実主光線から定める |

像側アフォーカルでは[基準平面](afocal.md)を使う。有限半径の球が必要な処理とは条件を区別する。

## 計算

[共通のRust実装](../../rust-wasm/src/real_exit_pupil.rs)で無限遠では物体方向、有限距離では物点を固定し、物理絞りの局所座標の中心に照準する。中心からのずれは 10⁻⁸ mm 以下とする。像面は固定し、合焦調整を加えない。最適化中にVを指定した処方が変われば新しい射出瞳位置を求める。

固定像面上の主光線位置を **P**、最終媒質中の方向を **d** とする。光軸は全体座標の Z 軸とする。横成分の添字は x, y である。

- `t = −(Px dx + Py dy) / (dx² + dy²)`。逆延長では負の値も許す。
- `Qz = Pz + t dz`。光軸との残差 `hypot(Px + t dx, Py + t dy)` が 10⁻⁸ mm を超えれば交点なしとする。
- `z = Qz − z_last`。像面直前の面の頂点を原点とし、ダミー面も数える。単位は mm。
- `R = hypot(Px, Py, Pz − Qz)`。固定像面上の **P** を中心とし、光軸上の **Q** を通る参照球を使う。単位は mm。

方向の横成分の相対長が 10⁻¹² 以下で軸上の主光線が光軸と一致するときは近軸極限を使う。軸外平行は `EXIT_PUPIL_PARALLEL`、ねじれの位置は `EXIT_PUPIL_SKEW`、有限の近軸射出瞳が得られなければ `EXIT_PUPIL_AT_INFINITY` を返す。絞り未指定・照準不能・追跡失敗と区別し、最適化では失敗した試行から有効な評価値を作らない。

波面は有効な瞳点について最小二乗平面を除く。結果を波長単位で使う場合は `OPD_RMS_WAVES`、追跡波長（µm）を乗じる場合は `OPD_RMS_UM`。デフォーカスを残す。OPD図で P/T/D を除いた場合は評価条件が異なる。参照球の定義と焦点の扱いは [IODC FAQの波面RMSの説明](https://iodc.info/2026/09/the-2027-iodc-shafer-cup-competition-faq/) を参照。

## CLIと検証

`wavefront-rms` の条件は配列で渡す。視野は1起点、波長は nm。保存済みの参照球モードを使う場合は `referenceMode` を省略する。

```json
[
  {"field":3,"wavelengthNm":587.5618,"gridSize":32,"referenceMode":"real-exit-pupil","opdDisplayMode":"pistonTiltRemoved"},
  {"field":3,"wavelengthNm":587.5618,"gridSize":32,"referenceMode":"exit-pupil","opdDisplayMode":"pistonTiltRemoved"}
]
```

```sh
node --import tsx tools/cli/main.mjs wavefront-rms --model "Examples/Cooke Triplet Start.json" --conditions conditions.json --format csv
```

JSON の `conditions.exitPupil` は `source`、`positionFromLastSurfaceMm`、`lastSurface` を持つ。半径は `conditions.referenceSphere.radiusMm`。実主光線モードでは絞り中心の残差と軸との残差も確認できる。`calculate` の `opd-map`、`opd-rms` では `objectIndex` は0起点、`wavelengthUm` は µm。CLI最適化の `kkt-sqp`、`kkt`（AL-GN）、`slsqp` は保存設計のモードを使い、オフライン画面で実行される。これらの計算法では、試行中の曲率や面間隔を反映して、物理絞りから主波長で入射瞳径を再計算する。OPD・ゼルニケ評価の一括計算と個別計算に同じ径を使う。採択した設計のプレビューと保存時にも同じ計算を行う。絞り径を固定しても、絞りより前の面の屈折力を変えると入射瞳径は変わる。

- [数値試験](../../tests/real-exit-pupil.test.mjs) は一般モデルで別途求めた交点の明示指定、全瞳の欠測マスク、3波長、有限物体、像高入力、像面移動、平行光線、失敗時の挙動を確認する。
- [画面試験](../../tests/real-exit-pupil.spec.ts) は同一条件でOPD、内訳、コマンド、再読込、最適化を照合する。最適化用のクックトリプレットは S1 の曲率半径のみを動かす。
