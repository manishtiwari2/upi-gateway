import { defineConfig, devices } from '@playwright/test';
import { API_ENV, API_URL, MOCK_PHONEPE_PORT, MOCK_PHONEPE_URL, WEB_PORT, WEB_URL } from './env';

// Prerequisites: Postgres running (docker compose up -d) and the API built
// (`pnpm build`). The web app is rebuilt here because NEXT_PUBLIC_API_URL is
// baked in at build time and must point at the e2e API port.
export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  // Tests share one machine and run in two projects at once; the default 5 s is too tight for a login + redirect.
  expect: { timeout: 20_000 },
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  globalSetup: './global-setup.ts',
  use: {
    baseURL: WEB_URL,
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
  ],
  webServer: [
    {
      command: 'node mock-phonepe.mjs',
      url: `${MOCK_PHONEPE_URL}/health`,
      env: { MOCK_PHONEPE_PORT: String(MOCK_PHONEPE_PORT) },
      reuseExistingServer: false,
      timeout: 30_000,
    },
    {
      command: 'node dist/main.js',
      cwd: '../apps/api',
      url: `${API_URL}/v1/health`,
      env: API_ENV,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: `npx next build && npx next start -p ${WEB_PORT}`,
      cwd: '../apps/web',
      url: WEB_URL,
      env: { NEXT_PUBLIC_API_URL: API_URL },
      reuseExistingServer: false,
      timeout: 240_000,
    },
  ],
});
