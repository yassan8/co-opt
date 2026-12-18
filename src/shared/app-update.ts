import { mdiMessage } from '../app/EditorDialog';
import { requestCalculationRefresh } from '../../utils/local-storage-gateway';
import { uiText } from './ui-language';

const title = 'co-opt update';
const busy = 'Please finish the current operation, then check for updates again.';
const networkError = 'Could not load the update. Your design is still open. Try again from Help.';
const saveError = 'Cannot preserve the current design in this tab. Save it to a file before updating.';
const base = new URL(import.meta.env.BASE_URL, location.href);

function programUrl(raw: string): boolean {
  const url = new URL(raw, base);
  if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) return false;
  const path = url.pathname.slice(base.pathname.length);
  return path === '' || path === 'index.html' || path === 'themes/dark.css' ||
    /^(assets|rust-wasm\/pkg)\/[\w./-]+\.(?:m?js|wasm|css)$/.test(path);
}

function release(doc: Document) {
  const meta = (name: string) => doc.querySelector<HTMLMetaElement>('meta[name="' + name + '"]')?.content;
  const scripts = [...doc.querySelectorAll<HTMLScriptElement>('script[type=module][src]')]
    .map(el => el.getAttribute('src') || '').filter(url => url && programUrl(url)).sort();
  const styles = [...doc.querySelectorAll<HTMLLinkElement>('link[rel=stylesheet], #coopt-theme, link[rel=modulepreload]')]
    .map(el => el.getAttribute('href') || '').filter(url => url && programUrl(url));
  const build = meta('coopt-build');
  const compute = (meta('coopt-compute-assets') || '').split(/\s+/).filter(Boolean);
  if (!build || !scripts.length || !compute.some(url => url.endsWith('.wasm')) || !compute.every(programUrl)) {
    throw new Error('Incomplete release');
  }
  return {
    id: [build, ...scripts].join('|'),
    urls: [...new Set([...scripts, ...styles, ...compute].map(raw => new URL(raw, base).href))],
  };
}

// GitHub Pages may share an origin with other applications. Never clear the
// origin's storage, registrations or cookies, even for an explicit refresh.
async function evictOldPrograms(): Promise<void> {
  if ('serviceWorker' in navigator) {
    const registrations = await navigator.serviceWorker.getRegistrations();
    await Promise.all(registrations.filter(r => r.scope === base.href).map(r => r.unregister()));
  }
  if (!('caches' in window)) return;
  for (const name of await caches.keys()) {
    const cache = await caches.open(name);
    const entries = (await cache.keys()).filter(entry => programUrl(entry.url));
    await Promise.all(entries.map(entry => cache.delete(entry)));
  }
}

async function downloadPrograms(urls: string[], signal: AbortSignal): Promise<void> {
  await Promise.all(urls.map(async url => {
    const res = await fetch(url, { cache: 'reload', mode: 'same-origin', redirect: 'error', signal });
    if (!res.ok || /text\/html/i.test(res.headers.get('content-type') || '')) throw new Error('Bad response');
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (!bytes.length || (url.endsWith('.wasm') && !WebAssembly.validate(bytes))) {
      throw new Error('Invalid program');
    }
  }));
}

function showProgress(): HTMLDialogElement {
  const dialog = document.createElement('dialog');
  dialog.className = 'win-mdi-prompt';
  dialog.setAttribute('aria-label', uiText(title));
  dialog.addEventListener('cancel', e => e.preventDefault());
  const line = document.createElement('p');
  line.setAttribute('role', 'status');
  line.textContent = uiText('Refreshing calculation files…');
  dialog.append(line);
  document.body.append(dialog);
  dialog.showModal();
  return dialog;
}

