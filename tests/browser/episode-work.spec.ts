import { expect, test } from '@playwright/test';

test('keeps explicit episode selections across pages and opens the archive through the old workspace', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { items } = await (await page.request.get('/api/library?limit=100')).json();
  const novelId = items.find((item: { titleJa: string }) => item.titleJa === 'テスト小説')?.novelId;
  expect(novelId).toBeTruthy();
  const base = `/novels/${novelId}`;
  const { episodes } = await (await page.request.get('/api' + base + '/episodes')).json();
  expect(episodes.length).toBeGreaterThan(100);
  await page.goto(base + '/workbench#episodes');
  await expect(page).toHaveURL(new RegExp(base + '#episodes$'));
  const list = page.locator('#episodes');
  await list.getByRole('button', { name: '회차 선택', exact: true }).click();
  await list.getByRole('checkbox', { name: '1화 선택', exact: true }).check();
  await list
    .getByRole('navigation', { name: '에피소드 페이지 이동 상단' })
    .getByRole('button', { name: '다음 페이지' })
    .click();
  await list.getByRole('checkbox', { name: '101화 선택', exact: true }).check();
  await list.getByRole('button', { name: '선택 회차 작업' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: '재번역', exact: true }).click();
  await expect(dialog.getByText('재번역 2화', { exact: true })).toBeVisible();
  await expect(dialog.getByText('1화, 101화', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('link', { name: '번역 보관함', exact: true }).click();
  await page.getByRole('link', { name: '회차 보기', exact: true }).first().click();
  const archive = page.locator('#archived-episodes');
  await expect(archive.locator('li').first()).toBeVisible();
  await archive.locator('li').first().getByRole('link').first().click();
  await expect(page).toHaveURL(/primary=[0-9a-f-]+&review=editions/);
  await expect(page.getByRole('link', { name: /번역 보관함/ })).toBeVisible();
});

test('saves the Japanese original independently of the available Korean edition', async ({
  context,
  page,
}) => {
  const { items } = await (await page.request.get('/api/library?limit=100')).json();
  const novelId = items.find((item: { titleJa: string }) => item.titleJa === 'テスト小説')?.novelId;
  expect(novelId).toBeTruthy();
  const base = `/novels/${novelId}`;
  await page.goto(base);
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  const list = page.locator('#episodes');
  await list.getByRole('button', { name: '1화 작업 메뉴', exact: true }).click();
  await page.getByRole('menuitem', { name: '오프라인 저장', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('저장할 본문').selectOption('ja');
  await expect(dialog.getByText('오프라인 저장 1화', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: '이 기기에 저장' }).click();
  await expect(
    list
      .locator('[data-episode-number="1"]')
      .getByRole('button', { name: /저장본 관리|Manage saved episode/ })
  ).toBeVisible({ timeout: 20000 });
  const offlineResponse = await page.evaluate(async () => {
    for (const cacheName of await caches.keys()) {
      if (!cacheName.startsWith('reader-api-download:')) continue;
      const cache = await caches.open(cacheName);
      for (const request of await cache.keys()) {
        if (!new URL(request.url).pathname.includes('/api/reader/episodes/')) continue;
        const response = await cache.match(request);
        if (response) return response.json();
      }
    }
    return null;
  });
  expect(offlineResponse?.episode.sourceTextJa).toBeTruthy();
  expect(offlineResponse?.translation).toBeNull();
  await context.setOffline(true);
  await page.goto('/offline');
  await expect(page.getByRole('heading', { name: '오프라인 서재' })).toBeVisible();
});
