import { appendFileSync } from 'node:fs';

export function appendSummary(markdown) {
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown + '\n\n', 'utf8');
  }
}

export function typeReport(total, added, fixed) {
  return [
    '### TypeScript',
    '',
    '| 診断の合計 | 新規 | 解消 | 判定 |',
    '| ---: | ---: | ---: | --- |',
    '| ' + [total, added, fixed, added ? '不合格' : '新規なし'].join(' | ') + ' |',
    '',
    '既存の診断は基準に記録済み。新しい診断が1件でもあれば停止します。',
  ].join('\n');
}

export function opticsReport({ wavefront, mtf, phase }, limits) {
  // Include only known condition identifiers and numerical results. Keep
  // diagnostic text in the log, out of GitHub Markdown.
  const sci = n => n.toExponential(4);
  const rows = ['### 08 光学回帰試験', ''];
  if (phase) rows.push('**未合格**　' + phase + 'で停止。失敗したステップのログを確認してください。', '');
  if (mtf) {
    rows.push('| 比較対象 | 検査数 | 最大絶対差 | 許容差 |', '| --- | ---: | ---: | ---: |',
      '| MTF | ' + mtf.comparedValues + ' | ' + sci(mtf.maxAbsoluteDifference) + ' | ' + mtf.tolerance + ' |', '');
  }
  if (wavefront.length) {
    rows.push('**照合済みの波面RMS**　550 nm、格子33×33、保存像面、出射瞳基準、除去なし。単位は波長。', '',
      '| 構成 | Field | 有効点 | 基準RMS | 計算RMS | 絶対差 | OPD再集計との差 |',
      '| ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
    for (const { configurationId, field, valid, expectedRms, rmsWaves, difference, rawDifference } of wavefront) {
      rows.push('| ' + [configurationId, field, valid, expectedRms.toFixed(10), rmsWaves.toFixed(10),
        sci(difference), sci(rawDifference)].join(' | ') + ' |');
    }
    rows.push('', '許容差は基準RMSに対して ' + limits.wave + ' waves、OPD再集計に対して ' + limits.reconstructed
      + ' waves。有効点数は完全一致。');
  }
  return rows.join('\n');
}
