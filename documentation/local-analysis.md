# 保存設計の解析を自動化する

保存したco-optのJSONを `inspect` で確認してから、同じ設計と条件を使って計算する。CLIとMCPサーバーはPC上で動作する。CLIにAIの契約は不要。MCPでは接続するクライアントの利用条件を確認し、モデル名や計算結果を共有してよい範囲のフォルダーを選ぶ。

| 操作 | Web・CLI | MCP |
| --- | --- | --- |
| 構成、面数、視野数、波長、入射瞳径、参照球の確認 | `inspect` | `coopt_inspect_design` |
| 波面RMSと有効サンプル数 | `wavefront-rms` | `coopt_wavefront_rms` |
| 像高別のサジタル・タンジェンシャルMTF | `mtf` | `coopt_mtf` |

## 配布ZIPから試す

[ダウンロード画面](https://yassan8.github.io/co-opt/download/?lang=ja)に安定版がある場合は、Windows x64またはMac（Apple Silicon）の「CLI・MCPサーバー」を選ぶ。SHA-256を照合してZIP全体を展開し、ターミナルで `co-opt-cli-mcp` フォルダーに移動する。Node.js 24は同梱。別途のNode.js、npm、Webサーバー、AI契約は不要。未公開の場合は次のソース版を使用する。

```powershell
.\co-opt.cmd inspect --model examples/model.json
.\co-opt.cmd wavefront-rms --model examples/model.json --conditions examples/wavefront.json --out wave.csv
.\co-opt.cmd mtf --model examples/model.json --conditions examples/conditions.json --out mtf.json
```

Macは各行の先頭の `.\co-opt.cmd` を `./co-opt` に変更する。この例は同梱の公開モデル用である。自分の設計では必ず `inspect` の出力を確認し、条件を合わせる。

MCPで使う場合は `codex.example.toml` を参照し、同梱の実行ファイル、サーバー、読み取り対象のフォルダーの絶対パスを自分の環境に合わせる。既存の設定は自動変更しない。

## ソースから試す

Node.js 24を使用する。ターミナルでリポジトリ直下に移動し、初回に `npm ci` で依存関係を準備する。次の例は公開テストモデルを使用する。MTFの全条件の計算には数分かかる。

```powershell
$example = 'tests/fixtures/mtf-comparison'
node --import tsx tools/cli/main.mjs inspect --model "$example/model.json"
node --import tsx tools/cli/main.mjs wavefront-rms --model "$example/model.json" --conditions "$example/wavefront.json" --out wavefront.csv
node --import tsx tools/cli/main.mjs mtf --model "$example/model.json" --conditions "$example/conditions.json" --out mtf.json
```

`--conditions` にはファイル名かJSONを指定する。`--out` を省略すると標準出力へ書き出す。`--format csv` でCSVを選べる。結果ファイルの拡張子は `.json` か `.csv`。成功時は終了コード0、失敗時は1。既存ファイルの上書きは行わない。入力の識別にはJSONファイルのSHA-256を使う。計算条件やスペクトル、診断を保存するときはJSONを残す。

## 条件と単位

- 設計ファイルは50 MiBまでの通常のJSONファイル。編集中の変更は保存してから読み直す。Webでは[コンソール](web-commands.md)から編集中の設計を指定できる。
- 波面の [条件例](../tests/fixtures/mtf-comparison/wavefront.json) は1始まりの `field`、nm単位の `wavelengthNm`、格子辺長 `gridSize` を指定する。格子の範囲は17～2049、省略時は1025。最大24条件。構成IDを省くと保存されたアクティブ構成を使う。保存像面を使用し、再合焦しない。
- `exit-pupil` と `image-sphere` は生のOPDのRMS。`optalix-direct` は有効点の平均を除いたRMS。参照球半径は保存値または指定した `referenceSphereRadiusMm` を使い、不明なら計算を止める。波長別に異なる半径を推定で補わない。基準を省略した場合、有効な保存・指定半径があれば `optalix-direct`、それ以外は `exit-pupil` になる。
- [MTF条件例](../tests/fixtures/mtf-comparison/conditions.json) の焦点距離と像高はmm、周波数はlp/mm、単色波長はnm。`source` は保存した光源の重みを使用する。像高を `atan(像高 / 焦点距離)` でY方向の画角に換算する。別の設計を評価するときは焦点距離をその設計に合わせる。

## MCPで接続する

ホストから標準入出力で直接起動する。ソース版は以下のようにプロジェクトを作業フォルダーとして指定する。パスは自分の環境に合わせる。

```toml
[mcp_servers.co-opt]
command = "node"
args = ["--import", "tsx", "tools/cli/main.mjs", "mcp", "--root", "C:/optics/designs"]
cwd = "C:/optics/co-opt"
```

各ツールの `path` に指定するのは `--root` 内の設計の絶対パス。省略した場合のルートはプロセスの作業フォルダー。波面の `conditions` は配列、MTFはオブジェクト。サーバーの標準出力はMCP専用で、診断は標準エラー出力に送る。自動でAIアカウントを作成したり、既存のクライアント設定を書き換えたりしない。

## 開発時の確認

`npm run verify:local-api` で実際のCLIとMCPを起動し、同じ入力から返るJSONを照合する。公開設計の波面4条件とMTF 96値は[08の基準](../diagnostics/ci/README.md)とも照合する。操作の追加時は [登録表](../src/analysis/operation-schema.mjs)、[共通API](../src/analysis/saved-design.mjs)、CSV表の列、試験をそろえる。
