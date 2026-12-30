# 09｜配布手順

ソース、Web、インストーラー、CLI・MCPを同じリポジトリで管理する。普段の更新ではmain合格後にWebだけを配信する。正式版を出すと決めた時だけ、メンテナーが版タグを指定する。

## 公開せずに配布物を検査する

1. [ActionsのCI](https://github.com/yassan8/co-opt/actions/workflows/ci.yml)で「Run workflow」を選び、対象ブランチのコミットを確認して実行する。GitHub CLIでは `gh workflow run ci.yml --repo yassan8/co-opt --ref main`。ブランチ名は検証対象に合わせる。
2. `Co-opt verification` と `Verify release files` が成功し、Pagesと `Publish the checked release` が実行されていないことを確認する。
3. `release-set-<実行回>` を取得して展開する。Actionsでの保持は1日。公開リポジトリの成果物に非公開の設計・設定・認証情報を含めない。手動検査は公開版やリリース下書きを作成しない。

| 中身 | Windows x64 | Mac（Apple Silicon） |
| --- | --- | --- |
| Desktop | `co-opt-desktop-<版>-windows-x64-setup.exe` | `co-opt-desktop-<版>-macos-arm64.zip` |
| [CLIとMCP](local-analysis.md) | `co-opt-cli-mcp-<版>-windows-x64.zip` | `co-opt-cli-mcp-<版>-macos-arm64.zip` |

同じフォルダーに4ファイルの `SHA256SUMS.txt` がある。WindowsではPowerShellの `Get-FileHash -Algorithm SHA256 -LiteralPath <ファイル名>` の結果を該当行と照合する。Macでは4ファイルがそろった場所で `shasum -a 256 -c SHA256SUMS.txt` を実行できる。署名とハッシュの役割は異なる。Windowsの証明書署名、AppleのDeveloper ID署名と公証は保留。Macアプリはアドホック署名。OSが警告する場合は提供元を確認し、端末の保護設定に従う。

## 自動で確認する内容

- [CI](../.github/workflows/ci.yml)でRustと型、共通API、LikeC4、[光学の回帰試験](../diagnostics/ci/README.md)を検査する。WebとDesktop、CLI・MCPには同じ実行のWASMを渡す。
- [各OSのビルド](../.github/workflows/desktop.yml)で、Tauriの画面とRust IPC、パッケージ内の実行形式とアーキテクチャを検査する。CLI・MCPはNode.js 24を同梱し、ZIPを展開してコマンドとstdio通信を試験する。[Windows x64とApple SiliconのCLI](architecture/cli-native.md)はRust実行ファイルと依存物の許諾文を同梱し、25視野の波面RMS、鏡映対称性の有無での数値照合、SLSQPの採択値、ブラウザを使わない直接実行を検査する。WindowsではGPUを使えない場合のCPU計算も検査する。GPUを実際に使ったかはCUDA対応実機で別に確認する。環境にインストール済みのAIクライアントや有料のAPIは使わない。
- [配布物の照合](../scripts/release/manifest.mjs)で両OSの版、コミット、光学エンジン、ファイル名、サイズ、SHA-256を確認する。同じワークフローの同じ実行回からだけ集める。再実行時は「Re-run all jobs」で全体をやり直す。
- [配布画面](https://yassan8.github.io/co-opt/download/?lang=ja)はGitHub Releasesの最新安定版を参照し、必要な配布物の名前・URL・ハッシュを確認する。正式版がないときはWebとソースからの手順を案内する。

## 正式版の公開

1. `src-tauri/tauri.conf.json` のバージョンを `X.Y.Z` 形式で決め、Rustパッケージとロックファイルの版を合わせる。配布条件、依存ライブラリの表記、変更点、対象OSを確認する。既存の公開版の上書きや巻き戻しは行わない。
2. 対象をmainに統合し、同じコミットのCIとPagesの配信後照合まで成功したことを確認する。上記の手動検査で対象ファイルを試す。
3. 正式公開の判断後、そのコミットに一致する `vX.Y.Z` タグを指定してpushする。タグは自動作成しない。タグの実行でもビルドと検査をやり直す。手動実行と同一のバイナリになることは前提にしていない。
4. [公開処理](../scripts/release/publisher.mjs)がリポジトリ、版、タグの参照先、mainの成功履歴を確認し、下書きに4ファイルとSHA-256一覧を添付する。GitHub側のサイズとダイジェスト、タグを再確認してから公開し、公開結果を配布画面と同じ規則で検査する。書き込み権限は公開ジョブに限定する。

## 失敗した場合

失敗したジョブ、コミット、実行回を確認する。配布前に不一致があれば公開を止める。アップロード中の失敗で下書きが残った場合は、内容を調査するまで保留する。既存リリースや下書きを自動削除しない。公開後の確認で失敗した場合は公開済みの可能性があるため、GitHub ReleasesとWebの両方を確認する。訂正は新しい版で行う。
