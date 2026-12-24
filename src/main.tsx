import { OpticsChart } from './shared/optics-chart';
import { webCommands } from './commands/web-api.mjs';
import { uiText } from './shared/ui-language';
import { installUsageHost } from './desktop/usage';
import { DesktopPrivacy } from './app/DesktopPrivacy';
import { installVersionUpdatePrompt } from './shared/app-update';
import React from "react";
import ReactDOM from "react-dom/client";
import App from "./app/App";
import "./app.css";
import { installAppearance } from "./shared/appearance";
import "../core/undo-history.ts";
Object.assign(window, { OpticsChart });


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

  const root = ReactDOM.createRoot(container);
  // Removing an MDI iframe destroys its document without a React update.
  // The parent is still alive and would retain callbacks from every closed
  // editor. Unmount here so every effect can release its host subscriptions.
  if (window.parent !== window || window.opener) {
    window.addEventListener('pagehide', event => {
      if (!event.persisted) root.unmount();
    });
  }
  if (import.meta.env.MODE === 'desktop') installUsageHost();
  root.render(
    <React.Suspense fallback={<div role="status">{uiText('Loading...')}</div>}>
      <App />
      {import.meta.env.MODE === 'desktop' && window.self === window.top && <DesktopPrivacy />}
    </React.Suspense>
  );
  if (import.meta.env.MODE !== 'desktop') {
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
