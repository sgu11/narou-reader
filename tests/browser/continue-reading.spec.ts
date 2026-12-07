import { expect, test } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

test('removes a library item, preserves its reading position, and restores it on a fresh read', async ({
  page,
  baseURL,
}, testInfo) => {
  test.skip(
    !baseURL || !['127.0.0.1', 'localhost'].includes(new URL(baseURL).hostname),
    'requires a local seeded database'
  );
  await page.setViewportSize({ width: 390, height: 844 });
  const library = await page.request.get('/api/library?limit=100');
  expect(library.ok()).toBe(true);
  const novelId = (await library.json()).items.find(
    (item: { titleJa: string }) => item.titleJa === 'テスト小説'
  )?.novelId;
  expect(novelId).toBeTruthy();
  const episodes = await page.request.get(`/api/novels/${novelId}/episodes`);
  const episodeId = (await episodes.json()).episodes.find(
    (item: { episodeNumber: number }) => item.episodeNumber === 2
  )?.id;
  expect(episodeId).toBeTruthy();

  const headers = { 'X-Shosetu-Offline-Profile': 'guest' };
  const data = { episodeId, language: 'ja', scrollAnchor: 'p-1', progressPercent: 42 };
  const beforeRemoval = new Date().toISOString();
  expect((await page.request.put('/api/progress', { headers, data })).ok()).toBe(true);
  const endpoint = `/api/library/continue-reading/${novelId}`;
  expect((await page.request.delete(endpoint)).status()).toBe(409);
  await page.goto('/library');
  await expect(
    page.getByRole('heading', { name: /공용 서재|Shared library/, level: 1 })
  ).toBeVisible();
  const remove = page.getByRole('button', {
    name: /이어서 읽기에서 「테스트 소설」 제거|Remove “テスト小説” from Continue reading/,
  });
  await expect(remove).toBeVisible();
  await expect(
    page.getByRole('region', { name: /이어서 읽기|Continue reading/ }).getByText('42%')
  ).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('continue-reading-mobile.png') });

  await page.route(`**${endpoint}`, (route) => route.fulfill({ status: 503 }), { times: 1 });
  await remove.click();
  await expect(
    page.getByRole('alert').getByText(/목록에서 제거하지 못했습니다|Could not remove/)
  ).toBeVisible();
  const response = page.waitForResponse(
    (res) => res.url().endsWith(endpoint) && res.status() === 204
  );
  await remove.click();
  await response;
  const target = page
    .getByRole('region', { name: /이어서 읽기|Continue reading/ })
    .getByText('42%');
  await expect(target).toHaveCount(0);

  expect(
    (
      await page.request.put('/api/progress', {
        headers,
        data: { ...data, clientUpdatedAt: beforeRemoval },
      })
    ).ok()
  ).toBe(true);
  await page.goto(`/novels/${novelId}`);
  await expect(
    page.getByRole('button', { name: /공용 서재에서 제거|Remove from shared library/ })
  ).toHaveAccessibleDescription(/모든 프로필에 반영됩니다|affects every profile/);
  await page.screenshot({ path: testInfo.outputPath('shared-shelf-detail-mobile.png') });
  const resume = page.getByRole('link', { name: /#2 (계속 읽기|Continue)/ });
  await expect(resume).toHaveAttribute('href', `/reader/${episodeId}`);
  await page.goto('/library');
  await expect(target).toHaveCount(0);

  expect((await page.request.put('/api/progress', { headers, data })).ok()).toBe(true);
  await page.reload();
  await expect(target).toBeVisible();
});
