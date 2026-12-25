import { defineConfig, devices } from '@playwright/test';

// Room for the editor at its default 1200 × 768, so it draws at 100%.
const viewport = { width: 1280, height: 768 };

// The web build (`npm run test:e2e`): the amp as the Pages site plays it, below
// /Centish/ like GitHub Pages, with the browser's layout, input and Web Audio.
// All of it in Chromium, and the impulse responses in Firefox and WebKit too:
// browsers differ in picking a file. `npm run build:web` first.
export default defineConfig({
  testDir: './e2e/web',
  forbidOnly: !!process.env['CI'],
  retries: process.env['CI'] ? 1 : 0,
  reporter: process.env['CI'] ? [['list'], ['github']] : 'list',
  use: {
    baseURL: 'http://localhost:4174/Centish/',
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        viewport,
        // Its fake capture device (a periodic beep) stands in for a microphone.
        launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
      },
    },
    { name: 'firefox', testMatch: 'ir.spec.ts', use: { ...devices['Desktop Firefox'], viewport } },
    { name: 'webkit', testMatch: 'ir.spec.ts', use: { ...devices['Desktop Safari'], viewport } },
  ],
  webServer: {
    command: 'node tools/serve-web.mjs 4174 Centish',
    url: 'http://localhost:4174/Centish/',
    reuseExistingServer: !process.env['CI'],
  },
});
