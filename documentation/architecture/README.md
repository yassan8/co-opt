# 01｜開発方針

実案件の光学判断を、保存したモデルと評価条件から再現できるようにする。焦点距離150 mmのレンズ反転比較とZ 28–400mmのMTF比較を、計算結果と条件の再現性を確認するケースに使う。

## 00｜運用・Codexへの依頼先

00は参照用の目次。方針・仕様とその経緯は01に残す。設計図の正本は [co-opt.c4](co-opt.c4)。手元の開発環境では検査後に `tools/development/generated/likec4/index.html` を開くと、サーバーなしで全図を参照できる。図を更新したら `npm --prefix tools/development run check -- architecture` で再生成する。

**担当が分かればそのチャットへ直接、判断に迷えば01へ。** 01は総合窓口としても使える。1つの依頼は、関連するファイルが複数あっても最初のチャットで調査・修正・検証・報告まで進める。別チャットへの自動転送や履歴共有は前提にしない。

| 主な目的 | 依頼先 | 依頼の例 |
| --- | --- | --- |
| 方針、優先順位、共通仕様、担当が不明 | 01 開発方針 | コンソールとCLIの両方で使う解析ジョブの仕様を決めたい。 |
| 計算結果の妥当性や計算式 | 02 光学計算 | Z 28–400mm望遠端のMTF差を調べ、モデルと瞳条件を固定して修正前後を比較して。 |
| CPU計算の高速化 | 03 CPU・Rayon | 同じ波面RMSを保って並列化し、事前に決めた許容差と処理時間を報告して。 |
| GPU実装 | 04 GPU・CubeCL | FFTの試作をCPUのFP64基準と比較して。 |
| 画面、システムコンソール、WASM | 05 Web・WASM | MTFの表をコンソールからCSV保存できるようにして。 |
| デスクトップアプリ固有の動作 | 06 Desktop・Tauri | 保存モデルを再度開いたときの設定復元を調べて。 |
| 外部プログラムやCodexとの接続 | 07 MCP・CLI | 同じジョブで複数のモデルを処理し、失敗したファイルを判別できるようにして。 |
| テストの仕組みや比較基準そのもの | 08 テスト・性能評価 | 波面RMSの基準モデルと許容差を決めて回帰試験に追加して。 |
| 配布や公開の作業 | 09 公開 | Pages公開前の検査を確認し、公開せずに結果を報告して。 |

依頼文は「何を判断したいか」「どのモデル・条件か」「何を確認できたら完了か」で十分。例は依頼文のサンプルで、実行指示ではない。毎回の検証は各担当が行う。共通の設計判断が変わったら、この文書と[LikeC4](co-opt.c4)に残す。作業開始時にリポジトリの場所、ブランチ、未コミット変更を確認し、別の作業ツリーの検査結果を混ぜない。

## 共通光学計算API

Web、Desktop、CLI、MCPが同じ意味の入力を渡し、同じ形式で計算条件と結果を受け取る。APIは処理とデータの契約を指し、WebはWASMバインディング、DesktopはWebView内の保存設計APIとTauri IPC、CLIとMCPはローカルの呼び出し口を利用する。

入力は保存モデルと構成、波長・重み、視野または実像高、開口、像面と焦点、波面基準と除去項、サンプリングを扱う。結果は値と単位、実際に適用した条件、実行バックエンド、警告やエラーを返す。最初は波面RMSとMTFで契約を固める。

### コマンドを作る人と実行する場所

1. **普段はWebのシステムコンソール。** 手書きの光学コマンド、JSON、またはAIの下書きを確認して実行する。計算はco-optが担当。実行後は生の結果JSONを保存できる。複数ステップも1つのジョブにできる。
2. **外部から繰り返す場合はCLI。** PythonやPowerShellからジョブとモデルを渡し、出力先と終了コードで処理を管理する。[CLI](../local-analysis.md) は共通APIを呼び、JSONとCSVを出力できる。
3. **Codexから直接ツールを呼ぶ場合はMCP。** 設計の確認や対応する計算を登録済みのツールで実行する。速度と精度は計算エンジン側で測る。

