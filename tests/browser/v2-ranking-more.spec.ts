import { expect, test } from '@playwright/test';

test('browses Tales rankings in 30-place steps within the platform limit', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const fetched: string[] = [];
  const translated: string[][] = [];
  await page.route('**/api/ranking?**', (route) => {
    const params = new URL(route.request().url()).searchParams;
    const site = params.get('scope');
    const period = params.get('period');
    expect(params.get('limit')).toBe('90');
    fetched.push(`${site}:${period}`);
    const count = site === 'tales' && period === 'daily' ? 90 : 44;
    return route.fulfill({
      json: {
        sections: [
          {
            site,
            status: 'ok',
            items: Array.from({ length: count }, (_, index) => ({
              rank: index + 1,
              site,
              sourceId: `writer/w${String(index + 1).padStart(12, '0')}`,
              sourceUrl: `https://tales.note.com/writer/w${String(index + 1).padStart(12, '0')}`,
              title: `${site} ${period} ${index + 1}`,
              authorName: '作者',
              totalEpisodes: 10,
              novelId: null,
            })),
          },
        ],
        titleTranslations: {},
      },
    });
  });
  await page.route('**/api/ranking/translate-titles', (route) => {
    const { titles } = route.request().postDataJSON() as { titles: string[] };
    translated.push(titles);
    return route.fulfill({ json: { translations: titles.map((title) => `번역 ${title}`) } });
  });

  await page.goto('/v2/ranking');
  await page.getByRole('button', { name: 'TALES', exact: true }).click();
  const section = page.getByRole('region', { name: 'TALES' });
  const rows = section.getByRole('listitem');
  const more = section.getByRole('button', { name: 'TALES 랭킹 더 보기' });
  await expect(rows).toHaveCount(30);
  await expect(rows.first().getByRole('link', { name: /원본 사이트/ })).toHaveAttribute(
    'href',
    'https://tales.note.com/writer/w000000000001'
  );
  await expect(section.getByText('번역 tales daily 30', { exact: true })).toBeVisible();
  expect(translated.flat()).not.toContain('tales daily 31');

  await more.click();
  await expect(rows).toHaveCount(60);
  await more.click();
  await expect(rows).toHaveCount(90);
  await expect(rows.last().getByLabel('90위')).toBeVisible();
  await expect(more).toHaveCount(0);

  await page.getByRole('button', { name: '주간', exact: true }).click();
  await expect(rows).toHaveCount(30);
  await more.click();
  await expect(rows).toHaveCount(44);
  await expect(more).toHaveCount(0);
  expect(fetched.filter((key) => key.startsWith('tales:'))).toEqual([
    'tales:daily',
    'tales:weekly',
  ]);
});
