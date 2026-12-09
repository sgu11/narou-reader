import { expect, test } from '@playwright/test';

const liveMode = process.env.PW_LIVE === '1';

test.describe('read-only live smoke', () => {
  test.skip(!liveMode, 'set PW_LIVE=1 to run against a deployed instance');

  test('authenticates when gated and verifies the deployed revision', async ({ page }) => {
    await page.goto('/', { waitUntil: 'domcontentloaded' });

    const authRequired = page.getByText('Authentication Required');
    if (await authRequired.isVisible()) {
      const pin = process.env.PW_LIVE_PIN?.trim();
      if (!pin || !/^\d{6}$/.test(pin)) {
        throw new Error('The target requires a six-digit PIN. Set PW_LIVE_PIN.');
      }

      for (const [index, digit] of [...pin].entries()) {
        await page.locator(`#pin-${index}`).fill(digit);
      }
      await expect(authRequired).toBeHidden({ timeout: 10_000 });
      await page.goto('/', { waitUntil: 'domcontentloaded' });
    }

    await expect(page).toHaveURL(/\/library$/);
    await expect(page).toHaveTitle('Narou Reader');
    await expect(page.getByRole('navigation').first()).toBeVisible();
    await expect(page.getByRole('link', { name: /MQM/i })).toHaveCount(0);

    const manifest = await page.request.get('/manifest.webmanifest');
    expect(manifest.ok()).toBe(true);
    expect(await manifest.json()).toMatchObject({
      name: 'Narou Reader',
      short_name: 'Narou',
      start_url: '/library',
    });

    await page
      .getByRole('link', { name: /작품 열기|Open book/i })
      .first()
      .click();
    await expect(page).toHaveURL(/\/novels\/[0-9a-f-]+(?:[?#].*)?$/);
    const novelPath = new URL(page.url()).pathname;
    await expect(page.getByRole('button', { name: /일괄 작업|Batch actions/ })).toBeVisible();
    await page.getByRole('link', { name: /^(글로서리|Glossary)$/ }).click();
    await expect(
      page.getByRole('heading', {
        level: 2,
        name: /^(글로서리 & 번역 메모|Glossary & translation notes)$/i,
      })
    ).toBeVisible();
    await page.getByRole('link', { name: /^(번역 보관함|Translation archive)$/ }).click();
    await expect(
      page.getByRole('heading', { name: /번역 보관함|Translation archive/i })
    ).toBeVisible();
    await page.goto(novelPath + '/workbench');
    await expect(page).toHaveURL((url) => url.pathname === novelPath);

    const healthResponse = await page.context().request.get('/api/health');
    expect(healthResponse.status()).toBe(200);
    expect(await healthResponse.json()).toMatchObject({
      ok: true,
      service: 'shosetu-reader',
    });

    const readyResponse = await page.context().request.get('/api/ready');
    expect(readyResponse.status()).toBe(200);
    expect(await readyResponse.json()).toMatchObject({ ok: true, database: true, redis: true });

    for (const route of ['/library', '/settings', '/profiles']) {
      const response = await page.goto(route, { waitUntil: 'domcontentloaded' });
      expect(response?.status()).toBe(200);
      await expect(page.getByRole('navigation').first()).toBeVisible();
    }

    const statusResponse = await page.context().request.get('/api/system/status');
    expect(statusResponse.status()).toBe(200);
    const status = (await statusResponse.json()) as { revision?: string };
    expect(status.revision).toMatch(/^[0-9a-f]{7}$/);

    const expectedRevision = process.env.PW_EXPECTED_REVISION?.trim().slice(0, 7);
    if (expectedRevision) {
      expect(status.revision).toBe(expectedRevision);
    }
  });
});
