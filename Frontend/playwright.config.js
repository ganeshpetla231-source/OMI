import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests/offline',
  fullyParallel: false,
  reporter: 'list',
  timeout: 30_000,
  use: {
    ...devices['Desktop Chrome'],
    channel: 'msedge',
    baseURL: 'http://127.0.0.1:5173',
    serviceWorkers: 'block'
  },
  webServer: {
    command: 'npm run dev',
    cwd: '..',
    url: 'http://127.0.0.1:5173/api/health/database',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000
  }
});
