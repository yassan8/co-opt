# Glass catalog migration · 2026-12-13

## 日本語

- 解析 → ガラスエディタを追加。複製・個人登録・編集・削除・取込とバックアップに対応。ガラスマップはメーカー別。再配布許諾を確認できなかった従来の相対価格とメーカー直接資料から作成した表を廃止。
- [RefractiveIndex.INFO v2026-05-24](https://github.com/polyanskiy/refractiveindex.info-database/tree/aa6abb827d852dac62e30a3add14a4bf1b49c176) の OHARA 410、SCHOTT 156、HOYA 190、HIKARI 363、SUMITA 176、CDGM 314 件と SiO₂/Malitson を使用。各硝種の出典はエディタから参照可能。
- 旧版と C・d・F・g 線の屈折率を比較した最大絶対差は K-SFLDn3 0.00009148、K-GIR79 0.00345745、H-LaK61 0.00002671、H-LaK67 0.00001126、H-ZLaF56B 0.00005422。S-LAH71 は 9.46×10⁻¹⁰ 以下。SILICA は 5.33×10⁻⁶ 以下。SF5・SF10 は SCHOTT を明示し、4波長で差なし。
- 従来の全銘柄との互換性はありません。旧表の名称と標準表の一致は空白と大小文字を無視して942/1,070件です。メニュー外の資料では J-SFH4、J-LASFH16HS、S-NPH 7、S-TIH53WN が未収録です。使用権のあるデータを登録してから再計算してください。旧形式の資料は現行プロジェクトへの変換も必要です。

## English

- Added Analysis → Glass editor with personal copies, editing, deletion, import and backup. The map distinguishes manufacturers. Removed the unverified relative-price feature and tables derived from direct manufacturer materials.
- The pinned upstream release includes 1,609 optical entries across six manufacturers plus SiO₂/Malitson. Each record links to its source. The maximum absolute changes at C, d, F and g for K-SFLDn3, K-GIR79, H-LaK61, H-LaK67 and H-ZLaF56B are 0.00009148, 0.00345745, 0.00002671, 0.00001126 and 0.00005422 respectively. SILICA changes by up to 0.00000533. SCHOTT SF5 and SF10 agree at these lines.
- 942 of 1,070 legacy names match the standard tables after case and space normalization. J-SFH4, J-LASFH16HS, S-NPH 7 and S-TIH53WN occur in off-menu fixtures and are unavailable. Supply authorized data before recalculating. Legacy file formats may require separate conversion.

## Reproducible builds

Node 22 and npm. Use `npm ci` to install the locked packages and run the catalog preparer. For an existing ZIP set `RII_ZIP` to its absolute path before installation, for example `$env:RII_ZIP='C:\path\to\rii-v2026-05-24.zip'` in PowerShell. Dependency installation still requires the npm cache or network. Use the official [tag ZIP](https://codeload.github.com/polyanskiy/refractiveindex.info-database/zip/refs/tags/v2026-05-24). The ZIP must retain its Git commit comment. The script checks a SHA-256 digest over sorted relative paths and individual file SHA-256s, record counts per maker and the exact generated JSON. Distribution compression and root directory spelling may differ. A verified generated file may be reused offline without setting RII_ZIP.

In a Git checkout, run `npm run glass:audit`, `npm run test:glass`, `node --import tsx diagnostics/coherent-dispersion-verification.mjs` and `npm run build:pages`. CI and Pages run the audit. Rust/WASM and desktop receive wavelength-specific indices via the shared application path. When changing versions, review the upstream license, sources, ranges, collisions, project regressions and hashes first. Keep source archives, user backups, generated coefficients and dist out of Git. Distribute the generated browser assets with [notices](../public/legal/third-party.txt). See the [English guide](manual/en/source-code.html) or [日本語](manual/ja/source-code.html).
