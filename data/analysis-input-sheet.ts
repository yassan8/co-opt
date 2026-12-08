import type { SheetProps } from '../src/ui/components/LensSheet';

// Each mounted source or field window owns its table controller and view.
type InputSheet = SheetProps & { dataRevision: number };
const snapshots = new WeakMap<HTMLElement, InputSheet>();
const changed = 'coopt:input-sheet-changed';

export function publishInputSheet(host: HTMLElement, sheet: InputSheet) {
  snapshots.set(host,sheet);
  host.dispatchEvent(new Event(changed));
}

export function readInputSheet(host: HTMLElement | null) {
  return host ? snapshots.get(host) : undefined;
}

export function subscribeInputSheet(host: HTMLElement | null, listener: ()=>void) {
  host?.addEventListener(changed,listener);
  return ()=>host?.removeEventListener(changed,listener);
}
