# ブラウザーで使う co-opt コマンド

## 最終探索でガラス候補を絞る

ガラスを V にした単一構成の球面で、`OPT 10 SQP GRID 32 GLASS TOP5` は学習上位5件を優先し、`OPT 10 SQP GRID 32 GLASS ALL` は全候補を評価する。SQP・AL系の最終探索でガラスと前後の可変半径を一緒に調整するときに使う。`GLASS` を省くと画面の設定を使う。自動開口更新後の次点再検査はどちらでも有効。[制約と追加検査の扱い](architecture/glass-vector-study.md)

Web版のシステムコンソールの「コマンド」には、光学コマンドとJSONを同じ入力欄に入力できます。JSONを貼り付けて「実行」または Enter を押すと、結果欄からJSONをコピー・保存できます。Shift+Enter で改行します。「履歴」で直近に実行したJSONを選ぶと、その結果を再計算せずに表示できます。「リファレンス」の「JSONのコマンド一覧」を選ぶか、Web版のURLに `?commands` を付けると、一覧を取得するリクエストが入力されます。計算中はブラウザーのタブを開いたままにしてください。

## レンズ群を前後反転する

「光学系編集」→「レンズデータエディタ」で、面一覧の下にある操作行で「面を削除」の右の「レンズフリップ…」を押します。開始面と終了面を指定して「レンズを反転」を押します。面番号をクリックし、末尾の面番号を Shift＋クリックして範囲を先に選ぶこともできます。コンソールでは、同じ光学系を選んで `S2..S4 FLIP` を単独で実行します。どちらも現在の構成のS2からS4を両端を含めて反転します。取り消しは `UNDO` です。

対象は中心系の順次透過面です。面順・曲率・非球面のサグの向きと、群内の各区間の媒質・厚みが反転します。群の直後の間隔と媒質はその位置を保ちます。

[離散変数グループの操作例](discrete-groups.md)では、`discrete-groups` で候補の生成・選択・CSV入出力を行う。設定後は通常の `optimize` と `save` を使用する。

## AIからA3・A5の最適化を実行する

結像する順次光学系を読み込み、対象の構成を選びます。ブラウザーを操作できるAIエージェントは、利用者の指示を次のJSONに変換し、システムコンソールに入力するか、オブジェクトとして `window.coopt.run(request)` に渡します。`window.coopt.catalog().operations['design-intent']` で入力例を取得できます。

```json
{
  "op": "design-intent",
  "requirements": {
    "surface": 1,
    "coefficients": ["A3", "A5"],
    "wavelengthNm": 550,
    "field": 1,
    "objective": "minimizeWavefrontRms",
    "constraint": "effectiveFocalLengthChange",
    "toleranceMm": 0.1
  }
}
```

この条件では第1面のA3とA5を動かし、550 nm・Field 1の波面RMSを最小化します。有効焦点距離の許容変化量は ±0.1 mm です。面番号とField番号は1始まりです。対象面は球面または奇数次非球面で、波面の評価には33×33の瞳格子を使い、ピストンを除きます。

実行できた場合、`results[0].data` に元と候補の値（`before`・`after`）、要件別の合否（`checks`）、総合判定（`passed`）が入ります。合格した候補は `candidateConfiguration.id` で開けます。実行直後は元の構成が選択されています。改善が得られなかった場合は `passed: false`、`candidateConfiguration: null` です。入力条件や処方の不備は `ok: false` と `error` で返ります。

## 保存設計の確認と波面RMS

像側アフォーカルでは基準波長の射出主光線に垂直な平面を視野ごとに作る。構成の［波面・OPD］設定に従い、`WAV 33 mode=piston-tilt detail=1` は波面RMS（λ）、`OPD direct=1 ray=0.5,0` は1本の光路差（mm）を表示する。角度MTFを保存設計から計算する例は `{"op":"calculate","conditions":{"name":"angular-mtf","parameters":{"objectIndex":0,"wavelengths":[0.55],"frequenciesCyclesPerMrad":[0,1,2]}}}`。詳しくは[像側設定](architecture/afocal.md)を参照。

現在の設計で `{"op":"inspect"}` を実行し、構成ID・フィールド数・保存波長・入射瞳径・保存済み参照球を確認する。以下は構成1、Field 1の例。視野は1から数える。像面は保存位置に固定し、自動でピントを合わせ直さない。

```json
{"op":"wavefront-rms","conditions":[{"configurationId":1,"field":1,"wavelengthNm":550,"gridSize":33,"referenceMode":"exit-pupil"}]}
```

`inspect`、`calculate`、`wavefront-rms`、`mtf` はステップに `model` を入れると、その保存設計を編集中の設計に読み込まずに解析できる。外部プログラムからの利用は[CLI・MCPガイド](local-analysis.md)を参照。

`{"op":"calculate","conditions":{"name":"paraxial","configurationId":1}}` のように保存設計用の計算器を呼べる。現在の画面でレンズからPSFまで評価する例は `{"op":"analyze","name":"psf","pick":"/responses/0/result/metrics"}`。計算時の選択値は `settings`、表示用のグラフは `plots`、解析ごとの応答は `responses` にある。

