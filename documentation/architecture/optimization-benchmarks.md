# 最適化の基準モデル

## 比較の手順

軽い検査には [Cooke Triplet Start](../../Examples/Cooke%20Triplet%20Start.json)、変数と面数を増やす検査には [Double Gauss Optimization Start](../../Examples/Double%20Gauss%20Optimization%20Start.json) を開く。計算方法を KKT-SQP、最大反復を10、光線格子を32×32、自動微分と必須制約を有効にする。速度を比べるときは光学配置を開くか閉じるか、採択時の再描画、アプリの種類、計算経路、機器もそろえる。毎回初期ファイルから始める。

|条件|クック|ダブルガウス|
|---|---|---|
|屈折面、絞り|6面、S5|10面、S6|
|レンズ|3群3枚|4群6枚、2群が接合|
|変数|14|22（半径10、面間隔11、絞り半径1）|
|視野|像高0〜21.633 mm、8点|像高0、2、4、6、8、10、12、14 mm|
|共通条件|両方とも無限遠物体。F・d・C線の波長は486.1327、587.5618、656.2725 nm|有効焦点距離49.95〜50.05 mm、像側F値4.6（いずれもd線）|

各視野・波長で絞り上の中心1点と10輪帯を合わせて1,024本を照準する。像面上の主光線を基準に、通過光線のRMSスポット半径を求める。全体の評価値は24条件の半径の二乗平均平方根（µm）。最適化後に再計算した評価値、制約と通過本数を確認する。軌跡や所要時間は処理系・並列数によって変わり得る。

## 初期設計と照合

ダブルガウスは正メニスカスと接合レンズを絞りの両側に置き、後群の硝材を変えて焦点距離を合わせた独自の検算用処方。形式の選定には [Kidger & Wynne, Applied Optics 6, 553–563](https://opg.optica.org/ao/abstract.cfm?uri=ao-6-3-553) と [Ansysのダブルガウス解析例](https://optics.ansys.com/hc/en-us/articles/42661834100627-Quantifying-Veiling-Glare) を参考にした。外部製品のレンズデータは含まない。

- [自動試験](../../tests/optimizer-double-gauss.spec.ts)で、初期値、24条件×22変数の自動微分、10反復後の改善、最終評価と評価表の一致を検査し、結果と最終形状を保存する。評価値30 µm未満、再計算との差0.00001 µm未満を目安にする。光学設計としての製造可否は別途検討する。
- [Optilandの検算](../../diagnostics/cross-tool/optiland_double_gauss.py)は専用の0.6.3環境で実施する。入力はサンプルまたは自動試験の `final.json`。主光線の像高と絞り中心を同時に解き、全瞳点を物理的な絞り位置に合わせて各面で遮蔽を判定する。各条件のRMS差を0.01 µm以内、EFL差を0.00001 mm以内で照合する。Optilandはアプリに同梱しない。

```sh
python diagnostics/cross-tool/optiland_double_gauss.py "Examples/Double Gauss Optimization Start.json" start-results.json
python diagnostics/cross-tool/optiland_double_gauss.py final.json final-results.json
```

Webでの検証例では71.440772 µmから17.136142 µmへ改善し、最終EFLは50.005857 mm、像側F値は4.600000。初期・最終とも全24条件で各1,024本が通過した。各条件のRMS差は最大4×10⁻⁹ µm未満。比較したのは同じ初期・最終処方の計算値。最適化手法や処理時間をOptilandと比較した値ではない。

## 計算中の更新

単一構成で球面の独立したセルを動かし、制約が EFL、ENPD、FNO_IMG に限られる場合は、[制約の補正](../../optimization/trial-limits.ts)の初回に通常評価と全制約の一致を確認する。一致した場合は以後の補正で作業用の面データを更新し、同一波長の近軸計算をまとめる。特異な点は通常評価で再確認する。採否と最終評価には候補の全条件を用いる。

絞り位置は採択した形状の面間隔に従う。光学配置では同じ逐次系を二重に描かず、光線の到達範囲で絞り寸法を変更しない。MDIの中間更新は既存の光学配置へ直接届け、最終値は保存データから再表示できる。[表示の検査](../../tests/optimizer-render-policy.spec.ts)で採択位置と上下の絞り記号を照合する。
