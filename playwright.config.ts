import { defineConfig, devices } from '@playwright/test';

// The web build in Chromium (`npm run test:e2e`): the amp as the Pages site
// plays it, below /Centish/ like GitHub Pages, with the browser's layout,
// input and Web Audio. `npm run build:web` first.
export default defineConfig({
  testDir: './e2e/web',
  forbidOnly: !!process.env['CI'],
  retries: process.env['CI'] ? 1 : 0,
  reporter: process.env['CI'] ? [['list'], ['github']] : 'list',
  use: {
    baseURL: 'http://localhost:4174/Centish/',
    trace: 'retain-on-failure',
    // Chromium's fake capture device (a periodic beep) stands in for a microphone.
    launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] },
  },
  // Room for the editor at its default 1200 × 768, so it draws at 100%.
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 768 } } }],
  webServer: {
    command: 'node tools/serve-web.mjs 4174 Centish',
    url: 'http://localhost:4174/Centish/',
    reuseExistingServer: !process.env['CI'],
  },
});
