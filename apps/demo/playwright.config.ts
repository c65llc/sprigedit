import { defineConfig, devices } from '@playwright/test';

const PORT = 4317;

// The suite runs against the production build under `vite preview`, so it
// exercises what an embedder ships: the built wasm asset, the code split, and
// the Content-Security-Policy the build writes into each page.
export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env['CI'],
  retries: 0,
  reporter: process.env['CI'] ? 'github' : 'list',
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    // Even lines rest on how an engine wraps at a space, so all three run them.
    { name: 'firefox', use: { ...devices['Desktop Firefox'] }, testMatch: 'reading.spec.ts' },
    { name: 'webkit', use: { ...devices['Desktop Safari'] }, testMatch: 'reading.spec.ts' },
  ],
  webServer: {
    command: `pnpm run build && pnpm exec vite preview --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: !process.env['CI'],
    timeout: 120_000,
  },
});
