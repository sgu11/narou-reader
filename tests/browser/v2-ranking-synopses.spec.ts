import { expect, test } from '@playwright/test';

test('warms only displayed synopses and keeps each synopsis collapsed until opened', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const firstSource =
    '古い駅で、旅人が一通の手紙を拾った。\n\nその手紙が、港町へ続く道を示していた。';
  const firstKorean =
    '오래된 역에서 여행자가 편지 한 통을 주웠다.\n\n편지는 항구 도시로 이어지는 길을 가리키고 있었다.';
  const secondSource = '雪の村に、春を待つ人々が住んでいる。';
  const savedKorean = '눈 덮인 마을에 봄을 기다리는 사람들이 살고 있다.';
  const thirdSource = '森の時計が止まった。';
  const moreSource = '夜明けの海に小さな船が浮かんでいた。';
  const items = Array.from({ length: 31 }, (_, index) => ({
    rank: index + 1,
    site: 'syosetu',
    sourceId: `novel-${index + 1}`,
    sourceUrl: `https://ncode.syosetu.com/novel-${index + 1}/`,
    title: `星の旅 ${index + 1}`,
    authorName: '作者',
    totalEpisodes: 25,
    novelId: null,
    summaryJa:
      (
        { 0: firstSource, 1: secondSource, 2: thirdSource, 30: moreSource } as Record<
          number,
          string
        >
      )[index] ?? null,
    summaryKo: index === 1 ? savedKorean : null,
  }));
  await page.route('**/api/ranking?**', (route) =>
    route.fulfill({
      json: {
        sections: [{ site: 'syosetu', status: 'ok', items }],
        titleTranslations: Object.fromEntries(
          items.map((item) => [item.title, `별의 여행 ${item.rank}`])
        ),
      },
    })
  );
  let releaseInitial!: () => void;
  const initial = new Promise<void>((resolve) => {
    releaseInitial = resolve;
  });
  const requested: string[][] = [];
  await page.route('**/api/ranking/synopses', async (route) => {
    const request = route.request().postDataJSON();
    expect(request).toMatchObject({ scope: 'syosetu', site: 'syosetu', period: 'daily' });
    requested.push(request.sourceIds);
    if (requested.length === 1) await initial;
    await route.fulfill({
      json: {
        translations: request.sourceIds.map((id: string) => ({
          sourceId: id,
          summaryJa: items.find((item) => item.sourceId === id)?.summaryJa,
          summaryKo:
            id === 'novel-1'
              ? firstKorean
              : id === 'novel-31'
                ? '새벽 바다에 작은 배가 떠 있었다.'
                : null,
        })),
      },
    });
  });

  await page.goto('/v2/ranking');
  const rows = page.getByRole('listitem');
  const first = rows.nth(0);
  const toggle = first.getByText('작품 소개', { exact: true });
  await expect(toggle).toBeVisible();
  await expect(first.locator('details')).not.toHaveAttribute('open');
  await expect.poll(() => requested).toEqual([['novel-1', 'novel-3']]);
  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(first.getByText('번역 중 · 원문', { exact: true })).toBeVisible();
  await expect(first.locator('details p[lang=ja]')).toHaveText(firstSource);
  releaseInitial();
  await expect(first.locator('details p[lang=ko]')).toHaveText(firstKorean);
  await rows.nth(1).getByText('작품 소개', { exact: true }).click();
  await expect(rows.nth(1).getByText(savedKorean, { exact: true })).toBeVisible();
  await rows.nth(2).getByText('작품 소개', { exact: true }).click();
  await expect(rows.nth(2).getByText('원문', { exact: true })).toBeVisible();
  await expect(rows.nth(2).getByText(thirdSource, { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  if (process.env.PW_RANKING_SCREENSHOTS) {
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await page.screenshot({ path: testInfo.outputPath('ranking-mobile.png') });
    await page.setViewportSize({ width: 1200, height: 850 });
    await page.screenshot({ path: testInfo.outputPath('ranking-desktop.png') });
  }

  await page.getByRole('button', { name: /랭킹 더 보기/ }).click();
  await expect(rows).toHaveCount(31);
  await expect(first.locator('details')).toHaveAttribute('open', '');
  await expect.poll(() => requested).toEqual([['novel-1', 'novel-3'], ['novel-31']]);
  await expect(rows.last().locator('details')).not.toHaveAttribute('open');
  await rows.last().getByText('작품 소개', { exact: true }).click();
  await expect(
    rows.last().getByText('새벽 바다에 작은 배가 떠 있었다.', { exact: true })
  ).toBeVisible();
  await toggle.click();
  await expect(first.locator('details')).not.toHaveAttribute('open');
});
