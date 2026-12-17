import { defineConfig } from '@playwright/test';

// Only exercise the dist that we are about to deploy. Never reuse a running development server.
const baseURL = 'http://127.0.0.1:5288/co-opt/';
const chromium = process.platform !== 'win32' || process.env.COOPT_CHROMIUM === '1';
export default defineConfig({
  testDir: './tests',
  testMatch: ['mtf-browser-workers.spec.ts', 'ci-optics.spec.ts', 'ci-download.spec.ts', 'optimizer-render-policy.spec.ts', 'optimizer-controls.spec.ts', 'history-actions.spec.ts', 'execution-panels.spec.ts', 'analysis-layout.spec.ts',
    'requirement-cases.spec.ts','phone-layout.spec.ts','diagram-target.spec.ts','analysis-ui.spec.ts','surface-editor.spec.ts','analytics.spec.ts','mdi-layout.spec.ts','layout-image-height.spec.ts','sag.spec.ts','project-tabs.spec.ts'],
  forbidOnly: true,
  workers: 1,
  retries: 0,
  reporter: 'list',
  timeout: 180_000,
  expect: { timeout: 20_000 },
  outputDir: 'node_modules/.cache/co-opt-playwright',
  use: {
    baseURL, headless: true, locale:'en-US',
    browserName:'chromium', channel: chromium ? undefined : 'msedge',
    trace: 'retain-on-failure', screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'npm run preview -- --host 127.0.0.1 --port 5288 --strictPort',
    url: baseURL, reuseExistingServer: false, timeout: 60_000,
  },
});
