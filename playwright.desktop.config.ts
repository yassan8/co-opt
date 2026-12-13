import { defineConfig } from '@playwright/test';
import web from './playwright.ci.config';

const baseURL = 'http://127.0.0.1:5289/';
export default defineConfig({
  ...web,
  projects: [{ name: 'desktop-offline', testMatch: ['ci-optics.spec.ts'] }],
  use: { ...web.use, baseURL, serviceWorkers: 'block' },
  outputDir: 'node_modules/.cache/co-opt-offline',
  webServer: {
    command: 'npm run preview -- --mode desktop --outDir dist-desktop --host 127.0.0.1 --port 5289 --strictPort',
    url: baseURL, reuseExistingServer: false, timeout: 60_000,
  },
});
