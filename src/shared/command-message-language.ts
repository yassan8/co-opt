import { getUiLanguage, uiText } from './ui-language';

// Only complete, application-authored messages are matched. Captures retain input values.
const messages: ReadonlyArray<readonly [RegExp, string]> = [
  [/^数値が必要です: (.*)。式は未対応です。$/, 'Enter a number for $1. Expressions are unsupported.'],
  [/^有限の数値を指定してください: (.*)$/, 'Enter a finite number for $1.'],
  [/^波長 (.*) は単位が曖昧です。例: 50nm \/ 50um のように明示してください。$/, 'Specify units for wavelength $1, for example 50nm or 50um.'],
  [/^波長が範囲外です: (.*)。正の波長を nm \/ µm で指定してください。$/, 'Wavelength $1 is out of range. Enter a positive value in nm or µm.'],
  [/^面指定が不正です: (.*)。例: S1、S1\.\.3、SO、SI。$/, 'Invalid surface $1. Examples include S1, S1..3, SO and SI.'],
  [/^面範囲が不正です: (.*)$/, 'Invalid surface range: $1'],
  [/^面が範囲外です: (.*)。現在は S0〜S(\d+)（SI）。$/, 'Surface $1 is outside S0 to S$2 (SI).'],
  [/^引数の数が違います。(.*?)個指定してください。HELP で構文を確認できます。$/, 'Expected $1 argument(s). Use HELP for syntax.'],
  [/^(\w+) は単独で実行してください。$/, 'Run $1 by itself.'],
  [/^ヘルプが見つかりません: (.*)。COMPAT で対応範囲を確認できます。$/, 'No help for $1. Use COMPAT to check supported commands.'],
  [/^未対応のコマンド: (.*?)。候補: (.*)$/, 'Unknown command $1. Suggestions: $2'],
  [/^未対応のコマンド: (.*?)。HELP \/ COMPAT で対応範囲を確認できます。$/, 'Unknown command $1. Use HELP or COMPAT for supported commands.'],
  [/^ガラスが見つかりません: (.*)。例: .*$/, 'Unknown glass $1. Examples include N-BK7, NBK7, F2 and AIR. Custom glass definitions are unsupported.'],
  [/^保存後の面データが入力内容と一致しません: (.*)。変更を取り消しました。$/, 'Surface data did not match after saving: $1. The change was reversed.'],
  [/^現在面: (.*)$/, 'Current surface: $1'],
  [/^絞り: (S\d+)$/, 'Stop: $1'],
  [/^波長 \[µm\]: (.*)$/, 'Wavelengths [µm]: $1'],
  [/^波長重み: (.*)$/, 'Wavelength weights: $1'],
  [/^基準波長は 1〜(\d+) の整数です。$/, 'Choose a primary wavelength index from 1 to $1.'],
  [/^基準波長: (.*)$/, 'Primary wavelength: $1'],
  [/^(\w+) は正の値にしてください。$/, '$1 must be positive.'],
  [/^近軸自動合焦: (.*)$/, 'Paraxial autofocus: $1'],
  [/^省略入力: 半径 \[mm\]$/, 'Abbreviated input: radius [mm]'],
  [/^省略入力: 曲率 \[1\/mm\]$/, 'Abbreviated input: curvature [1/mm]'],
  [/^(INS|DEL) (\S+) · (\d+)面$/, '$1 $2 · $3 surface(s)'],
];

export function commandMessage(label: string): string {
  const translated = uiText(label);
  if (translated !== label || getUiLanguage() !== 'en') return translated;
  for (const [pattern, replacement] of messages) {
    if (pattern.test(label)) return label.replace(pattern, replacement);
  }
  return label;
}
