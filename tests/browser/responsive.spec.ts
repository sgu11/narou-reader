import { expect, test } from '@playwright/test';

test.describe('portrait tablet settings', () => {
  test.use({
    viewport: { width: 800, height: 1200 },
    hasTouch: true,
    isMobile: true,
    serviceWorkers: 'block',
  });

  test('reading previews and the configured translation provider fit the settings pane', async ({
    page,
  }, testInfo) => {
    await page.route('**/api/settings', (route) =>
      route.fulfill({ json: { adultContentEnabled: false } })
    );
    await page.route('**/api/translation-settings', (route) =>
      route.fulfill({
        json: { provider: 'opencode-go', modelName: 'opencode-go/deepseek-v4.1-flash' },
      })
    );
    await page.goto('/settings?section=reading');

    const theme = page.getByRole('button', { name: /세피아 Sepia/ });
    const font = page.getByRole('button', { name: /Nanum Barun Gothic/i });
    await expect(theme).toBeVisible();
    expect((await theme.boundingBox())!.width).toBeGreaterThanOrEqual(92);
    expect(
      await font
        .locator(':scope > :first-child')
        .evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
    ).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      800
    );
    await page.screenshot({ path: testInfo.outputPath('reading-settings-portrait.png') });

    await page.getByRole('link', { name: '번역', exact: true }).click();
    await expect(page.getByText('OpenCode Go', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /OpenCode Go|CPA|자동/ })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      800
    );
    await page.screenshot({ path: testInfo.outputPath('translation-settings-portrait.png') });
  });
});

for (const width of [320, 390, 1280]) {
  test(`registration and primary navigation fit a ${width}px viewport`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/register', { waitUntil: 'networkidle' });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width
    );
    const nav = page.locator('header nav');
    expect((await nav.boundingBox())!.width).toBeGreaterThan(width < 768 ? width - 50 : 400);
    const settings = nav.getByRole('link', { name: '설정' });
    await settings.focus();
    await expect(settings).toBeInViewport();
    const profile = page.getByRole('button', { name: '프로필 전환' });
    const theme = page.getByRole('button', { name: '테마 전환' });
    await expect(profile).toBeVisible();
    const profileBounds = (await profile.boundingBox())!;
    expect(profileBounds.x + profileBounds.width).toBeLessThanOrEqual(
      (await theme.boundingBox())!.x
    );
    await page.getByRole('textbox').fill('https://www.alphapolis.co.jp/novel/101715426/813048051');
    await expect(page.getByRole('button', { name: '등록', exact: true })).toBeEnabled();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width
    );
  });
}

test('reader menus stay below the controls and inside narrow viewports', async ({ page }) => {
  const response = await page.request.get('/api/library?limit=1');
  expect(response.ok()).toBe(true);
  const library = await response.json();
  if (!library.items.length) {
    test.skip(true, 'requires a seeded library');
    return;
  }
  await page.goto(`/novels/${library.items[0].novelId}`);
  const readerHref = await page
    .locator('#episodes article[data-episode-number="1"]')
    .getByRole('link', { name: /^#1/ })
    .getAttribute('href');
  await page.goto(readerHref!);
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const toolbar = page
      .getByRole('navigation')
      .filter({ has: page.getByRole('button', { name: 'JA', exact: true }) });
    const toggle = toolbar.getByRole('button', { name: /^(모델|Model)/ });
    await toggle.focus();
    await expect(toggle).toBeInViewport();
    expect((await toggle.boundingBox())!.width).toBeGreaterThanOrEqual(36);
    await expect(toggle.locator('svg.lucide-languages')).toBeVisible();
    await toggle.click();
    const menu = toolbar.getByRole('group', { name: /현재 모델|Current model/ });
    await expect(menu).toBeVisible();
    const bounds = (await menu.boundingBox())!;
    const toolbarBounds = (await toolbar.boundingBox())!;
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
    expect(bounds.y).toBeGreaterThanOrEqual(toolbarBounds.y + toolbarBounds.height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width
    );
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();

    const settings = toolbar.getByRole('button', { name: /^(리더 설정|Reader settings)$/ });
    await settings.click();
    const swatch = toolbar.getByRole('button', { name: /^(나이트|Night)$/ });
    await expect(swatch).toBeVisible();
    expect((await swatch.boundingBox())!.y).toBeGreaterThanOrEqual(
      toolbarBounds.y + toolbarBounds.height
    );
    await settings.click();
    await expect(swatch).toBeHidden();
  }
});
