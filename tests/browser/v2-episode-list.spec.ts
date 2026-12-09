import { expect, test } from '@playwright/test';
import type { V2LibraryIndexResponse, V2NovelDetailResponse } from '../../v2/src/types/api';

test('pages v2 episode results by 100 and returns to the chapter from the reader', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const library = await page.request.get('/api/v2/library/index');
  expect(library.ok()).toBe(true);
  const { items } = (await library.json()) as V2LibraryIndexResponse;
  const novel = items.find((item) => item.sourceId === 'n1234ab');
  if (!novel) throw new Error('The browser library fixture is required');

  const detailPath = `/api/v2/novels/${novel.novelId}`;
  const response = await page.request.get(detailPath);
  expect(response.ok()).toBe(true);
  const detail = (await response.json()) as V2NovelDetailResponse;
  const hasLongSeed = detail.episodes.length === 317;
  const target = hasLongSeed ? detail.episodes[249] : detail.episodes[1];
  if (!hasLongSeed) {
    const episodes = Array.from({ length: 317 }, (_, index) => {
      const episodeNumber = index + 1;
      return {
        ...target,
        id:
          episodeNumber === 250
            ? target.id
            : `00000000-0000-4000-8000-${String(episodeNumber).padStart(12, '0')}`,
        episodeNumber,
        titleJa: `第${episodeNumber}章`,
        titleKo: null,
      };
    });
    await page.route(`**${detailPath}`, (route) =>
      route.fulfill({
        json: { ...detail, novel: { ...detail.novel, totalEpisodes: 317 }, episodes },
      })
    );
  }
  await page.route('**/api/progress', (route) =>
    route.request().method() === 'PUT' ? route.fulfill({ status: 204 }) : route.continue()
  );

  const worksPath = `/v2/novels/${novel.novelId}`;
  await page.goto(worksPath);
  const list = page.getByRole('region', { name: '회차 목록' });
  const rows = list.getByRole('listitem');
  const topPager = list.getByRole('navigation', { name: '회차 목록 페이지 이동 상단' });
  const bottomPager = list.getByRole('navigation', { name: '회차 목록 페이지 이동 하단' });
  const pageSelect = topPager.getByRole('combobox', { name: '회차 목록 페이지' });
  await expect(rows).toHaveCount(100);
  await expect(rows.last()).toContainText('100화');
  await expect(topPager.getByRole('button', { name: '이전 페이지' })).toBeDisabled();

  await bottomPager.getByRole('button', { name: '다음 페이지' }).click();
  await expect(rows.first()).toContainText('101화');
  await expect(rows.last()).toContainText('200화');
  await expect(pageSelect).toHaveValue('2');
  await expect(pageSelect).toBeInViewport();

  await pageSelect.selectOption('4');
  await expect(rows).toHaveCount(17);
  await expect(rows.first()).toContainText('301화');
  await expect(topPager.getByRole('button', { name: '다음 페이지' })).toBeDisabled();

  const search = list.getByRole('searchbox', { name: '회차 번호 또는 제목 검색' });
  await search.fill('250화');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('250화');
  await expect(topPager).toHaveCount(0);
  const filter = list.getByRole('combobox', { name: '번역 상태 필터' });
  await filter.selectOption('failed');
  await expect(list.getByText('조건에 맞는 회차가 없습니다.')).toBeVisible();
  await filter.selectOption('all');
  await search.clear();
  await expect(pageSelect).toHaveValue('1');

  await pageSelect.selectOption('3');
  const chapter = list.locator(`a[href="/v2/reader/${target.id}"]`);
  await chapter.click();
  await expect(page).toHaveURL(`/v2/reader/${target.id}`);
  await page.goBack();
  await expect(pageSelect).toHaveValue('3');
  await chapter.click();
  await page.getByRole('link', { name: '회차 목록으로 돌아가기' }).click();
  await expect(page).toHaveURL(`${worksPath}?episode=${target.id}`);
  await expect(pageSelect).toHaveValue('3');
  await expect(chapter).toBeInViewport();
  await expect(chapter).toBeFocused();
});
