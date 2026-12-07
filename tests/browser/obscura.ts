/** The Obscura fixture supports read-only DOM smoke. Use Chromium for input, service workers, and screenshots. */
import { chromium, test as base } from '@playwright/test';

const CDP_URL = process.env.OBSCURA_CDP_URL ?? 'ws://127.0.0.1:9222';

export const test = base.extend({
  browser: [
    async ({}, use) => {
      const browser =
        CDP_URL === '' ? await chromium.launch() : await chromium.connectOverCDP(CDP_URL);
      await use(browser);
      // Playwright closes the CDP connection and leaves the external browser running.
      await browser.close();
    },
    { scope: 'worker' },
  ],
});

export { expect } from '@playwright/test';
export type { Page } from '@playwright/test';
