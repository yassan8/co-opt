# 数式・数字による候補生成

［評価・制約］→［離散変数グループ］で、レンズの半径・厚さ・間隔・硝材などの列を作る。［数式・数字による候補生成］で、その表の一部または全部の数値列を変数にする。式が扱うのは候補の値。評価済みの光学量を足したり掛けたりするときは従来の `REQMATH` を使う。

## 画面の操作

1. ［変数を追加］で式に使う列を登録し、［編集する変数］で列を切り替える。名前は `R1`、`T`、`G` など。式では大文字と小文字を区別しない。
2. 列ごとに候補源、範囲、符号、刻み、桁数、小数点以下の桁数、使用可能数字、順位の基準値・正規化幅・重みを設定する。空欄の範囲や桁数は指定なし。数字の組み合わせでは桁数・小数点以下ともに指定が必要。
3. ［条件式］に複数の変数を使う式を1行ずつ記入する。全条件が真の組だけが残る。［各数字の回数］は空欄なら制限なし、0ならその数字を禁止する。合計桁数の対象は登録した数値変数だけ。
4. ［基準にする行］を選ぶ。［全候補］は表の各行を単位に処理する。カタログの半径・硝材などを同じ組で保つには、該当列を［候補表・カタログ］にするか、生成変数から外しておく。
5. ［候補を計算］で、上位10行の距離・元の行・値・使用数字を確認する。［生成表をCSV保存］で出力できる。途中で停止すると設計は変わらない。指定した探索上限に達した場合は順位が暫定となり、［途中の結果を使用する］を選んだ場合だけ登録できる。
6. ［候補表に反映］で編集表へ転記し、必要なら現在候補を選び［一括適用］する。［表を置換］で元の候補が残れば選択を維持し、残らなければ先頭候補を選ぶ。［表に追加］では既存行も残るため、生成条件を満たした行だけで探索する場合は［表を置換］を使う。
7. [交換と再最適化](discrete-groups.md#交換と再最適化)を設定し、通常の最適化画面から実行する。候補生成の距離は選別のためだけに使う。採否は光線追跡・元の評価表・必須制約で決める。候補表に登録した寸法は連続再最適化の対象から外れる。

**保存時の注意**　設計JSONに登録済みの候補・選択行・生成条件を保存する。式の変数名は保存した面IDに結び付く。プレビュー中の未適用の条件は保存しない。CSVは結果の候補表を受け渡す。CSVだけでは生成条件を復元できない。再生成時の `BASE` はその時点の表、既定の `REF` はその時点の現在候補を使う。元の寸法からの順位を維持したいときは、生成変数ごとに `reference` を明記する。`BASE` やカタログ列を使う場合は入力設計も残す。

## 候補源

| GUI | `source.kind` | 例 |
|---|---|---|
| 候補表・カタログ | `table` | 同じ行の値を使用。硝材は数値式の対象外で、行ごとに維持 |
| 指定値・原器 | `list` | `"values":["7","14","INF"]`。画面では改行、空白またはカンマで区切る |
| 等間隔 | `linear` | `"start":"2.4","step":"0.1","count":3` で 2.4、2.5、2.6 |
| 等比間隔 | `geometric` | `"start":"16","ratio":"1.25","count":3` で 16、20、25 |
| 標準数列 | `preferred` | `"series":"R5","first":1,"last":1` で 10、16、25、40、63。R5・R10・R20・R40、10の指数は両端を含む。負の指定で負側の系列を生成 |
| 数字の組み合わせ | `digits` | 変数に `"digits":[2,3],"places":[0,1],"allowed":"012345"`。指定した桁数と小数点以下の桁数を組み合わせる |
| 数式 | `formula` | `"expression":"ROUND(BASE+0.05*I,1)","count":4`。他の変数も参照可能。参照順は依存関係から決め、循環参照を拒否 |

標準数列の公称値は [Shigley, Preferred Sizes and Renard Numbers](https://www.mechfamily-ju.com/storage/images/files/file_1731443577xeDvd.pdf#page=1066) と [IIT Kharagpur, Preferred numbers](https://www.idc-online.com/technical_references/pdfs/mechanical_engineering/Brief_overview_of_design.pdf#page=7) を参照した。

## MATH式と十進表現

- `+`、`-`、`*`、`/` は REQMATH と演算順序の定義を共有する。候補式では整数比で計算し、`0.1 + 0.2 = 0.3` は真。光学量に対する既存のREQMATHは浮動小数点のままで、従来通り分母の絶対値が1×10⁻¹²以下なら失敗。候補式は分母0を拒否する。
- `^` は整数べき（−32～32）、`%` は `MOD`。比較は `=`、`==`、`!=`、`<`、`<=`、`>`、`>=`。論理は `&&`、`||`、`!`。真は1、偽は0。条件の0以外は真。`IF(条件,真の値,偽の値)` は選択した側だけを評価する。
- `ABS`、`SIGN`、`MIN`、`MAX`、`INT`（0に向け切捨て）、`FLOOR`、`CEIL`、`ROUND(x,n)`（n省略時は0、ちょうど中間なら0から遠い側）、`MOD(a,b) = a - b * FLOOR(a/b)`。例えば `ROUND(-2.45,1)=-2.5`。
- `DIGIT(x,i)` は左端を1としたi番目の数字。`DIGITCOUNT(x,d)` は数字dの個数。`NDIGITS(x)` は合計桁数。`ALLDIFFERENT(x,y,...)` は引数の数値がすべて異なるか、`INSET(x,a,b,...)` はxがいずれかの値に等しいかを返す。複数の値にまたがる数字の頻度は `counts` で指定する。
- `I`（0から数える連番）、`BASE`、`REF` は数式による候補生成で使う。条件式では変数名を使う。英字から始め、英数字とアンダースコアで32文字まで。予約語は `I BASE REF TRUE FALSE`。
- 数値は符号を残して評価し、**桁を数えるときだけ**符号と小数点を除く。不要な整数部の先頭0、小数部の末尾0を取り除くが、1未満の整数部の0と整数の末尾の0は残す。`0.5 → 05`、`-00.0500 → 005`、`2.40 → 24`、`10 → 10`、`105 → 105`。半径リストの `INF`、`PLANE` は平面の0。−0も0。数値が同じ行を再生成しない。
- 自動的に微小な値を0へ丸めない。`0.0000001` は8桁。JSONの十進入力は引用符付きの文字列で渡す。指数表記も使用可。数値を光学モデルの倍精度数に変換して十進に戻すと値が変わる場合、登録しない。割り切れない結果や必要な小数桁の指定には明示的に `ROUND` を使う。

## 順位・探索上限

各変数の差を正規化幅で割り、重み付き二乗和の平方根を距離とする。半径で `metric:"curvature"` を指定すると、基準半径と候補半径をそれぞれ曲率 1/R に変換してから差を計算する。平面の曲率は0。基準値は常に元の単位、正規化幅のみ比較する単位で指定する。幅は正、重みは0以上。両者の既定は1。距離の順位だけは倍精度で計算し、十進の等式や桁条件に許容誤差を持ち込まない。

- 変数の `min`・`max` は両端を含む。`sign` は `any`、`positive`、`negative`、`nonnegative`、`nonpositive`。変数の `step` は `origin`（既定0）からの許容刻みで、等間隔の生成に使う増分とは独立。
- 既定の `limit` は64行、最大4096行で候補表の合計セル上限も適用。既定の `maxNodes` は200000、最大5000000。元の行、数値候補、数字を左から組み立てる途中の各段階を数える。上限に達するまでの件数は解の総数ではない。
- 数字列の途中で範囲、回数、距離下限を照合し、条件式は参照する変数がそろった時点で検査する。結果の `stats.distancePruned` は距離で除外した枝数。`resultLimitReached` は候補の保持数を超えた場合、`workLimitReached` は未探索の枝を残して打ち切った場合に真になる。後者では順位が変わる可能性がある。`invalid` と `firstError` は式や値を評価できなかった件数と最初の原因。ゼロを代入して続行しない。
- 1回64変数・条件64行まで。各式はASCII 1024文字、深さ32、部分式128まで。数字組み合わせの桁数は1～15、小数点以下は0～14で全桁数未満。リストや系列の件数は1変数50000件、合計131072件まで。内部は範囲検査付き128ビット整数比で、小数点以下は最大32桁。表せない値はエラーまたは無効として報告する。

## コマンド例

[入力モデル](../tests/fixtures/candidate-unit.json)は[公称形状3種](discrete-groups.md#検証条件)を使った検証用単レンズ。以下はその寸法を動かす設計例で、市販品の型番ごとの性能を示すものではない。プロジェクト直下でソース版の手順を実行する場合は先に `npm run build:desktop-ui` を行う。

```powershell
node tools/cli/main.mjs workflow --model tests/fixtures/candidate-unit.json --conditions tests/fixtures/candidate-conditions.json --out unit-result.json
```

[配布版](https://yassan8.github.io/co-opt/download/?lang=ja)のCLIでも展開後に同じ例を実行できる。Macでは `./co-opt` を使う。

```powershell
.\co-opt.cmd inspect --model examples/candidate-unit.json
.\co-opt.cmd workflow --model examples/candidate-unit.json --conditions examples/candidate-conditions.json --out unit-result.json
```

条件ファイルの `steps` はWebの `window.coopt.run` と共用。最初の `discrete-groups` 操作の `results[0].data.preview` に順位と探索記録、`results[0].data.csv` にCSV、末尾の `save` の `data` に設計が入る。`previewOnly:true` にすると元の設計は変わらない。打ち切り結果を設計へ反映するときだけ `acceptPartial:true` にする。`generator.rules` を省略すると登録済みの条件を再使用する。最適化は同じワークフローで `save` の直前に `{"op":"optimize"}` を加えるか、保存した設計を [CLIの optimize](discrete-groups.md#cli-と-web-ワークフロー) に渡す。

次は製造時の丸めと「厚さ＋間隔＝28.7 mm」を両立する条件。列の正式名は手元の候補表CSVから転記する。依存先の変数が確定してから式を評価するので、変数の記載順を入れ替えても計算できる。

```json
{
  "op":"discrete-groups",
  "generator":{"id":"Stock lens","rules":{
    "variables":[
      {"name":"T","column":"sequential/front.thickness","min":"2.6","max":"2.9","step":"0.1",
       "source":{"kind":"formula","expression":"ROUND(BASE + 0.05 * (I - 1), 1)","count":7}},
      {"name":"G","column":"sequential/back.thickness","min":"25.8","max":"26.3","weight":"2","scale":"0.5",
       "source":{"kind":"formula","expression":"28.7 - T"}}
    ],
    "constraints":["T + G = 28.7"]
  }},
  "exportCsv":"Stock lens"
}
```

[もう一つの設定例](../tests/fixtures/candidate-conditions.json)は半径・厚さ・間隔の3列について0～9を各1回使用する。全変数は正。再生成しても同じ順位を得られるよう、基準値を前面半径12.92 mm、中心厚2.7 mm、後方の間隔26 mmに固定した。半径10～19 mmは小数2桁の4桁で、曲率差を0.01 mm⁻¹で正規化。厚さは小数2桁の3桁、間隔は小数1桁の3桁。10! 通りを独立に照合すると適合は181440通り。先頭は14.67、3.08、25.9 mm。上位10件の順位と3列が一致した。これは一般の `counts` と `totalDigits` を設定した一例。

実装は [Rustの候補生成](../rust-wasm/src/candidates/mod.rs)、[入力定義](../data/candidate-schema.ts)、[ワーカーと結果の登録](../data/candidate-preview.ts)。[GUIとワークフローの回帰試験](../tests/candidate-rules.spec.ts)では、適合候補なし、誤った式、停止、途中結果の確認、保存と再読込、同時交換も検査する。
