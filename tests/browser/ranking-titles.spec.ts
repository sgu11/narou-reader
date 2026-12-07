import { expect, test } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

test('ranking shows saved titles while translating more than one batch of misses', async ({
  page,
}, testInfo) => {
  const site = 'syosetu';
  const sections = [
    {
      site,
      status: 'ok',
      items: Array.from({ length: 40 }, (_, index) => ({
        site,
        rank: index + 1,
        sourceId: String(index + 1),
        title: `日本語の題名 ${index === 39 ? 39 : index + 1}`,
        authorName: 'Fixture',
        sourceUrl: 'https://example.test',
        novelId: null,
        totalEpisodes: 1,
        isCompleted: false,
      })),
    },
  ];
  await page.route(/\/api\/ranking\?/, (route) => {
    expect(new URL(route.request().url()).searchParams.get('scope')).toBe(site);
    return route.fulfill({
      json: { sections, titleTranslations: { '日本語の題名 2': '저장된 한국어 제목' } },
    });
  });

  const requested: string[][] = [];
  const firstBatch = Promise.withResolvers<void>();
  const secondBatch = Promise.withResolvers<void>();
  await page.route('**/api/ranking/translate-titles', async (route) => {
    const { titles } = route.request().postDataJSON() as { titles: string[] };
    requested.push(titles);
    if (requested.length === 1) {
      await firstBatch.promise;
      await route.fulfill({ status: 503 });
      return;
    }
    await secondBatch.promise;
    await route.fulfill({ json: { translations: titles.map((title) => `번역된 ${title}`) } });
  });

  try {
    await page.goto('/ranking?scope=all&period=daily');
    await expect.poll(() => requested.length, { timeout: 12_000 }).toBe(1);
    await expect(page.getByText('저장된 한국어 제목', { exact: true })).toBeVisible();
    const title = (text: string) =>
      page.getByText(text, { exact: true }).and(page.locator('.ranking-title'));
    await expect(title('저장된 한국어 제목')).not.toHaveAttribute('aria-busy', 'true');
    await expect(title('日本語の題名 3')).toHaveAttribute('aria-busy', 'true');
    await expect(title('日本語の題名 1')).toHaveAttribute('aria-busy', 'true');
    const busyTitle = title('日本語の題名 3');
    const busyHero = title('日本語の題名 1');
    await expect(busyTitle).toHaveCSS('animation-name', 'ranking-title-shimmer');
    await expect(busyTitle).toHaveCSS('background-clip', 'text, padding-box');
    const transparent = 'rgba(0, 0, 0, 0)';
    const shades = new Set<string>();
    for (const theme of ['paper', 'sepia', 'night']) {
      await page.locator('html').evaluate((root, theme) => (root.dataset.theme = theme), theme);
      const shade = await busyTitle.evaluate((el) => getComputedStyle(el).backgroundColor);
      expect(shade).not.toBe(transparent);
      shades.add(shade);
      await expect(busyHero).toHaveCSS('background-color', shade);
      await expect(title('저장된 한국어 제목')).toHaveCSS('background-color', transparent);
      await page.screenshot({ path: testInfo.outputPath(`ranking-title-shimmer-${theme}.png`) });
    }
    expect(shades.size).toBe(3);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(busyTitle).toHaveCSS('animation-name', 'none');
    await expect(busyTitle).toHaveCSS('text-decoration-style', 'dotted');
    await expect(busyTitle).not.toHaveCSS('background-color', transparent);
    await page.emulateMedia({ reducedMotion: 'no-preference', forcedColors: 'active' });
    await expect(busyTitle).toHaveCSS('animation-name', 'none');
    await expect(busyTitle).toHaveCSS('text-decoration-style', 'dotted');
    const systemBackground = await title('저장된 한국어 제목').evaluate(
      (el) => getComputedStyle(el).backgroundColor
    );
    await expect(busyTitle).toHaveCSS('background-color', systemBackground);
    await page.emulateMedia({ forcedColors: 'none' });

    await page.getByRole('button', { name: '21–40위 더 보기' }).click();
    await expect(title('日本語の題名 21')).not.toHaveAttribute('aria-busy', 'true');
    firstBatch.resolve();
    await expect.poll(() => requested.length).toBe(2);
    await expect(title('日本語の題名 3')).not.toHaveAttribute('aria-busy', 'true');
    await expect(busyTitle).toHaveCSS('background-color', transparent);
    await expect(title('日本語の題名 21')).toHaveAttribute('aria-busy', 'true');
  } finally {
    firstBatch.resolve();
    secondBatch.resolve();
  }

  await expect(page.getByText('번역된 日本語の題名 39', { exact: true })).toHaveCount(2);
  await expect(page.getByText('日本語の題名 3', { exact: true })).toBeVisible();
  await expect(page.locator('.ranking-title[aria-busy="true"]')).toHaveCount(0);
  expect(requested.map((batch) => batch.length)).toEqual([19, 19]);
  expect(requested.flat()).not.toContain('日本語の題名 2');
  await page.screenshot({ path: testInfo.outputPath('ranking-titles.png') });
});

