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
  const plot = (target as Window & { Plotly?: any }).Plotly;
  if (plot?.relayout) doc.querySelectorAll('.js-plotly-plot').forEach(element => {
    void syncPlotScene(plot, element).catch(error => console.warn('Could not update plot appearance', error));
  });
}

export function setDarkMode(dark: boolean, target: Window = window) {
  try { target.localStorage.setItem(preference, String(dark)); } catch { /* Session only. */ }
  apply(target, dark);
}

export function subscribeAppearance(listener: () => void) {
  window.addEventListener(changeEvent, listener);
  return () => window.removeEventListener(changeEvent, listener);
}

// WebGL axes are painted into a canvas. Relayout changes colours without
// replacing trace arrays or resetting a plot's current camera or axis ranges.
const lightScenes = new WeakMap<HTMLElement, Record<string, unknown>>();
async function syncPlotScene(plot: any, element: any) {
  if (!element?.layout?.scene || !element.isConnected) return;
  const dark = element.ownerDocument.documentElement.classList.contains('dark-mode');
  const previous = lightScenes.get(element);
  if (dark === !!previous) return;
  const updates: Record<string, unknown> = {};
  if (dark) {
    const original: Record<string, unknown> = {};
    const scene = element.layout.scene;
    const paint = (key: string, old: unknown, color: string) => {
      original[key] = old ?? null;
      updates[key] = color;
    };
    paint('scene.bgcolor', scene.bgcolor, '#192331');
    for (const axis of ['xaxis', 'yaxis', 'zaxis']) {
      for (const [property, color] of Object.entries({
        color: '#e0e8f2', backgroundcolor: '#223043', gridcolor: '#435267', zerolinecolor: '#8798ae',
      })) paint(`scene.${axis}.${property}`, scene[axis]?.[property], color);
    }
    lightScenes.set(element, original);
  } else {
    Object.assign(updates, previous);
    lightScenes.delete(element);
  }
  await plot.relayout(element, updates);
}

export async function drawThemeAwarePlot(plot: any, element: HTMLElement, traces: any[], layout: any, config: any) {
  await plot.newPlot(element, traces, layout, config);
  lightScenes.delete(element);
  await syncPlotScene(plot, element);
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
