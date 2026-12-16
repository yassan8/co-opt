import { uiText } from '../shared/ui-language';

export type LayoutRange = { first: number; last: number | null };
export const allSurfaces: LayoutRange = { first: 0, last: null };

export function shownSurfaces(selection: LayoutRange, count: number) {
  if (count < 2) return null;
  const last = Math.min(count - 1, selection.last ?? count - 1);
  const first = Math.min(selection.first, last - 1);
  return first === 0 && last === count - 1 ? null : { first, last };
}

export function LayoutSurfaceRange({ rows, value, change }: {
  rows: any[];
  value: LayoutRange;
  change: (range: LayoutRange) => void;
}) {
  const n = rows.length;
  if (n < 2) return null;
  const range = shownSurfaces(value, n);
  const { first, last } = range ?? { first: 0, last: n - 1 };
  const names = rows.map((row, i) => {
    const kind = String(row?.['object type'] ?? row?.object ?? '').trim().toLowerCase();
    const label = kind === 'object' ? uiText('Object') : kind === 'image' ? uiText('Image')
      : kind === 'stop' ? uiText('Aperture stop') : String(row?.comment ?? '').trim();
    return 'S' + i + (label ? ' · ' + label : '');
  });
  return <>
    <div className="render-surface-range">
      <span>{uiText('Surface range')}</span>
      <button type="button" disabled={!range} onClick={() => change(allSurfaces)}>{uiText('All surfaces')}</button>
    </div>
    <label htmlFor="render-first-surface">{uiText('First surface')}</label>
    <select id="render-first-surface" value={first}
      onChange={event => change({ first: Number(event.target.value), last: last === n - 1 ? null : last })}>
      {names.map((name, i) => <option key={i} value={i} disabled={i >= last}>{name}</option>)}
    </select>
    <label htmlFor="render-last-surface">{uiText('Last surface')}</label>
    <select id="render-last-surface" value={last} onChange={event => {
      const next = Number(event.target.value);
      change({ first, last: next === n - 1 ? null : next });
    }}>
      {names.map((name, i) => <option key={i} value={i} disabled={i <= first}>{name}</option>)}
    </select>
    <span className="render-options-divider" />
  </>;
}
