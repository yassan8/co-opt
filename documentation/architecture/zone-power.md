# 02・05・07・08｜マルチゾーン非球面と屈折力

## 使い分け

LDEの面形状を「マルチゾーン非球面」にすると、拡張データエディタで1〜20個の同心輪帯を設定できる。
「曲率 c を求める」は選択したゾーンだけを調整する。設計に反映するには「適用」を押す。
「球面収差」の縦収差は従来の計算を保ち、Dptrを選んだ時は対象面の実半径を縦軸にする。

- 面単体を選ぶと、局所的な面の曲率から形状が生む屈折力を読める。
- 光学系全体を選ぶと、対象の輪帯を通る軸上平行光を追跡し、最終屈折面の後頂点で屈折力を評価できる。
- 両方とも絶対値と、同じ波長での近軸値からの差を選択できる。半径とゾーン境界はmm、屈折力はD（m⁻¹）。

## 形状と境界

[Ansys OpticStudioのUS_MULTI_ZONE_ASPHERE](https://ansyshelp.ansys.com/public/views/secured/zemax/v26103/en/opticstudio_user_guide/OpticStudio_Help/topics/User_Defined.html)を比較資料とし、
[共通Rustの実装](../../rust-shared/surface_v1/zones.rs)で各ゾーンに不変IDと内半径を持たせた。
形状は `shape.kind = graph`、`shape.base.kind = multiZone`。最外半径は面の有効開口が決める。
輪帯 i の基底を次式で定める。

$$
f_i(r) = \frac{c_i r^2}{1+\sqrt{1-(1+k_i)c_i^2 r^2}}+
\sum_{p=1}^{6} A_{i,2p} r^{2p},\qquad z_i(r)=f_i(r)+b_i .
$$

最初の補正はゼロ。内半径 $r_i$ で $b_i=b_{i-1}+f_{i-1}(r_i)-f_i(r_i)$ を評価し、高さを連続にする。
境界では外側の式を採る。高さの連続性は傾きの連続性を保証しない。選択面の境界の両側を別々にサンプルし、グラフで間を結ばない。
c、k、A2〜A12は独立にVを指定できる。境界は最適化中に固定する。内側の係数を変更すると、外側の輪帯に高さ補正が伝わる。
光線追跡、SAG、法線、評価は同じ面の定義を使う。

## 計算の定義

[半径別の光学特性を扱う研究](https://link.springer.com/article/10.1007/s00417-024-06469-y)を参考にした。以下はco-optで指定する量の定義である。
焦点深度の評価には別途、瞳径・波長・焦点位置ごとのPSFやMTFの確認を要する。特定の眼内レンズに対する臨床評価や製品の公称度数を表すものではない。

1. **面単体**は[回転面の周方向の主曲率](https://mathworld.wolfram.com/SurfaceofRevolution.html)に屈折率差を掛ける。長さはmm。$r=0$ では $z''(0)$ の極限を使う。球面なら $1000(n'-n)/R$ が全域で得られる。
2. **光学系全体**では[後頂点屈折力の近軸の定義](https://bmjophth.bmj.com/content/bmjophth/7/1/e000932.full.pdf)に合わせ、実光線を最終屈折面の頂点面まで延長する。選択面での実半径に向けて照準し、射出方向 $d$、頂点面での高さ $y_v$、射出媒質の屈折率 $n'$ を用いる。軸上は近軸伝達行列の極限。全系は同軸・回転対称な屈折系と軸上平行光に限定する。

$$
F_{\rm surf}=1000(n'-n)\frac{z'(r)}{r\sqrt{1+z'(r)^2}},\qquad
F_{\rm sys}=-1000n'\frac{d_y}{d_z y_v}.
$$

[OpticStudioの縦収差表示](https://ansyshelp.ansys.com/public/Views/Secured/Zemax/v251/en/OpticStudio_User_Guide/OpticStudio_Help/topics/Longitudinal_Aberration.html)と比較するときは基準、瞳座標、単位を確認する。
有効焦点距離の逆数、有限共役での焦点移動、像側アフォーカルの角度収差はこの量と区別する。

## 評価・制約とAPI

[共通カーネル](../../rust-shared/surface_v1/power.rs)は選択面の半径 $r$ に対し $u=r^2$ を使ったガウス求積を行う。均一な面積重みで、指定した面のゾーン境界で区間を分割する。
標準は区間ごとに12点。別の面にある不連続点は自動分割の対象外なので、必要に応じて区間を分け、求積点数を増やして結果を照合する。積分点が遮光された場合は失敗として返す。半径プロファイルでは欠測値と理由を返す。

|制約|定義|指定例|
|---|---|---|
|`ZONE_POWER`|面積平均 $\bar F$|外周22 D|
|`ZONE_ADD`|$\bar F-F(0)$|中心に対して +2 D|
|`ZONE_SPREAD`|$\sqrt{\langle(F-\bar F)^2\rangle}$|外周内のばらつきの上限|

パラメータは光源の行番号、対象（`surface` または `system`）、面番号、内半径、外半径の順。
「ゾーンから半径を入力」は選択した時点の境界値を転記する。半径を変えた後は再選択する。
Vや制約を組み合わせて調整する場合は通常の最適化を使う。一括で役割を変えず、目標にする行と必須制約の行を分ける。

Web、CLI、MCPの `surface` 操作に同じ条件を渡す。構成IDは保存設計と照合する。波長はnm。次の例は[d線の2ゾーン設計](../../tests/fixtures/zone-lens.mjs)を使う。

```json
{
  "op": "zonePower",
  "surfaceIndex": 1,
  "powerMode": "system",
  "powerReference": "absolute",
  "wavelengthNm": 587.5618,
  "innerMm": 1.5,
  "outerMm": 3,
  "rings": 12
}
```

- 面は `surfaceIndex`（物体面の次が1）または `surfaceId` で指定する。近軸差は `powerReference: "paraxial"`。
- 集計値と勾配が必要な場合は `gradient` で対象変数を明示する。例は `demo-s1.base.zone.z2.c`。
- 半径分布には `profileSamples` を指定する。勾配やフィットと分けて呼び、CSVでは遮光理由と屈折力を別列に出力する。
- 一つの輪帯内で `fit: {"targetDptr": 23}` を指定すると、前進モード自動微分と減速付きNewton反復により、面積平均の差が 10⁻⁸ D 未満になる曲率を返す。モデルファイルは書き換えない。

## 検証

[ブラウザーテスト](../../tests/surface-editor.spec.ts)と[共通API試験](../../tests/surface-v1.test.mjs)は軸上、厚さ2 mm、空気中のN-BK7平凸レンズで実施する。
前面有効半径3 mm、境界1.5 mm、主波長587.5618 nm、屈折率1.5168000345005885。
面単体の中心20 D、外周22 D、全体21.5 D、外周の加入度2 Dを10⁻⁸ D以内で照合する。
光学系全体の外周平均は22.7283385048 D。12点と32点の差を10⁻⁷ D以内で検査する。
KKT-SQPの検査は外周だけ21 Dから開始し、10反復以内に22 Dへ10⁻⁵ D以内で到達することを求める。
独立な数式との比較には屈折率1.5、550 nm、頂点半径25 mm、厚さ2 mmの単レンズを使い、Snellの法則、近軸後頂点屈折力、曲率・面間隔の勾配をRustで照合する。
