# 02・08｜設計要件の数値検証

[LikeC4](co-opt.c4) の `requirementPath` と対応する。数値処理は [共通Rust](../../rust-wasm/src/requirements.rs) と [評価モジュール](../../rust-wasm/src/requirements/) を共有する。WebはRust-WASM、DesktopはNative Rustで実行する。TypeScriptが行の参照、構成の切り替え、光線計算への入力、再計算の順序、表示を扱う。DesktopからMCPには接続しない。

## 何を合格とするか

- [試験入力と基準値](../../diagnostics/ci/requirement-cases.mjs)をエディタの要件一覧と突き合わせる。現在は75項目。追加漏れ、非有限値、想定したRust呼び出しの欠落、異なる実行経路は不合格。標準の回帰許容差は `1e-8 + 1e-8 × |基準値|`。これは同じ設定での再現性を検査する値。
- [独立したOptilandの計算](../../diagnostics/cross-tool/optiland_merit.py)と[比較判定](../../diagnostics/cross-tool/merit.mjs)を分離する。0.6.3の `Operand`、近軸量、Seidel係数、実光線から49項目を評価する。別に3波長の主光線角・球面収差・縦収差RMSと、目標・下限・上限の5条件を各2種類の重みで検査し、合計68比較。実行時にPythonや外部ライセンスは不要。
- 目標値50 mmなどに対し、重み4の設定で表示する寄与と、最小二乗の残差の大きさを区別する。前者では重み4、後者では平方根の2をOptilandの `Operand.fun()` に与えて比較する。許容幅がゼロの固定例で、符号と無効値の扱いは別途Rustの単体試験で検証する。
- [4つの公開処方での比較](../../diagnostics/cross-tool/README.md)は別試験。Optiland 0.6.3の再計算値にOpTaliX 12.70の保存済み出力を追加した。ハッシュを確認して再取り込みし、詳細版592判定のうち286件を3者で照合、失敗0件。参考値209件、公開表の表示精度に関する注意5件。これを設計要件75項目の3者一致とは数えない。

## 固定した処方

無限遠、N-BK7・N-F2・N-BK7の球面トリプレット。絞りはS5、半径4.15 mm、最終面から像面まで38.77 mm。視野は0°、6°、12°。波長は486.1327、587.5618、656.2725 nmで中央を主波長とする。焦点を取り直さない。最適化の開始例 `Cooke Triplet Start.json` とは処方が異なる。横収差は実絞りの中心と半径を基準にする。

| 量 | co-opt | Optiland | 絶対許容差 |
|---|---:|---:|---:|
| EFL (mm) | 49.960419611 | 49.960419611 | 1e-9 |
| 最小ガラス肉厚 (mm) | 3.5 | 3.5 | 1e-9 |
| 軸上球面収差 SA (µm) | 723.308578 | 723.310019 | 0.002 |
| 縦収差RMS (µm) | 212.821722 | 212.822148 | 0.002 |
| 6° 円環スポットRMS (µm) | 24.630745 | 24.629988 | 0.002 |
| 12° 正規化瞳0.5のコマ (µm) | −36.651130 | −36.629027 | 0.05 |
| 倍率色収差RMS (µm) | 0.397131 | 0.396992 | 0.001 |

許容差はこの処方と標本数に限定する。51点の横収差図の補間と、指定値で直接追跡した光線を比較している。円環スポットは要求21本、開口を通過した17本。主光線を基準にする。最大の許容差使用率は赤色の球面収差で約73%。[比較コード](../../diagnostics/cross-tool/merit.mjs)が絶対許容差と比較する単位を定義する。

## 項目ごとの範囲

| 数 | 対象 | 検証方法 |
|---:|---|---|
| 18 | FLからEFFLまでの21項目のうち物体側3項目を除く | Optilandの近軸量と主面・焦点・瞳の基準位置をそろえる |
| 8 | TOT3、TOT_LCA、TOT_TCA | 面ごとのSeidel和を共通の係数に変換 |
| 10 | EDGE、空気とガラスの最小コバ、CTCT、RADI、RADI_ALL、SDIST、GAP、THIC | 共通の高さで前後のサグを計算。像面の厚さ0を除外 |
| 11 | スポット2種、LA、SA、LCA、CRA、DIST、SA_AT、DIST_AT、TA_M_AT、COMA_AT | 主光線、実絞り座標、像面をそろえて実光線で照合 |
| 2 | CONNECTED_LENGTH、CONNECTED_EFL | 明示的な接続順と独立な等価直列光学系 |
| 3 | OBJD、FNO_OBJ、NA_OBJ | 無限遠の扱いの回帰試験 |
| 3 | MTFT、MTFS、MTFA | 6°、主波長、10 lp/mm、瞳32。WebとDesktopを照合 |
| 4 | TA_RMS_UM、FIELD_M_AT、FIELD_S_AT、AST_AT | 実光線の回帰試験。非点隔差はメリジオナルとサジタルの差も検査 |
| 2 | OPD_RMS_WAVES、ZERN_COEFF | 瞳16で回帰試験。N4の波長単位と長さの換算を照合 |
| 11 | ROUTE系 | Michelsonの実モデル、カメラと各経路で照合。強度、光路差、可視度などを検査 |
| 1 | REQMATH | 選択行の演算、ゼロ除算、候補ごとの参照、最適化での残差を検査 |
| 2 | FRINGE_RMS_DN、PROFILE_RMS_UM | 既知の配列からの数値計算。カメラ実測の校正は対象外 |

全項目の代表条件に対する検査である。任意の処方や全パラメーターの組み合わせを保証するものではない。経路やカメラ固有の評価に対して、比較対象の定義が異なる場合は一致を判定しない。保存設計で参照球半径が未指定の場合は推定で埋めない。

## 再実行

リポジトリ直下でロックされた依存関係とブラウザーを準備してから実行する。

```powershell
cargo test --locked --manifest-path rust-wasm/Cargo.toml --lib --features native-rayon
npm run verify:ci-tests
npm run build:pages
npm run verify:browser
npm run build:desktop-ui
npm run verify:desktop
```

Webの[検証](../../tests/requirement-cases.spec.ts)とDesktopの[検証](../../diagnostics/ci/desktop.mjs)は同じ試験関数を使う。Windowsは実行ごとに専用WebViewプロファイルを用いる。解析中に無関係なUI通知がアシスタント履歴を書き換えた場合も失敗させる。外部参照を更新するときは[独立環境での手順](../../diagnostics/cross-tool/README.md)に従う。
