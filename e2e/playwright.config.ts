import { defineConfig, devices } from '@playwright/test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const PORT = 3100;

export default defineConfig({
  testDir: './specs',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: [
    ['list'],
    ['html', { open: 'never' }],
    ['json', { outputFile: 'test-results/results.json' }],
  ],
  use: {
    baseURL: `http://localhost:${PORT}`,
    // CI retries, so trace the retry; locally there are no retries, so keep the trace of any failure.
    trace: process.env.CI ? 'on-first-retry' : 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  // Must exceed two 3s poll cycles so cross-user sync assertions can retry long enough.
  expect: {
    timeout: 7000,
    // Absolute pixel budget, not a ratio: 0.2% of a 1280x800 page is ~2000 px, enough to hide a
    // recoloured button label. 100 px absorbs anti-aliasing noise only. Baselines are per-OS (darwin).
    toHaveScreenshot: { maxDiffPixels: 100 },
  },
  projects: [
    // Functional suite on both desktop engines.
    { name: 'chromium', testIgnore: [/(mobile|visual)\.spec\.ts/, /specs\/api\//], use: { ...devices['Desktop Chrome'] } },
    { name: 'webkit', testIgnore: [/(mobile|visual)\.spec\.ts/, /specs\/api\//], use: { ...devices['Desktop Safari'] } },
    // HTTP only (no browser): contract, concurrency and persistence tests against the real server.
    { name: 'api', testMatch: /specs\/api\/.*\.spec\.ts/ },
    // Touch + small viewports, Android-ish (Chromium) and iOS-ish (WebKit).
    { name: 'mobile-chrome', testMatch: /mobile\.spec\.ts/, use: { ...devices['Pixel 7'] } },
    { name: 'mobile-safari', testMatch: /mobile\.spec\.ts/, use: { ...devices['iPhone 14'] } },
    // Pixel comparisons: one engine, fixed viewport, motion off, so baselines stay deterministic.
    {
      name: 'visual',
      testMatch: /visual\.spec\.ts/,
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' },
    },
  ],
  // Fresh production build on its own port with a throwaway DB; never touches dev data.
  webServer: {
    command: 'npm start',
    cwd: '..',
    url: `http://localhost:${PORT}/api/health`,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      PORT: String(PORT),
      DB_PATH: join(tmpdir(), `shoplist-e2e-${process.pid}.db`),
      ENABLE_TEST_API: '1',
      // The shared server takes hundreds of requests per minute from one IP (parallel tests).
      // Rate-limit behaviour is tested on private servers (specs/api/ratelimit.spec.ts).
      RATE_LIMIT: 'off',
    },
  },
});
