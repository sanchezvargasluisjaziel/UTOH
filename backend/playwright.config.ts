import { defineConfig } from '@playwright/test';
import { SUFIJO_PARTE, URL_E2E } from './e2e/estado.js';

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  globalSetup: './e2e/preparar.ts',
  workers: 1,
  fullyParallel: false,
  timeout: 120_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  // Capturas y trazas van a carpetas que git ignora (test-results/ y playwright-report/).
  outputDir: `./test-results${SUFIJO_PARTE}`,
  use: {
    baseURL: URL_E2E,
    actionTimeout: 15_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
});
