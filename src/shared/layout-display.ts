export type LayoutDisplay = { background: string; front: boolean };
const key = 'coopt.layout.display';
const event = 'coopt:layout-display';
let temporary: LayoutDisplay | undefined;

export function readLayoutDisplay(): LayoutDisplay {
  if (temporary) return temporary;
  try {
    const value = JSON.parse(localStorage.getItem(key) || '{}');
    return {background: /^#[0-9a-f]{6}$/i.test(value.background) ? value.background : '', front: value.front === true};
  } catch {
    return {background:'', front:false};
  }
}

export function setLayoutDisplay(value: LayoutDisplay) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    temporary = undefined;
  } catch { temporary = value; }
  window.dispatchEvent(new Event(event));
}

export function subscribeLayoutDisplay(onChange: () => void) {
  const storage = (e: StorageEvent) => {
    if (e.key === key || e.key === null) { temporary = undefined; onChange(); }
  };
  window.addEventListener(event, onChange);
  window.addEventListener('storage', storage);
  return () => {
    window.removeEventListener(event, onChange);
    window.removeEventListener('storage', storage);
  };
}
