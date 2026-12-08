# ブラウザーで使う co-opt コマンド

Web版のシステムコンソールの「コマンド」には、光学コマンドとJSONを同じ入力欄に入力できます。JSONを貼り付けて「実行」または Enter を押すと、結果欄からJSONをコピー・保存できます。Shift+Enter で改行します。「履歴」で直近に実行したJSONを選ぶと、その結果を再計算せずに表示できます。「リファレンス」の「JSONのコマンド一覧」を選ぶか、Web版のURLに `?commands` を付けると、一覧を取得するリクエストが入力されます。計算中はブラウザーのタブを開いたままにしてください。

## レンズ群を前後反転する

「設計意図」→「レンズデータエディタ」で、面一覧の下にある操作行で「面を削除」の右の「レンズフリップ…」を押します。開始面と終了面を指定して「レンズを反転」を押します。面番号をクリックし、末尾の面番号を Shift＋クリックして範囲を先に選ぶこともできます。コンソールでは、同じ光学系を選んで `S2..S4 FLIP` を単独で実行します。どちらも現在の構成のS2からS4を両端を含めて反転します。取り消しは `UNDO` です。

対象は中心系の順次透過面です。面順・曲率・非球面のサグの向きと、群内の各区間の媒質・厚みが反転します。群の直後の間隔と媒質はその位置を保ちます。

## 自然言語で非球面の設計候補を比較する

順次光学系の構成を選び、システムコンソールに次の指示を直接入力します。球面または奇数次非球面で使用できます。

> 第1面のA3とA5だけを動かして、550 nm・Field 1の波面RMSを下げ、焦点距離の変化は±0.1 mm以内

ブラウザー連携では同じ文を `await window.coopt.run(text)` または `{op:'design-intent', text}` で渡せます。面番号、波長、Field番号、焦点距離の許容差を指定できます。追加の目的・制約を解釈できないときはエラーを返します。

結果は `results[0].data` にあります。`before` と `after` にA3・A5、波面RMS（waves）、有効焦点距離（mm）、`checks` に各要件の合否、`passed` に総合判定が入ります。波面は指定波長で33×33の瞳格子を取り、ピストンを除いて比較します。元の構成は選択されたままです。合格した候補は `candidateConfiguration.id` で開けます。改善しなかった場合は `passed: false` と `candidateConfiguration: null` を返します。

## 最初のMTF比較

```json
{"op":"mtf","example":"z28-400"}
```

実行中は像高の計算点の完了数と総数が表示されます。この例では広角端と望遠端の合計226点です。途中で止めるときは「キャンセル」を押します。完了すると結果欄に全1,808行が入ります。

CLIと同じ WO 2023/090050 A1 実施例1の保存処方（Git `44d463c3`、半開口修正前）と条件を使います。編集中の設計を切り替えずに、ブラウザーのWeb Workerが全点を再計算します。`results[0].data.records` の各行は構成ID、像高（mm）、画角（度）、計算法、スペクトル、瞳分割、周波数（lp/mm）、sagittal・tangential の無次元MTFです。任意の処方では `example` の代わりに `model` と `conditions` をこのステップに指定します。`model` を省略するとアクティブな設計を使います。波長条件は nm、解決後の個別スペクトル線は µm です。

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
const {id} = window.coopt.submit({op:'mtf',example:'z28-400'});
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
| compute / analyze / optimize | compute は計算器IDとパラメータから数値を返す。analyze は解析IDの通常画面で計算し、数値系列・表・計算応答を返す。optimize はV／Sを含む現行設計で実行し、続けてsaveで結果を取得 |
| view / controls / set / click / key / pointer / wait / read | 同一ジョブ内でビューを開き、操作できる項目を調べて操作。read は表・系列、`images:true` で画像も取得 |
| import / export / file | import は `name` と `text` または `base64` でJSON・ZMX・OTXを取り込み。export の `format` は json、zmx、solid-stl、surface-stl、fcstd。file は画面の入力へ `inputs` 内の名前付きファイル（name、base64、任意のtype）を渡す |

ターゲットはCSSセレクターまたは `{"label":"表示名","index":0}`。解析・最適化の `options` は `[{"target":…,"value":…}]`。ステップの `pick` にJSON Pointerを指定すると必要な結果だけを返します。`output` を指定すると戻り値の `files` 内の同名キーに入ります。大きな数値配列はdtype・shape・base64付きです。成功は `ok:true`、失敗は `ok:false` と `error` で判定します。複数ステップの途中で失敗した場合、先に完了した編集は反映済みです。
