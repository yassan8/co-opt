const preference = 'coopt.darkMode';
const changeEvent = 'coopt:appearance-changed';
const installed = new WeakSet<HTMLElement>();

export function readDarkMode(target: Window = window): boolean {
  try { return target.localStorage.getItem(preference) === 'true'; }
  catch { return target.document.documentElement.classList.contains('dark-mode'); }
}

function apply(target: Window, dark: boolean) {
  const doc = target.document;
  doc.documentElement.classList.toggle('dark-mode', dark);
  doc.body?.classList.toggle('dark-mode', dark);
  target.dispatchEvent(new Event(changeEvent));
}

export function setDarkMode(dark: boolean, target: Window = window) {
  try { target.localStorage.setItem(preference, String(dark)); } catch { /* Session only. */ }
  apply(target, dark);
}

export function subscribeAppearance(listener: () => void) {
  window.addEventListener(changeEvent, listener);
  return () => window.removeEventListener(changeEvent, listener);
}

export async function drawThemeAwarePlot(plot: any, element: HTMLElement, traces: any[], layout: any, config?: any) {
  await plot.render(element, traces, layout, config);
}

/** Each workspace, iframe and legacy popup owns its document and storage listener. */
export function installAppearance(target: Window = window) {
  const doc = target.document;
  // document.open() can reuse a Document but replaces the root and removes its listeners.
  if (installed.has(doc.documentElement)) return;
  installed.add(doc.documentElement);
  if (target !== window && !doc.getElementById('coopt-theme')) {
    doc.body?.classList.add('coopt-legacy-window');
    const sheet = window.document.querySelector<HTMLLinkElement>('#coopt-theme');
    if (sheet) {
      const link = doc.createElement('link');
      link.id = sheet.id;
      link.rel = 'stylesheet';
      link.href = sheet.href;
      doc.head.appendChild(link);
    }
  }
  const sync = () => apply(target, readDarkMode(target));
  target.addEventListener('storage', event => {
    if (event.key === preference || event.key === null) sync();
  });
  target.addEventListener('pageshow', sync);
  Object.assign(target, { __cooptSetDarkMode: (enabled: boolean) => setDarkMode(enabled, target) });
  sync();
}
