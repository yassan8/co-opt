import { uiText } from '../../shared/ui-language';

// Same visual vocabulary as co-film. Keep the glyph separate from the localized name.
const glyphs = {
  layers: 'M10 2 18 6 10 10 2 6Z M2 10 10 14 18 10 M2 14 10 18 18 14',
  sheet: 'M2 3H18V17H2Z M2 7H18 M2 12H18 M8 7V17',
  chart: 'M3 3V17H18 M5 13 9 7 13 11 18 3',
  terminal: 'M2 4H18V16H2Z M6 8 8 10 6 12 M11 12H14',
};

export type NavigatorIcon = keyof typeof glyphs;

export function NavigatorLabel({ icon, label }: { icon: NavigatorIcon; label: string }) {
  return (
    <span className="win-tree-item-label">
      <svg aria-hidden="true" focusable="false" width="16" height="16" viewBox="0 0 20 20"
        fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
        <path d={glyphs[icon]} />
      </svg>
      <span>{uiText(label)}</span>
    </span>
  );
}
