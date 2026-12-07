import { expect, test } from '@playwright/test';

for (const legacyStyle of ['mochi', 'glass']) {
  test(`legacy ${legacyStyle} cookie renders cozy while color themes remain selectable`, async ({
    page,
    context,
    baseURL,
  }) => {
    await context.addCookies([
      { name: 'ui-style', value: legacyStyle, url: baseURL! },
      { name: 'theme', value: 'night', url: baseURL! },
    ]);
    await page.goto('/settings?section=reading');
    await expect(page.locator('html')).toHaveAttribute('data-style', 'cozy');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'night');
    await expect(page.locator('canvas.glass-field')).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: /Liquid glass|Clay · soft 3D|액체 유리|모찌/i })
    ).toHaveCount(0);
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-style', 'cozy');
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true
    );
  });
}

test('reader glossary stays disabled with a confirmed term while the editor retains it', async ({
  page,
  context,
  baseURL,
}) => {
  const library = await (await page.request.get('/api/library?limit=1')).json();
  test.skip(!library.items?.length, 'requires the browser-seeded library');
  const novelId = library.items[0].novelId;
  const entries = await (await page.request.get(`/api/novels/${novelId}/glossary/entries`)).json();
  test.skip(
    !entries.entries?.some(
      (entry: { termJa: string; status: string }) =>
        entry.termJa === 'テスト' && entry.status === 'confirmed'
    ),
    'requires the confirmed synthetic glossary fixture'
  );
  await context.addCookies([{ name: 'glossary-visible', value: 'show', url: baseURL! }]);
  await page.goto('/');
  await expect(page).toHaveURL(/\/library$/);
  await expect(page.getByRole('link', { name: /작품 열기|Open book/i }).first()).toBeVisible();
  await expect(page.getByText(/서재가 비어|library is empty/i)).toHaveCount(0);
  await page.goto(`/novels/${novelId}`);
  await expect(page.getByRole('heading', { name: /용어집|Glossary/ })).toHaveCount(0);
  await page.getByRole('link', { name: /번역 작업실|Translation workspace/ }).click();
  const editorHeading = page.getByRole('heading', { name: /글로서리|용어집|Glossary/ });
  await expect(editorHeading).toBeVisible();
  await editorHeading.click();
  await expect(page.getByText('テスト', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: /작품으로|Back to book/ }).click();
  await page
    .locator('#episodes article[data-episode-number="1"]')
    .getByRole('link', { name: /^#1/ })
    .click();
  await page.waitForURL('**/reader/**');
  const episodeId = new URL(page.url()).pathname.split('/').pop();
  const payload = await (await page.request.get(`/api/reader/episodes/${episodeId}`)).json();
  expect(payload.glossary).toEqual([]);
  expect(payload.episode.sourceTextJa).toContain('テスト');
  const saved = await page.request.put('/api/progress', {
    data: { episodeId, language: 'ja', progressPercent: 45 },
  });
  expect(saved.ok()).toBe(true);
  await page.goto('/library');
  await expect(page.locator('#continue-heading')).toBeVisible();
  await page
    .locator(`section[aria-labelledby="continue-heading"] a[href="/reader/${episodeId}"]`)
    .click();
  await page.waitForURL(`**/reader/${episodeId}`);
  await expect(page.locator('[data-glossary-drawer]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /글로서리|용어집|Glossary/i })).toHaveCount(0);
  expect(
    await page
      .locator('[data-reader-grid]')
      .evaluate(
        (element) => getComputedStyle(element).gridTemplateColumns.trim().split(/\s+/).length
      )
  ).toBe(1);
  const retained = await (await page.request.get(`/api/novels/${novelId}/glossary/entries`)).json();
  expect(
    retained.entries.some(
      (entry: { termJa: string; status: string }) =>
        entry.termJa === 'テスト' && entry.status === 'confirmed'
    )
  ).toBe(true);
});
