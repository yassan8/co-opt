import { defineConfig } from '@playwright/test';
import web from './playwright.ci.config';

const { channel, ...common } = web.use ?? {};
const baseURL = 'http://127.0.0.1:5289/';
const testMatch = [
  'ci-optics.spec.ts', 'optimizer-double-gauss.spec.ts', 'optimization-debug.spec.ts', 'execution-panels.spec.ts', 'surface-editor.spec.ts','afocal.spec.ts',
  'lens-drawing.spec.ts', 'iso12233.spec.ts', 'requirement-cases.spec.ts',
  'desktop-usage.spec.ts','settings-tabs.spec.ts','interferogram.spec.ts','layout-navigation.spec.ts', 'map-palette.spec.ts', 'zernike.spec.ts', 'geometric-mtf.spec.ts',
];
export default defineConfig({
  ...web,
  projects: [
    { name: 'desktop-offline-chromium', testMatch, use: { channel } },
    { name: 'desktop-offline-webkit', testMatch, use: { browserName: 'webkit' } },
  ],
  use: { ...common, baseURL, serviceWorkers: 'block' },
  outputDir: 'node_modules/.cache/co-opt-offline',
  webServer: {
    command: 'npm run preview -- --mode desktop --outDir dist-desktop --host 127.0.0.1 --port 5289 --strictPort',
    url: baseURL, reuseExistingServer: false, timeout: 60_000,
  },
});
