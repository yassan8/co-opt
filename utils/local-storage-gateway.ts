import { withoutCalculationResults } from './calculation-state';

// A design belongs to the tab and its MDI frames. Local storage is the last
// recovery copy for a newly opened workbench, never a live source in another tab.
// Native desktop windows use their existing webview synchronization instead.
const projectKeys = new Set([
  'systemConfigurations', 'sourceTableData', 'objectTableData', 'OpticalSystemTableData',
  'meritFunctionData', 'systemRequirementsData', 'systemData', 'loadedFileName', 'loadedFileWarn',
]);
const messageKeys = new Set([
  'coopt.renderSyncRequest', 'coopt.optimizeProgress', 'coopt.optimizeRowsSync', 'coopt.systemDataText',
  'lastWavefrontSnapshot', 'lastPsfMeta', 'lastPsfError',
]);
const inputKey = (key: string) => key.startsWith('coopt.analysisInput.activeSourceSet.') ||
  key.startsWith('coopt.analysisInput.activeFieldSet.');
const tabKey = (key: string) => projectKeys.has(key) || messageKeys.has(key) || inputKey(key);
const initialized = 'coopt.tabProject.v1';
type TabStore = { area?: Storage; fallback: Map<string, string>; channelId: string };
let active: TabStore | null | undefined;

function put(store: TabStore, key: string, value: string | null) {
  try {
    if (store.area) {
      if (value === null) store.area.removeItem(key);
      else store.area.setItem(key, value);
      store.fallback.delete(key);
      return;
    }
  } catch {
    // A large lens or render message may exceed the session quota. Never
    // silently serve a stale value, or switch to another tab's design.
    try { store.area?.removeItem(key); } catch { /* storage unavailable */ }
  }
  if (value === null) store.fallback.delete(key);
  else store.fallback.set(key, value);
}

const calculationBuild = 'coopt.calculationBuild.v1';
const refreshRequested = 'coopt.refreshCalculations.v1';

// Run before ANY table, score listener or optimizer reads this tab. A first
// load from the previous (unversioned) app also invalidates derived fields.
// Never treat the current tab's recovery copy as input to an existing tab.
function initializeCalculationState(store: TabStore, owner: Window): void {
  const area = store.area;
  const build = owner.document.querySelector?.<HTMLMetaElement>('meta[name="coopt-build"]')?.content;
  if (!area || !build) return;
  try {
    if (area.getItem(calculationBuild) === build && !area.getItem(refreshRequested)) return;
    for (const key of [...messageKeys, 'coopt.requirementScoreSync']) {
      area.removeItem(key);
      try { owner.localStorage.removeItem(key); } catch { /* Optional legacy copy. */ }
    }
    for (const key of ['systemConfigurations', 'systemRequirementsData']) {
      const saved = store.fallback.get(key) ?? area.getItem(key);
      if (saved == null) continue;
      const clean = withoutCalculationResults(key, saved);
      if (clean === saved) continue;
      // Replace in-place only. A failed write must leave the recovery data intact.
      area.setItem(key, clean);
      store.fallback.delete(key);
      try {
        if (owner.localStorage.getItem(key) === saved) owner.localStorage.setItem(key, clean);
      } catch { /* Another tab may have a more recent recovery copy. */ }
    }
    area.setItem(calculationBuild, build);
    area.removeItem(refreshRequested);
  } catch {
    // Restricted storage: keep the original design and retry on next load.
  }
}

// The live editor may contain more data than the browser could persist.
// Do not navigate when even one part of this project exists only in RAM.
export function requestCalculationRefresh(): void {
  const store = tabStore();
  const area = store?.area;
  if (!area || !area.getItem(initialized) ||
      [...store.fallback.keys()].some(key => projectKeys.has(key) || inputKey(key))) {
    throw new Error('Project is not persisted in this tab');
  }
  const saved = JSON.parse(area.getItem('systemConfigurations') || 'null');
  if (!saved?.configurations?.some((cfg: {id: unknown}) => String(cfg.id) === String(saved.activeConfigId))) {
    throw new Error('Active configuration is not persisted');
  }
  area.setItem(refreshRequested, '1');
  if (area.getItem(refreshRequested) !== '1') throw new Error('Session storage is unavailable');
}

function tabStore(): TabStore | null {
  if (active !== undefined) return active;
  if (typeof window === 'undefined' || !window.document || (window as any).__TAURI_INTERNALS__) return null;
  let owner: Window = window;
  try {
    if (window.top && window.top.location.origin === location.origin) owner = window.top;
    if (/\bcoopt_\w+_window=1\b/.test(owner.location.search) && owner.opener?.location.origin === location.origin) {
      owner = owner.opener;
    }
  } catch { /* Cross-origin embedding has its own session. */ }
  // WKWebView installs Tauri in the main frame only. Its MDI frames must
  // follow the same live Desktop store, including after a project reload.
  if ((owner as any).__TAURI_INTERNALS__) return null;
  const host = owner as Window & { __cooptTabProject?: TabStore };
  if (host.__cooptTabProject) {
    // Use the frame's own Storage handle to let the parent receive its events.
    // A detached analysis window must instead use the opener's partition.
    const shared = host.__cooptTabProject;
    try {
      if (owner === window.top && shared.area) return active = { ...shared, area: window.sessionStorage };
    } catch { /* use the owner's store */ }
    return active = shared;
  }
  // sessionStorage may be copied on tab duplication. Keep the live channel
  // identity on the owning window so duplicated tabs never share an update.
  const channelId = globalThis.crypto?.randomUUID?.() ?? Date.now()+'-'+Math.random();
  const store: TabStore = {fallback: new Map(), channelId};
  active = host.__cooptTabProject = store;
  try {
    store.area = owner.sessionStorage;
    if (store.area.getItem(initialized)) {
      initializeCalculationState(store, owner);
      return store;
    }
    store.area.setItem(initialized, '1');
  } catch { store.area = undefined; }
  // Import once, before any per-table writes. Do not replay old render or
  // optimization messages. A missing key after initialization means empty.
  try {
    // A Storage adapter may support getItem without exposing enumerable keys.
    for (const key of projectKeys) {
      const value = localStorage.getItem(key);
      if (value !== null) put(store, key, value);
    }
    for (const key of Object.keys(localStorage)) {
      if (inputKey(key)) put(store, key, localStorage.getItem(key));
    }
  } catch { /* storage disabled */ }
  initializeCalculationState(store, owner);
  return store;
}

export function projectChannelName(name: string): string {
  const store = tabStore();
  return store ? name + '.' + store.channelId : name;
}

export function isOtherTabProjectEvent(event: StorageEvent): boolean {
  return !!event.key && tabKey(event.key) && !!event.storageArea && !!tabStore() &&
    event.storageArea === localStorage;
}

export function storageGetItem(key: string): string | null {
  try {
    const store = tabKey(key) && tabStore();
    if (store) return store.fallback.get(key) ?? store.area?.getItem(key) ?? null;
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function storageSetItem(key: string, value: string): void {
  const store = tabKey(key) && tabStore();
  if (store) put(store, key, value);
  try { localStorage.setItem(key, value); } catch { /* optional recovery copy */ }
  if ((key === 'systemConfigurations' || key === 'sourceTableData') && typeof window !== 'undefined') {
    try { window.dispatchEvent(new Event('coopt:glass-check')); } catch { /* no DOM */ }
  }
}

export function storageRemoveItem(key: string): void {
  const store = tabKey(key) && tabStore();
  if (store) put(store, key, null);
  try { localStorage.removeItem(key); } catch { /* optional recovery copy */ }
}
