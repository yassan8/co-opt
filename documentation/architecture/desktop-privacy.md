# 05・06｜利用状況の共有

v0.1.10から、Windows x64 と Mac Apple Silicon の配布版で、初回の起動時に利用状況の共有を選ぶ。以前のバージョンから更新した場合も、選択が保存されていなければ一度確認する。初期状態では送信しない。［共有しない］や Esc でも光学機能はすべて使える。

［設定］→［プライバシー］のチェックを外すと送信を停止する。撤回すると端末の計測用IDを破棄し、再度同意した場合は別のIDを発行する。過去に送った記録は削除しない。選択はTauriのアプリデータ内の `usage-consent-v1.txt` に保存する。レンズのJSON、共有リンク、別のPCには引き継がない。

## Google Analyticsで確認する

従来のWeb版と同じGA4の測定IDを使う。標準のプラットフォーム分類ではWebViewもウェブに含まれ得るため、［イベント名］で区別する。Web版とDesktop版の起動の比較には、次の先頭2行だけを使用する。自動収集のイベントや解析画面の再描画を起動に数えない。

| イベント | 数えている操作 |
| --- | --- |
| `web_start` | 公開Webのメイン画面を開いた回数。ローカル、除外指定、自動試験、子画面を除く |
| `desktop_start` | 同意済みのDesktopで計測を開始した回数。初回同意・再同意を含む |
| `desktop_tool_open` | 解析画面や最適化画面などを開いた回数。開いている画面へのフォーカス移動は除く |
| `desktop_analysis` | 共通の実行記録がある解析の処理終了。自動計算を含む。光学配置の自動再描画、図面やSAGなど独立した画面の処理時間は含めない |
| `desktop_optimize` | 最適化の処理終了。反復ごとには送らない |

GA4の［リアルタイム］で対象イベントを開くとパラメータを確認できる。探索やレポートで詳しく分ける場合は、既存の定義と重複しないことを確かめ、［管理］→［カスタム定義］で次の必要な項目をイベントスコープのカスタムディメンションに登録する。[Google公式手順](https://support.google.com/analytics/answer/14239696?hl=ja)

| パラメータ | 集計の使い方 |
| --- | --- |
| `coopt_platform` | web / desktop。Web版とデスクトップ版の区別 |
| `coopt_os`、`coopt_version` | Windows / macOS と配布バージョン |
| `coopt_feature` | OPD、スポット、最適化などの固定名 |
| `coopt_method` | 最適化手法。kkt-sqp、slsqp、kkt（AL＋Gauss–Newton）、lm、cd、global-search、global-sqp、global-al、global-lm など |
| `coopt_engine` | 計算結果に残る実績。native、rayon、cubecl-cuda、cuda-oxide、cuda-cufft、mixed-gpu、rust-wasm、javascript、unknown |
| `coopt_duration` | 1秒未満、1〜5秒未満、5〜30秒未満、30〜120秒未満、120秒以上 |
| `coopt_outcome` | completed、partial、cancelled、failed。失敗率は同じ種類の完了記録を分母として、停止や部分完了を分けて扱う |

利用者数は同意し、ネットワーク接続のある環境での参考値。共有の切替、再インストール、Cookie制限によって変わる。Cookieの使用が制限されたWebViewでは、計測用IDをGoogleタグに渡さずCookieなしの計測を使う。GA4の処理条件によりレポートに反映されないことがある。実行時間は区分だけを記録するため、詳細な性能評価には[実機ベンチマーク](native-validation.md)を使う。

## 送信する情報を制限する仕組み

- Desktopで同意するまで、計測用ページもGoogleタグも読み込まない。読み込み不能なら光学処理を継続する。端末に後送用の記録は保存しない。CLI、MCP、検証用アプリでは同意済みの設定を流用しない。
- 計測専用の [v1ページ](../../usage/v1.html) はGitHub Pagesで配信し、Desktopから別オリジンの制限付きフレームで開く。Googleタグは作業画面に挿入しない。広告の利用は無効。通信先のGitHubとGoogleにIPアドレス、ブラウザー情報などが伝わる。
- 起動時に端末で生成したランダムID、OS種別、バージョンだけを検査して渡す。計算終了時は[固定の分類表](../../src/shared/usage-schema.ts)で5つの番号に変換し、受信側でも範囲を検査する。ファイル名、パス、設計値、波長・視野・光学性能、処方、コマンド、エラーの本文、画面タイトル、実際の設計URLは渡さない。
- 撤回時は送信経路と未送信分を破棄し、再同意しても撤回前の計算記録は使用しない。分類表は互換性のため追記だけにする。既存番号の意味を変えるときはURLも更新し、従来版のページを保持する。
- [同意・撤回のテスト](../../tests/desktop-usage.spec.ts)と[分類のテスト](../../tests/execution.test.mjs)では外部への実送信を行わない。[Web版のテスト](../../tests/analytics.spec.ts)では除外設定と起動イベントを検査する。
