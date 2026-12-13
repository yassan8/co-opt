import { OpticsChart } from './shared/optics-chart';
import { webCommands } from './commands/web-api.mjs';
import { uiText } from './shared/ui-language';
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./app/App";
import "./app.css";
import { installAppearance } from "./shared/appearance";
import "../core/undo-history.ts";
Object.assign(window, { OpticsChart });

function initializeGA(measurementId: string): void {
  const w = window as any;
  if (w.__cooptGaInitialized) return;
  w.__cooptGaInitialized = true;

  const script = document.createElement("script");
  script.async = true;
  script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(measurementId)}`;
  document.head.appendChild(script);

  w.dataLayer = w.dataLayer || [];
  w.gtag = w.gtag || function (...args: any[]) { w.dataLayer.push(args); };
  w.gtag("js", new Date());
  w.gtag("config", measurementId);
}

function installProductionAnalytics(): void {
  if (import.meta.env.PROD) {
    // Run GA only in production builds (yassan8.github.io)
    initializeGA("G-JCN7K04XZY");
  }
}

function installVersionUpdatePrompt(): void {
  if (!import.meta.env.PROD) return;
  const w = window as any;
  if (w.__cooptVersionWatcherInstalled) return;
  w.__cooptVersionWatcherInstalled = true;

  const collectVersionedAssets = (doc: Document): string[] => {
    try {
      const scripts = Array.from(doc.querySelectorAll('script[type="module"][src]'))
        .map((el) => String((el as HTMLScriptElement).getAttribute('src') || '').trim())
        .filter((src) => src !== '')
        .map((src) => {
          try {
            return new URL(src, window.location.href).pathname;
          } catch (_) {
            return src;
          }
        })
        .filter((path) => path.includes('/assets/') && /-[A-Za-z0-9_-]+\.js$/i.test(path))
        .sort();
      const theme = doc.querySelector<HTMLLinkElement>('link#coopt-theme');
      if (scripts.length && theme) scripts.push(theme.getAttribute('href') || '');
      return scripts;
    } catch (_) {
      return [];
    }
  };

  const currentKey = collectVersionedAssets(document).join('|');
  if (!currentKey) return;

  const checkForUpdate = async () => {
    if ((window as any).__cooptVersionPromptDone) return;
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('__coopt_vcheck', String(Date.now()));
      const res = await fetch(url.toString(), { cache: 'no-store' });
      if (!res.ok) return;
      const html = await res.text();
      if (!html) return;

      const parsed = new DOMParser().parseFromString(html, 'text/html');
      const latestKey = collectVersionedAssets(parsed).join('|');
      if (!latestKey || latestKey === currentKey) return;

      (window as any).__cooptVersionPromptDone = true;
      const reloadNow = window.confirm(uiText('A new version is available. Reload now?'));
      if (reloadNow) {
        const latest = new URL(window.location.href);
        latest.searchParams.set('v', String(Date.now()));
        window.location.replace(latest.href);
      }
    } catch (_) {
      // ignore update check failures
    }
  };

  setTimeout(() => {
    void checkForUpdate();
  }, 30_000);
  setInterval(() => {
    void checkForUpdate();
  }, 5 * 60 * 1000);
}

const notifyMainModuleLoaded = () => {
  try {
    (window as any).__cooptMainModuleLoaded = true;
    window.dispatchEvent(new CustomEvent("coopt:main-module-loaded"));
  } catch (e) {
    console.warn("[src/main.tsx] Failed to dispatch coopt:main-module-loaded", e);
  }
};

const notifyMainModuleFailed = (error: unknown) => {
  try {
    (window as any).__cooptMainLoadError = String((error as any)?.message || error || "unknown");
    window.dispatchEvent(new CustomEvent("coopt:main-load-failed", {
      detail: { message: (window as any).__cooptMainLoadError }
    }));
    console.warn("[src/main.tsx] Dispatched coopt:main-load-failed");
  } catch (_) {
    // ignore
  }
};

const bootReactApp = () => {
  const container = document.getElementById("react-root");

  if (!container) {
    throw new Error("Missing #react-root container in index.html");
  }

  const w = window as any;
  if (w.__cooptReactRootMounted) return;
  w.__cooptReactRootMounted = true;

  ReactDOM.createRoot(container).render(
    <React.Suspense fallback={<div role="status">{uiText('Loading...')}</div>}>
      <App />
    </React.Suspense>
  );
  if (import.meta.env.MODE !== 'desktop') {
    installProductionAnalytics();
    installVersionUpdatePrompt();
  }

  // Notify main.ts that React has been mounted
  w.__cooptReactMounted = true;
  window.dispatchEvent(new CustomEvent('coopt:react-mounted'));
};

if (window === window.top) Object.defineProperty(window, 'coopt', {value:webCommands, configurable:true});
installAppearance();
bootReactApp();

// Load the legacy main module after first paint so startup UI is not blocked.
import("../main.ts").then(() => {
  notifyMainModuleLoaded();
}).catch(error => {
  console.error("[src/main.tsx] Failed to load main.ts:", error);
  notifyMainModuleFailed(error);
});