AIは任意の補助。コマンド作成だけなら、無料枠のあるチャットでも対応できる。機密のレンズ処方を送らず、必要な操作の定義だけを示す。例えば「この一覧にある操作だけで、開いている設計を変更せずにMTFを計算するJSONを作って。条件が不足していれば先に教えて」と依頼する。生成された操作、構成や単位、書き込みの有無を確認してから使う。PowerShellやPythonのコードを直接Webの入力欄に貼ることはできない。

[Web版コマンド](../web-commands.md)の `{"op":"catalog"}` で一覧を取得できる。`mtf` は共通の解析操作。`conditions` で計算条件を指定し、開いている設計またはステップに渡した `model` を評価する。製品固有の入力は検証用の `tests/fixtures/mtf-comparison/` に分け、コマンドの選択肢には含めない。

**CSVだけが必要な場合。** Webの単独MTFジョブの結果を「JSONを保存」でローカルの作業フォルダーに置き、同じ場所のPowerShellで次を実行できる。条件・スペクトルを含む元JSONは保管する。CSVは表の部分だけを取り出したものになる。

```powershell
$job = Get-Content -LiteralPath .\co-opt-result.json -Raw -Encoding utf8 | ConvertFrom-Json
if (-not $job.ok -or $job.results[0].op -ne 'mtf' -or -not $job.results[0].data.records) {
    throw 'MTFの結果を確認してください'
}
$job.results[0].data.records | Export-Csv -LiteralPath .\mtf.csv -NoTypeInformation -Encoding utf8 -NoClobber
```

今後はWebの表にも共通のCSV保存を追加する案を優先する。WebとCLIの全ジョブに互換性があるとは限らない。波面RMS・MTFは同じ条件で回帰試験を実行する。

## 実装状況

| 項目 | 実装を確認した範囲 | 次に確認・実装する範囲 |
| --- | --- | --- |
| Web・Desktop | 保存設計APIの波面RMS・MTFを両画面で同条件で照合。DesktopのRust IPCは2点像でも独立に照合。 | ネイティブ計算の保存モデル照合を増やす。 |
| CPU | Rustの倍精度計算、Rayonによる一部の並列処理、RustFFT、`rust-shared/` の共有コードがある。 | 実行環境に依存しない処理をRustの `co-opt-core` に段階的に集約し、FP64基準を固定する。 |
| CLI | `tools/cli/`。設計確認、波面RMS、MTFをJSON・CSVで出力。Node.js 24で動作し、AI契約は不要。 | 対応する操作を実案件に合わせて拡張する。 |
| MCP | `tools/mcp/`。同じ3操作を公式SDK経由で提供。任意の設計フォルダーで起動し、stdioで接続する。 | 現在のCodex設定は自動変更しない。新しいサーバーに切り替えたときに3操作が有効になる。 |
| GPU | CubeCLを使った共通GPU計算経路は導入方針。 | 大量光線とFFTを候補に、Windows/CUDA、Mac/Metal、ブラウザー/WebGPUの対応と精度・速度を個別に確認する。 |

## 08から始める自動検証と配布

LikeC4の「08・09｜検証と公開の自動化」（`automationFlow`）は、変更を検査する経路と、合格した成果物の公開先を示す。「01｜導入の優先順位」（`priorities`）で実装順を確認できる。Web・Desktop・CLI・MCPは `yassan8/co-opt` で管理する。