PSFと多視野PSFでは各視野の `responses[i].result.spectrum` に波長別の方式、測定値、条件と実行情報を含む。例として `"pick":"/responses/0/result/spectrum/0/execution"` で最初の視野・波長の処理経路を取得できる。適用条件と数値の定義は[PSFの実行経路](architecture/README.md#psf多視野psfの実行経路)を参照。

## 解析や最適化の計算経路を確認する

```json
{"op":"analyze","name":"psf","pick":"/execution"}
```

`analyze` と `optimize` は、抽出やファイル指定のない場合に `results[i].data.execution` を返す。上の例は実行経路だけを取り出す。各段階は `steps`、再利用は `reused` に記録する。`nativeRust`、`rustWasm`、`rayon`、`cubecl`、`cuda` の値は使用が `true`、未使用が `false`、未確認が `null`。並列数は `rayonWorkersObserved` と `webWorkersObserved` で別々に確認できる。`computeLabel` は画面の要約。詳しくは[計算経路の読み方](architecture/execution-ui.md)を参照。

## 任意の設計でMTFを計算する

開いている設計に対して `mtf` と `conditions` を指定します。例では構成ID 1、焦点距離50 mm、波長550 nmの軸上で、10・30 lp/mmの回折MTFを計算します。構成ID・焦点距離は対象の構成に合わせてください。焦点距離は像高を画角に変換するための値で、処方を変更しません。

```json
{
  "op": "mtf",
  "conditions": {
    "configurations": [{"id": 1, "focalLengthMm": 50}],
    "frequenciesLpMm": [10, 30],
    "methods": ["diffraction"],
    "spectra": [550],
    "sampling": [{"grid": 33, "imageHeightsMm": [0]}]
  }
}
```

画面の設計を切り替えずに別の設計を計算する場合は、同じステップに `model` として保存済みのco-optプロジェクト全体を指定します。旧 `example` 指定は受け付けません。省略した評価条件を補う機能はありません。

`configurations` には構成ごとのIDと焦点距離、`imageHeightsMm` には評価したい像高（mm）を追加できます。`methods` は `geometric` と `diffraction`、`spectra` は波長（nm）または設計の光源を使う `"source"` です。`grid` は17以上の整数です。実行中は計算点の進捗を表示し、「キャンセル」で中断できます。

`results[0].data.records` の各行は構成ID、像高（mm）、画角（度）、計算法、スペクトル、瞳分割、周波数（lp/mm）、sagittal・tangential の無次元MTFです。解決後の個別スペクトル線は µm です。

## Codex・Claudeなどから使う

ブラウザーを操作できるエージェントでは、同じコマンド入力欄と「実行」ボタンが使えます。リクエストは `#coopt-json-request`、実行は `#coopt-json-run`、結果は読み取り専用の `#coopt-json-result` の value です。フィールドを書き換えるときは通常のフォーム入力操作を使います。結果欄は計算開始時にクリアされます。実行ボタンが再び有効になったら、結果またはダウンロードを取得します。

ページのJavaScriptを呼べるブラウザークライアントでは、同じページで次のAPIが使えます。

```js
const capabilities = window.coopt.catalog();
const report = await window.coopt.run({
  steps: [
    {op:'command', text:'LIS'},
    {op:'compute', name:'opd-rms',
      parameters:{wavelengthUm:0.55, objectIndex:0, gridSize:33}, pick:'/rmsWaves'}
  ]
});
```

時間のかかる計算では、ブラウザー操作の待ち時間をまたいで受け取れます。

```js
const {conditions} = window.coopt.catalog().operations.mtf;
// 開いている設計の構成IDと焦点距離に合わせて条件を編集します。
const {id} = window.coopt.submit({op:'mtf', conditions});
window.coopt.status(id);  // pending / complete / failed
const response = window.coopt.take(id);  // 完了後に一度取得
```

結果の受け取りまで同じタブを使います。同時に送信したジョブは受け付けた順に実行します。完了した未取得の結果は直近4件を保持します。通常の `run` は呼び出し元に直接結果を返します。

## ジョブの書式

`{"op":"catalog"}` で、現行版の操作例、コンソールのコマンド構文、解析ID、計算器ID、ビュー名を取得できます。単一の操作と `{"steps":[…]}` の両方を受け付けます。ジョブの先頭に `model` を渡すと画面にもその設計を読み込みます。編集と構成切り替えは開いている設計に反映されます。

| 操作 | 入力と結果 |
| --- | --- |
| command / configure / operand | `text` でシステムコンソールを実行、`id` で構成切り替え、`name` と `parameters` でオペランドの値を取得 |
| edit / save | `patch` にJSON Pointerの add・replace・remove・test を指定。save は保存可能な統合プロジェクトJSONを返す |
| mtf | ステップに `conditions` を指定。`model` を省略すると開いている設計を使用。像高・周波数別のMTFを返す |
| compute / analyze / optimize | compute は計算器IDとパラメータから数値を返す。analyze は解析IDの通常画面で計算し、数値系列・表・計算応答を返す。optimize はV／Sを含む現行設計で実行し、続けてsaveで結果を取得 |
| view / controls / set / click / key / pointer / wait / read | 同一ジョブ内でビューを開き、操作できる項目を調べて操作。read は表・系列、`images:true` で画像も取得 |
| import / export / file | import は `name` と `text` または `base64` でJSON・ZMX・OTXを取り込み。export の `format` は json、zmx、solid-stl、surface-stl、fcstd。file は画面の入力へ `inputs` 内の名前付きファイル（name、base64、任意のtype）を渡す |

ターゲットはCSSセレクターまたは `{"label":"表示名","index":0}`。解析・最適化の `options` は `[{"target":…,"value":…}]`。ステップの `pick` にJSON Pointerを指定すると必要な結果だけを返します。`output` を指定すると戻り値の `files` 内の同名キーに入ります。大きな数値配列はdtype・shape・base64付きです。成功は `ok:true`、失敗は `ok:false` と `error` で判定します。複数ステップの途中で失敗した場合、先に完了した編集は反映済みです。
