import { defineConfig, devices } from '@playwright/test';

const allowAutoServer = process.env.CI === 'true' || process.env.PW_AUTOSTART === '1';
const liveMode = process.env.PW_LIVE === '1';
const liveBaseURL = process.env.PW_LIVE_BASE_URL?.trim();
if (liveMode && !liveBaseURL) throw new Error('PW_LIVE_BASE_URL is required when PW_LIVE=1');

const baseURL = liveMode ? liveBaseURL : (process.env.PW_BASE_URL ?? 'http://localhost:3000');
const obscuraServer =
  process.env.PW_OBSCURA === '1' && process.env.OBSCURA_CDP_URL === undefined
    ? {
        command: 'obscura serve --port 9222 --allow-private-network',
        url: 'http://127.0.0.1:9222/json/version',
        reuseExistingServer: true,
        timeout: 60_000,
      }
    : undefined;

export default defineConfig({
  testDir: './tests/browser',
  testMatch: liveMode ? 'live-smoke.spec.ts' : undefined,
  testIgnore: liveMode ? undefined : 'live-smoke.spec.ts',
  timeout: 30_000,
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: {
    baseURL,
    trace: process.env.CI ? 'retain-on-failure' : 'off',
  },
  webServer: liveMode
    ? undefined
    : [
        {
          command: allowAutoServer
            ? 'pnpm dev'
            : 'node -e "console.error(\'[playwright] dev server not running on :3000. start it manually (pnpm dev / pnpm start) or set PW_AUTOSTART=1 to auto-spawn\'); process.exit(1)"',
          url: `${baseURL}/api/health`,
          reuseExistingServer: true,
          timeout: allowAutoServer ? 120_000 : 5_000,
        },
        ...(obscuraServer ? [obscuraServer] : []),
      ],
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});