| 順 | 担当 | 完了の目安 |
| --- | --- | --- |
| 1 | 08 検証 | 導入済み。新規の型エラー、MTF 3,616値、波面RMS 4条件、統合28件、連続計算と干渉計など15件を検査する。 |
| 2 | 09 公開 | 導入済み。mainの必須チェックで失敗・未実行の検査を検出し、合格したWebビルドを再利用する。 |
| 3 | 07 CLI・MCP | 導入済み。保存した設計を共通APIで処理し、CLIとMCPの結果を照合する。 |
| 4 | 06 Desktop | 導入済み。Windows x64とMac（Apple Silicon）の実行ファイルを作り、両OSでWebViewとRustの計算を検証する。 |
| 5 | 05 Web | 導入済み。ヘルプから[ダウンロード](https://yassan8.github.io/co-opt/download/?lang=ja)へ進み、対応OS・利用方法・安定版の配布物を確認する。 |
| 6 | 09 配布 | 導入済み。手動実行で配布物を検査し、正式な版タグでGitHub Releasesへ自動配布する。 |

通常の開発でリリース用タグを自動発行しない。公開リポジトリの標準ランナーと手元のツールを使い、有料の署名・公証や外部AI契約は検証の前提にしない。個別の案件ファイルは公開テストに入れない。

## 機能追加・修正を各入口へ反映する仕組み

### 現状

[CI](../../.github/workflows/ci.yml) は `codex/**`・`main` へのpush、main宛てのPR、マージキュー、手動実行、`v` で始まるタグへのpushで起動する。[08の回帰試験](../../diagnostics/ci/README.md)、Rust、ガラス、実ブラウザー、構成・契約検査を実行し、`Co-opt verification` に集約する。構成図は `npm --prefix tools/development run check` で生成した後に `npm run verify:diagrams` で全ビューの表題と描画をオフラインで確認する。失敗、キャンセル、必須ジョブのスキップをすべて不合格として扱う。

[Desktop](../../.github/workflows/desktop.yml) はWindows x64のNSISインストーラーとMac arm64のアプリZIPを作る。Webと同じ実行で生成したWASM、JS、パッケージ定義のSHA-256を照合する。Desktopは専用のルートパスを使い、表と圧縮用のライブラリも同梱する。外部通信を遮断したブラウザーでも保存モデルを検証し、Desktopからの外部HTTP要求を検出する。Macはアドホック署名のみ。Windowsの証明書署名とAppleのDeveloper ID署名・公証は保留。

手元では `npm run build:desktop-ui` のあとに `npm run verify:desktop`。テスト専用の実行ファイルから製品と同じ画面とIPC登録を読み込み、非表示のWebView内で保存モデルのMTF 96値と波面RMS 4条件を検証する。別途、10 µm間隔の2点像をRustに直接渡し、0、25、50 lp/mmの2方向のMTFを理論値と照合する。ネイティブ計算の独立照合はこの2点像の試験に限る。

[Pages](../../.github/workflows/pages.yml) は合格したmainへのpushからのみ呼び出す。同じ実行で検査した `dist/` をそのまま渡す。mainの先頭が変わっていたら公開を中止する。公開後はWeb本体とダウンロード画面のHTML、WASMのSHA-256を実際の配信URLで再確認する。公開後の照合失敗は通知され、復旧は前の正常な変更を基に再検証する。

[配布画面](https://yassan8.github.io/co-opt/download/?lang=ja) は編集画面と独立したページ。GitHub Releasesの最新安定版に、Windows x64とMac arm64のDesktopおよびCLI・MCP、SHA-256一覧がそろっている場合だけ、選択したOS用のダウンロード先を表示する。未公開・情報の欠落・取得失敗時はWeb版とソースからの実行手順を案内する。設計データをGitHubに送る処理はない。

### 09 配布の条件

| きっかけ | 合格後の処理 |
| --- | --- |
| 開発ブランチ・PR・マージキュー | WebとDesktopを検査し、各OSでNode.js同梱のZIPを展開してCLI・MCPを試験する。 |
| mainへのpush | 検証済みのWebをPagesへ配信する。正式版のタグは作成しない。 |
| CIの手動実行 | Desktop 2点、CLI・MCP 2点、SHA256SUMS.txtを1日だけ保存する。Webの更新もリリースの作成も行わない。 |
| 正式な版タグのpush | 同じコミットのmain CIが合格済みで、タグと製品バージョンが一致する場合に限り、GitHub Releasesの下書きへ添付する。全ファイルとタグを再照合してから公開する。 |

[配布手順と障害時の確認](../distribution.md)に沿い、手動検証と正式版の指定を分ける。公式のMac配布対象はApple Siliconのみ。認証用の秘密鍵やAIのAPIキーは不要。

[mainの保護ルール](https://github.com/yassan8/co-opt/rules/29418354) に設定した必須ステータスはGitHub Actionsの `Co-opt verification`。通常は `codex/...` の変更をpushし、検査完了後、同じコミットを早送りするかPRで統合する。Web・Desktop・CLI・MCPの数値を固定モデルの同じ基準で照合する。

[共通の操作登録表](../../src/analysis/operation-schema.mjs) からWebの例、日本語名、CLIのヘルプ、MCPの公開名と入力形式を取り出す。[共通API](../../src/analysis/saved-design.mjs) は `inspect`、`wavefront-rms`、`mtf` に対応。追加するときは計算処理と数値試験を実装し、登録表に記載する。MCPの通信を使った検証も `npm run verify:local-api` で実行できる。

### ローカルで導入した検査

[tools/development](../../tools/development/) はアプリの依存関係と分けた開発用の環境。Node.js 24、Rust・Cargo、リポジトリ直下のTypeScript・tsxを使用する。初回のみアプリの依存関係が未導入なら直下で `npm ci`、続いて `npm ci --prefix tools/development --ignore-scripts --no-audit --no-fund` を実行する。通常の検査はリポジトリ直下で次の1行を使う。

```powershell
npm --prefix tools/development run check
```

| 個別実行時の末尾 | 入力と確認内容 |
| --- | --- |
| `-- architecture` | LikeC4で `documentation/architecture` の構文と参照を検証し、オフライン閲覧用のHTMLを生成。 |
| `-- workflows` | 必須ジョブの登録漏れやPagesの直接起動、検査済み成果物の取り違えを確認。 |
| `-- contracts` | Tauriの `optics.rs` から波面RMSの入出力を抽出し、SchemarsでJSON Schema、json-schema-to-typescriptで型を生成。ネイティブ項目名が `src/shared/contracts/optics.ts` にあるかを検査。 |
| `-- console` | 実装の `catalog()` で操作名と日本語名の対応、代表コマンドと計算器の登録を検査し、一覧と保存設計の操作スキーマをJSONで保存。 |

生成したファイルは `tools/development/generated/` に置き、Git管理から除外する。Nxはローカルで毎回実行し、Nx Cloudは使わない。これらの検査は型の完全一致、単位、光学性能の一致、全コマンドの実行、アプリへの自動組み込みまでは確認しない。Webには独自の任意項目があり、ネイティブのnullとTypeScriptの省略可能な値には差がある。

[追加のワークフロー](../../.github/workflows/development.yml)は、CIの呼び出しと手動実行で同じ検査を行う設定。配布処理は含めない。

### 次に導入する仕組み

| 変更したもの | 自動化する処理 | 開発者・Codexが確認すること |
| --- | --- | --- |
| 光学計算式 | 共通RustコードからWASMとネイティブ版を再ビルドし、各入口で同じ保存モデルを計算 | 基準値とのずれ、適用条件、計算方法の妥当性 |
| 解析機能・API項目 | Rustの型からJSON SchemaとTypeScript型を生成。登録表にある公開先に合わせてCLIヘルプ・MCPツール定義・仕様表を作る | 新しい計算と専用表示の実装、公開する操作、単位、既定値、旧モデルとの互換性 |
| 画面・個別操作 | 依存する製品を再ビルドし、実際の操作をテスト | 表示と操作の意味。共通画面ならWeb・Desktopの両方を確認 |

例として、波面RMSの出力に有効瞳点の割合を追加する場合、分母とゼロ件時の扱いを共通計算側で定める。各入口で項目名、単位、分母、値を照合する。旧モデルでも実行し、未対応の入口や空の結果があればPRに返す。新しい操作をMCPに公開するかは登録表で明示する。

1. **まず波面RMSで全件検証を通す。** CLI・MCPは同じリポジトリで検証する。Rustの型と操作の登録表を正本にして、ローカルとGitHub Actionsで同じ生成・検証コマンドを使う。生成済みファイルの差分、未登録の操作、単位の不一致を検出する。
2. **実行結果で反映を確認する。** 公開可能な基準モデルで、Web・Desktop・CLI・MCPの各対象から同じ条件で実行する。入口間の一致と、事前に決めた独立の基準値・許容差の両方を確認する。案件固有の設計はローカルで照合する。テスト未実行も集約判定に残し、合格した版の配布物を作る。
3. **ビルド時間が課題になったら対象を絞る。** Gitの差分と、Cargo・npmの依存関係から利用側をたどる。WASM生成やIPCなどパッケージ外の依存も登録する。共通部分、影響不明、配布前は全入口を検証する。

依存関係を管理する範囲が広がった段階で、[Nx affected](https://nx.dev/docs/features/ci-features/affected)による検証対象の絞り込みを判断する。

## 単一リポジトリの配置

Codexでは、以下の担当番号とフォルダを入口に変更範囲を決める。配置先候補は対象の移行を開始する時点で作る。

| 担当 | 現行の入口 | 移行後の配置候補 |
| --- | --- | --- |
| 01 開発方針 | `README.md`、`AGENTS.md`、`documentation/architecture/` | この配置を使用 |
| 02 光学計算 | `raytracing/`、`evaluation/`、`analysis/`、`src/shared/contracts/` | `crates/co-opt-core/`、`packages/optics-contract/` |
| 03 CPU | `rust-shared/`、`rust-wasm/src/`、`src-tauri/src/commands/` | `crates/co-opt-core/` 内のCPU実装 |
| 04 GPU | 既存のWASM経路と個別の実装から確認 | `crates/co-opt-gpu/` |
| 05 Web | `src/commands/`、`src/app/`、`main.ts`、`vite.config.ts`、`rust-wasm/` | `apps/web/`、`crates/co-opt-wasm/` |
| 06 Desktop | `src/desktop/`、`src-tauri/` | `apps/desktop/` |
| 07 MCP・CLI | `tools/cli/`、`tools/mcp/`、`tools/local/` | `src/analysis/` と操作定義を共有 |
| 08 テスト | `tests/`、`diagnostics/`、`Examples/` | 既存位置を使い、公開可能な照合ケースを追加 |
| 09 公開 | `.github/workflows/`、`scripts/release/`、`src/distribution/` | 配布名と受入条件を共通化し、Pagesと版タグの公開経路を個別に検証 |

### 移行順

1. **01** リポジトリの入口とLikeC4を同じ変更で更新し、作業番号からコードを見つけられるようにする。
2. **02・07・08** 波面RMSとMTFの契約を決め、CLI、MCP、既存のWebまたはDesktopの結果を保存モデルで照合する。Z 28–400mmはモデルと波長・像高・周波数・サンプリングを固定し、保存済み曲線を基準にする。
3. **03・05・06** 照合が通った処理を共通Rustコードに移す。ディレクトリを移動する変更ごとに、Vite、Tauri、診断、Actionsのパスを更新してビルドする。
4. **04・08・09** GPU候補を同じモデル・条件でFP64基準と比較し、数値差、有効光線数、初回と反復の時間を記録する。Windows・Mac・Webの配布は環境ごとに確認する。

## LikeC4

[モデルソース](co-opt.c4)をVS CodeのLikeC4プレビューで開くか、リポジトリ直下で実行します。

「01｜開発方針」から「00｜運用・Codexへの依頼先」と「コマンドと実行方法の選び方」を参照できます。「変更の自動反映案」を開くと、変更別の流れを確認できます。「定義から自動生成」「対象の入口を再構築」「反映漏れ・数値差を検査」からそれぞれの詳細図に移動できます。

```powershell
npm --prefix tools/development run check -- architecture
node tools/development/node_modules/likec4/bin/likec4.mjs start documentation/architecture --listen 127.0.0.1 --port 5194
```
