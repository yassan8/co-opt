# 08 ｜ 外部ソフトとの照合

通常は `npm run verify:cross-tool` 。公開4系をco-optのRust/WASM光線追跡、RustFFT、共通の後処理で再計算し、独立したOptiland 0.6.3の固定値と比較する。通常のPRではPythonのインストール、OpTaliX、AI利用料は不要。UIや既存の保存設計用OPD、MTFの試験はそのまま併用する。ここで合格しても、別の瞳・焦点・参照球・ガラスデータを使うUIの一致までは保証しない。

- [Optilandの検証方針](https://docs.optiland.org/validation.html)、[数値と条件の出典 #710](https://github.com/optiland/optiland/issues/710)、[実際のテスト範囲](https://github.com/optiland/optiland/blob/master/tests/test_cross_tool_validation.py) を区別する。比較対象は単レンズ、Cooke、Double Gauss、Hubble。照合用Cookeは焦点距離約50 mmの固定処方。最適化に使うco-optの「Cooke Triplet Start」は35 mm判で焦点距離50 mmを目標とする初期設計であり、2つの処方を区別する。
- [処方](prescriptions.json) はOptilandサンプルの形状と波長別の屈折率を数値で固定したもの。照合対象は計算エンジン。材料同定・カタログ差、開口自動決定、ケラレは独立の試験が必要。遮蔽は正規化入射瞳上の明示マスクとして扱う。
- [条件と許容差](cases.json) と [主波長条件](primary.json) を試験前に固定する。光線位置は絶対 10⁻⁶ mm、一次量は相対 10⁻⁴、スポット半径とSeidel和は符号をそろえた上で相対1%、波面RMSは1%と0.01 λの大きい方、MTFは絶対0.01。方向余弦、焦点、歪曲、Fringeの閾値はこのプロジェクトの追加基準。差の列は符号付き。3者の組み合わせは全ペアを検査する。
- 像面は処方通り。主波長の近軸瞳と全画角で規格化する。Lagrangeは近軸開口と最大画角から導出。実光線6本のうちHubbleの中心光線は幾何学的に追跡して遮蔽と明記する。最大画角の歪曲は指定像面での近軸主光線基準。像面湾曲は規格化瞳±10⁻⁵で交点を求める。
- 6リング、等重みのスポット半径は各色主光線と主波長主光線の両方で評価。公開表の58値のうち56値は主波長基準、Double Gauss青色の軸外2点のRMSは各色基準で表示桁に一致する。公開表の更新時にはこの差も再点検する。
- 波面は主光線像点から近軸射出瞳中心までを半径とする専用試験。保存ファイルの参照球を補う処理には使わない。0.6.3の `OPD.rms()` はピストンを含むため、OPDから平均を除く。既定は128リング。詳細版は512、1024リングを追加して収束を確認する。Hubbleの公開値は遮蔽内も含む幾何光線の集計で再現した。透過部の値は別行。Fringe 37は透過部、128リング、ピストン・傾きを含む。通常のOSA/ANSI係数とは異なる。
- MTFは主波長、TとSを別々に、実光線の開口端方向余弦から周波数刻みを決めて線形補間する。0.6.3の `FFTMTF(num_rays=128)` は瞳64・FFT256になり公開表を再現する。明示的な瞳128・FFT256も別途確認する。公開表にFFTの値がないHubbleは対象外。
- OpTaliXは手元のライセンスがある場合に限って利用する。独自のWAV、MTFT/MTFS、Fringe 36は参考併記。格子・瞳座標・基準球・項数が異なるため3者判定には含めない。比較表の「公開値差あり」は丸め幅を超える公開表とOptiland再計算の差。再計算間の許容差判定とは独立。

## 評価・制約の独立照合

[評価・制約82項目の検証範囲](../../documentation/architecture/requirement-validation.md)を参照する。通常の `verify:browser` と `verify:desktop` は [Optilandの参照値](merit-0.6.3.json)を同じ[比較処理](merit.mjs)で確認する。4処方の `verify:cross-tool` は別の検査である。

[Optiland 0.6.3の独立環境](#optilandを独立環境で再計算する)を有効にして、リポジトリ直下から新しい出力先に書き出す。上書きは拒否する。

```powershell
New-Item -ItemType Directory -Force .tmp | Out-Null
python diagnostics/cross-tool/optiland_merit.py .tmp/merit-review.json
git diff --no-index -- diagnostics/cross-tool/merit-0.6.3.json .tmp/merit-review.json
```

処方・波長・絞りと参照位置を確認し、異なる値ごとに計算方法の変更を調べる。co-optの結果から参照値を再生成しない。

## 再実行

PowerShellでリポジトリ直下から実行する。出力先は未使用のローカル名を選び、既存の結果と区別する。

```powershell
$run = Join-Path (Split-Path -Parent (Get-Location).Path) 'validation-new'
New-Item -ItemType Directory -Path $run
$otx = Join-Path $env:USERPROFILE 'CodexProjects\Optalix\check-new'
npm run verify:cross-tool -- --full --output "$run\coopt"
node --import tsx --test tests/cross-tool.test.mjs
```

## Optilandを独立環境で再計算する

```powershell
$dir = 'diagnostics/cross-tool'
py -3.12 -m venv "$run\py"
$python = "$run\py\Scripts\python.exe"
& $python -m pip install -r "$dir/requirements-0.6.3.txt"
& $python -m pip check
$env:MPLBACKEND = 'Agg'
$env:MPLCONFIGDIR = "$run\mpl"
$env:NUMBA_CACHE_DIR = "$run\numba"
& $python "$dir/optiland_reference.py" "$run\geometry.json"
& $python "$dir/optiland_primary.py" "$run\primary.json"
npm run verify:cross-tool -- --full --optiland "$run\geometry.json" --primary "$run\primary.json" --output "$run\two"
```

更新検討時は新しい仮想環境で対象版を指定し、同じ2ファイルを別名で再生成する。Python、NumPy、依存関係も記録する。処方や評価条件の変更、件数の欠落、非有限値はエラー。候補版と固定版を両方実行して差の理由をレビューし、基準値の更新は独立した変更として扱う。比較実行から固定値を上書きする経路は設けていない。

## OpTaliX-PROで3者比較する

1. OpTaliXで作業中のレンズを保存しておく。マクロは比較用モデルを順にロードする。
2. `node diagnostics/cross-tool/optalix.mjs "$otx"` を実行。ASCIIの短い新規パスを使う。末尾に `--fringe` を追加した場合だけ各モデルの最大視野で確認ダイアログが出る。
3. 表示された `RUN '…\compare.mac'` をOpTaliXで実行。PIM 0 / PIM Nで像面を固定し、RAIM ENP、DEL VIG、波長別の屈折率と主光線に直交する面に投影した瞳座標を使用する。終了後は元の設計を開き直す。
4. 下記の版番号を実際に使用したものに合わせる。生ログとOpTaliX由来のJSONはローカルで保持し、公開CIに持ち込まない。

```powershell
node diagnostics/cross-tool/optalix.mjs --import "$otx" 12.70 "$run\otx.json"
npm run verify:cross-tool -- --full --optiland "$run\geometry.json" --primary "$run\primary.json" --optalix "$run\otx.json" --output "$run\three"
```

`index.html` はサーバー不要。全桁の数値は `results.csv`、条件と処方、ハッシュは `results.json` を参照する。
