# co-opt

**ブラウザでレンズを設計し、光線の通り方を確かめながら画質を最適化できます。**

[![WO 2023/090050 A1 実施例1の広角端の断面図。8視野の光線がレンズ群を通って像面に達する様子](documentation/images/wo2023090050a1-navy.png)](https://yassan8.github.io/co-opt/)

*[「光学系、光学機器及び光学系の製造方法」](https://patents.google.com/patent/WO2023090050A1/ja)（WO 2023/090050 A1、実施例1）。広角端（28.9 mm、F4.12）の断面図で、8つの視野を色分けしています。*

**[co-opt を開く](https://yassan8.github.io/co-opt/)** · [ダウンロード](https://yassan8.github.io/co-opt/download/?lang=ja) · [日本語マニュアル](https://yassan8.github.io/co-opt/manual/ja/index.html) · [解説動画](https://youtu.be/bw_j1Rkr2t0) · [English](README.md) · [CLI・MCP](documentation/local-analysis.md) · [自由曲面と瞳の計算（ソース版）](documentation/architecture/surface-pupil-ad.md) · [配布手順](documentation/distribution.md)

## 鏡筒と遮光板による迷光を比較する

Web版の［ファイル］でサンプルの **LED Collimator.json** を開き、［解析］→［co-light・迷光解析］→［co-lightで開く］を選びます。別タブで鏡筒や遮光板を変更し、［比較を実行］→［co-optに戻す］を押します。元のタブで再計算結果を確認し、［設計に適用］を押すと、使用中の構成の機構設定だけが更新されます。

[co-light単独版](https://yassan8.github.io/co-light/) ではJSONファイルからも設計を開けます。[解析範囲と検証例](documentation/architecture/co-light.md)

## ズームレンズを動かしてみる

1. 作業中のデータがあれば **ファイル → 保存** で保存します。**ファイル → サンプル** から、ファイル名が **WO2023090050A1** で始まるサンプルを開きます。
2. 左端の矢印でナビゲーターを開き、**作業領域 → 使用中の構成** で **Wide** を選びます。
3. **表示 → 光学配置** で **Y-Z** を選ぶと、上の図と同じ向きの断面を表示できます。**Mid** や **Tele** に切り替えてレンズ群の動きを比べてみてください。**3D** ではドラッグで回転できます。

このサンプルは公報の実施例1をもとに再構成したモデルです。製品の光学設計とは異なる場合があります。

## スマホで設計する

Web版の「設定」→「表示」→「画面レイアウト」で「スマホ用」を選びます。基本のレンズ表で半径、肉厚、空気間隔、ガラスの範囲を指定し、評価・制約で焦点距離の上下限や数値目標を指定できます。[操作と計算条件](documentation/architecture/phone-design.md)

## 解析と最適化

最適化の進捗欄とシステムコンソールの `OPT STATUS` で、実行中の計算装置とCUDAの使用状況を確認できます。現在の最適化はCPUで実行します。途中の形状を追うときは **表示 → 光学配置** を先に開いてください。自動描画では既に開いている図を更新します。

| 目的 | 操作 |
| --- | --- |
| 光線がどの面で曲がるか調べる | **光学系編集** で曲率半径や面間隔を変え、[3D表示と断面図](https://yassan8.github.io/co-opt/manual/ja/render.html)を比べます。 |
| 中心と周辺の画質を比べる | 視野ごとの[スポットダイアグラム](https://yassan8.github.io/co-opt/manual/ja/spot.html)と[MTF曲線](https://yassan8.github.io/co-opt/manual/ja/mtf.html)を調べます。 |
| 焦点距離を保ちながらぼけを減らす | [最適化](https://yassan8.github.io/co-opt/manual/ja/optimization.html)で変数の範囲と評価・制約を指定します。 |
| キーボードでレンズを入力する | **表示 → システムコンソール** で [BK7単レンズの入力例](https://yassan8.github.io/co-opt/manual/ja/commands.html#singlet)を試せます。 |

<details>
<summary><strong>実習　ガラス板3枚から50 mm F4.6のクック・トリプレットを設計する</strong></summary>

[解説動画を見る](https://youtu.be/bw_j1Rkr2t0)

サンプルの **Cooke Triplet Start** は、6面すべてが平らな状態から始まります。目標は **焦点距離50 mm、F4.6**。8視野と3波長で評価したRMSスポット半径を小さくするために、レンズの形がどう変わるかを観察できます。

1. パソコンのブラウザで [co-opt を開きます](https://yassan8.github.io/co-opt/)。作業中のデータがあれば、先に **ファイル → 保存** を選びます。
2. **ファイル → サンプル → Cooke Triplet Start.json** を選び、読み込みを確定します。**表示 → 光学配置** を開き、**Y-Z** を選んで断面を表示します。
3. **最適化** を開きます。動画と同じ条件で試すには、計算法を **KKT-SQP**、最大反復回数を **30**、最適化用の光線格子数を **64 × 64** にして **実行** を押します。最初の反復に入る前に、計算プログラムが曲率半径の制約を満たす初期値を選びます。
4. 左端の矢印でナビゲーターを開き、**評価・制約** の **3行目** を選んで **内訳 8 × 3** を開きます。縦は中心から最周辺までの8視野、横はF線・d線・C線の3波長です。

**結果の見方**　[動画の比較場面](https://youtu.be/bw_j1Rkr2t0?t=376)では、10回と30回の設計をそれぞれ1条件あたり1,024本の光線で再評価しています。F線（約486 nm）の最周辺ではRMSスポット半径が58.96 µmから43.55 µmに縮まりました。一方、内側の6視野では少し大きくなりました。どちらの設計を採用するか、重視する視野の値を見ながら考えてみてください。

</details>

## 保存と共有

**ファイル → 保存** でJSONファイルを書き出し、**ファイル → 開く** で読み込めます。[不具合の報告](https://github.com/yassan8/co-opt/issues)にはサンプル名、ブラウザ、設定、期待した結果と実際の結果を添えてください。公開できない設計データは取り除いてください。

安全性や性能保証に関わる判断では、[設計上の注意事項](https://yassan8.github.io/co-opt/manual/ja/index.html#important-design-decisions)に従い、同じレンズデータと解析条件で商用光学設計ソフトの結果と照合してください。

## ガラスエディタとデータの利用条件

解析 → ガラスエディタで検索、複製、個人データの追加・変更・削除ができます。AGF・AFG、Excel（.xlsx、.xls）は登録前に確認できます。個人データは同一オリジンの端末内に保存します。通常の設計JSONには入らないため、専用JSONで退避・復元してください。[使い方](documentation/manual/ja/source-code.html#glass-editor)と[移行時の変更点](documentation/glass-migration.md)を参照してください。

組込みは [RefractiveIndex.INFO v2026-05-24](https://github.com/polyanskiy/refractiveindex.info-database/tree/aa6abb827d852dac62e30a3add14a4bf1b49c176) の6社1,609件と溶融石英です。上流の [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/deed.ja) は提供者が処分できる権利に適用されます。メーカーの原資料、利用者の取込データ、商標などの条件は個別に確認してください。[第三者表示](public/legal/third-party.txt)も参照してください。

Node.js 24 で `npm ci` を実行すると固定版を検証・生成します。取得済みの公式ZIPを使う場合は先に環境変数 `RII_ZIP` に絶対パスを設定します。Git 環境では `npm run glass:audit`、`npm run test:glass`、`npm run build:pages` で確認します。ガラスの計算中に上流への接続は不要です。

## ライセンス

co-opt の自作コードに対する [GNU AGPLv3](https://opensource.org/license/agpl-3.0) の適用時期と範囲は検討中です。上記のデータ条件とは独立しています。