export function installVersionUpdatePrompt(): void {
  if (!import.meta.env.PROD || window !== window.top || /\bcoopt_\w+_window=1\b/.test(location.search)) return;
  const w = window as Window & {
    __cooptVersionWatcherInstalled?: boolean;
    __cooptMainReady?: boolean;
    __cooptCanSaveForUpdate?: () => boolean;
    __cooptSaveForUpdate?: () => void;
    __cooptUpdateNavigating?: boolean;
  };
  if (w.__cooptVersionWatcherInstalled || !document.querySelector('meta[name="coopt-build"]')) return;
  w.__cooptVersionWatcherInstalled = true;
  // A partial deployment must not keep the rest of the editor from booting.
  let current: ReturnType<typeof release>;
  try { current = release(document); } catch { return; }
  const ready = () => w.__cooptMainReady && w.__cooptCanSaveForUpdate?.() && w.__cooptSaveForUpdate;
  // A file import can briefly finish before its table projections settle.
  // Allow these writes to finish, but never interrupt an optimizer.
  const waitForEditor = async () => {
    const end = Date.now() + 2500;
    while (!ready() && Date.now() < end) {
      await new Promise(resolve => window.setTimeout(resolve, 100));
    }
    return ready();
  };
  let dismissed = '';
  let checking = false;
  let deferred = 0;

  const check = async (manual = false) => {
    if (checking || w.__cooptUpdateNavigating) return;
    clearTimeout(deferred);
    // Do not steal focus from an active edit or an auxiliary dialog.
    const editing = () => [document, ...Array.from(document.querySelectorAll('iframe'), f => f.contentDocument)]
      .some(doc => doc?.querySelector('dialog[open],input:focus,textarea:focus,[contenteditable=true]:focus'));
    const defer = () => { deferred = window.setTimeout(() => void check(), 30_000); };
    checking = true;
    let accepted = false;
    let error = networkError;
    let progress: HTMLDialogElement | undefined;
    const controller = new AbortController();
    const timeout = () => window.setTimeout(() => controller.abort(), 30_000);
    let timer = 0;
    try {
      if (!manual && (document.hidden || !ready() || editing())) return defer();
      const url = new URL(location.href);
      // Do not submit or re-import a shared prescription on a program refresh.
      url.searchParams.delete('compressed_data');
      if (/^#!?(?:[^&]*&)*compressed_data=/.test(url.hash)) url.hash = '';
      url.searchParams.set('__coopt_vcheck', String(Date.now()));
      timer = timeout();
      const result = await fetch(url, { cache: 'no-store', mode: 'same-origin', signal: controller.signal });
      if (!result.ok) throw new Error('Version check failed');
      const latest = release(new DOMParser().parseFromString(await result.text(), 'text/html'));
      clearTimeout(timer);
      const changed = latest.id !== current.id;
      if (!manual && (!changed || dismissed === latest.id)) return;
      if (!manual && (document.hidden || !ready() || editing())) return defer();
      if (!await waitForEditor()) { await mdiMessage({title, message: busy}); return; }

      accepted = await mdiMessage({
        title, accept: 'OK',
        message: changed
          ? 'A new version is available. We recommend clearing the calculation cache. OK keeps your design and settings, clears old results and reloads co-opt.'
          : 'You have the latest version. Clear the calculation cache and reload? Your design and settings will be kept.',
      });
      if (!accepted) { dismissed = latest.id; return; }
      progress = showProgress();
      if (!await waitForEditor()) {
        progress.remove();
        await mdiMessage({title, message: busy});
        return;
      }
      timer = timeout();
      await evictOldPrograms();
      await downloadPrograms(latest.urls, controller.signal);
      error = saveError;
      await window.systemRequirementsEditor?.flushPendingEdits?.();
      const save = await waitForEditor();
      // Do not yield between the final checkpoint and navigation.
      if (!save) throw new Error('Editor not ready');
      save();
      requestCalculationRefresh();
      const next = new URL(url);
      next.searchParams.delete('__coopt_vcheck');
      next.searchParams.set('v', String(Date.now()));
      w.__cooptUpdateNavigating = true;
      location.replace(next.href);
    } catch {
      w.__cooptUpdateNavigating = false;
      progress?.remove();
      if (manual || accepted) await mdiMessage({title, message: error});
    } finally {
      clearTimeout(timer);
      controller.abort();
      checking = false;
      if (!w.__cooptUpdateNavigating) progress?.remove();
    }
  };
  window.addEventListener('coopt:check-update', () => void check(true));
  window.setTimeout(() => void check(), 30_000);
  window.setInterval(() => void check(), 5 * 60_000);
}