test('ranking isolates maintenance notices to the affected source', async ({ page }) => {
  await page.route(/\/api\/ranking\?/, (route) => {
    const scope = new URL(route.request().url()).searchParams.get('scope');
    if (scope === 'syosetu') {
      return route.fulfill({ status: 503, json: { upstreamStatus: 503 } });
    }
    return route.fulfill({
      json: {
        sections: [{ site: 'kakuyomu', status: 'ok', items: [] }],
      },
    });
  });

  const maintenance = page.getByText('원본 사이트가 점검 중이거나 일시적으로 이용할 수 없습니다.');
  await page.goto('/ranking');
  await expect(maintenance).toBeVisible();
  await expect(page.getByRole('button', { name: /모든 소스|전체이용가/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Kakuyomu' }).click();
  await expect(page).toHaveURL(/scope=kakuyomu/);
  await expect(maintenance).toHaveCount(0);
});

test('shows more ranks independently per source and translates them when revealed', async ({
  page,
}) => {
  const sections = [
    { site: 'syosetu', count: 45 },
    { site: 'kakuyomu', count: 23 },
  ].map(({ site, count }) => ({
    site,
    status: 'ok',
    items: Array.from({ length: count }, (_, index) => ({
      site,
      rank: index + 1,
      sourceId: String(index + 1),
      title: `${site} 題名 ${index + 1}`,
      authorName: 'Fixture',
      sourceUrl: 'https://example.test',
      novelId: null,
      totalEpisodes: 1,
      isCompleted: false,
    })),
  }));
  await page.route(/\/api\/ranking\?/, (route) => {
    const params = new URL(route.request().url()).searchParams;
    expect(params.get('limit')).toBe('100');
    return route.fulfill({
      json: { sections: sections.filter(({ site }) => site === params.get('scope')) },
    });
  });
  const requested: string[][] = [];
  await page.route('**/api/ranking/translate-titles', (route) => {
    const { titles } = route.request().postDataJSON() as { titles: string[] };
    requested.push(titles);
    return route.fulfill({ json: { translations: titles.map((title) => `번역 ${title}`) } });
  });

  await page.goto('/ranking?scope=sfw');
  const syosetu = page.locator('section').filter({ has: page.locator('#ranking-syosetu-20') });
  const kakuyomu = page.locator('section').filter({ has: page.locator('#ranking-kakuyomu-20') });
  await expect(syosetu.getByText('번역 syosetu 題名 20', { exact: true })).toBeVisible();
  expect(requested).toEqual([sections[0].items.slice(0, 20).map(({ title }) => title)]);
  await expect(page.locator('#ranking-syosetu-21')).toHaveCount(0);
  await expect(page.locator('#ranking-kakuyomu-21')).toHaveCount(0);

  await syosetu.getByRole('button', { name: '21–40위 더 보기' }).click();
  await expect(page.locator('#ranking-syosetu-21')).toBeFocused();
  await expect(syosetu.getByText('번역 syosetu 題名 40', { exact: true })).toBeVisible();
  expect(requested[1]).toEqual(sections[0].items.slice(20, 40).map(({ title }) => title));
  await expect(page.locator('#ranking-kakuyomu-21')).toHaveCount(0);
  await syosetu.getByRole('button', { name: '41–45위 더 보기' }).click();
  await expect(page.locator('#ranking-syosetu-45')).toBeVisible();
  await expect(syosetu.getByRole('button', { name: /위 더 보기/ })).toHaveCount(0);

  await page.getByRole('button', { name: 'Kakuyomu' }).click();
  await expect(kakuyomu.getByText('번역 kakuyomu 題名 20', { exact: true })).toBeVisible();
  await expect(page.locator('#ranking-syosetu-20')).toHaveCount(0);
  await kakuyomu.getByRole('button', { name: '21–23위 더 보기' }).click();
  await expect(page.locator('#ranking-kakuyomu-23')).toBeVisible();
  await expect(kakuyomu.getByRole('button', { name: /위 더 보기/ })).toHaveCount(0);
});
