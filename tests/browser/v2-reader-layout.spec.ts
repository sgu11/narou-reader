import { expect, test, type Page } from '@playwright/test';
import type { V2LibraryIndexResponse, V2NovelDetailResponse } from '../../v2/src/types/api';

async function loadReaderFixture(page: Page) {
  const library = await page.request.get('/api/v2/library/index');
  expect(library.ok()).toBe(true);
  const { items } = (await library.json()) as V2LibraryIndexResponse;
  const novel = items.find((item) => item.sourceId === 'n1234ab');
  if (!novel) throw new Error('The browser library fixture is required');

  const detail = await page.request.get(`/api/v2/novels/${novel.novelId}`);
  expect(detail.ok()).toBe(true);
  const { episodes } = (await detail.json()) as V2NovelDetailResponse;
  await page.route('**/api/progress', (route) =>
    route.request().method() === 'PUT' ? route.fulfill({ status: 204 }) : route.continue()
  );
  return { novel, episodes };
}

test('keeps the Korean column centered and reveals the top bar on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { episodes } = await loadReaderFixture(page);
  const episode = episodes.find((item) => item.episodeNumber === 250) ?? episodes[0];
  await page.goto(`/v2/reader/${episode.id}`);
  const language = page.getByRole('button', { name: /^표시 언어:/ });
  await expect(language).toHaveText('JA·KO');
  await language.click();
  await language.click();
  await expect(language).toHaveText('KO');
  const korean = page.locator('p[lang="ko"]').first();
  await expect(korean).toBeVisible();
  const bounds = (await korean.boundingBox())!;
  expect(bounds.x).toBeGreaterThan(0);
  expect(bounds.x).toBeCloseTo(390 - bounds.x - bounds.width);

  const topBar = page.getByRole('banner');
  const dock = page.getByRole('toolbar', { name: '플로팅 리더 제어' });
  const scrollTo = (top: number) =>
    page.evaluate(async (y) => {
      window.scrollTo(0, y);
      await new Promise(requestAnimationFrame);
    }, top);

  await scrollTo(0);
  await expect(topBar).toBeInViewport();
  await scrollTo(550);
  await expect(topBar).not.toBeInViewport();
  await expect(dock).toBeInViewport();

  await scrollTo(490);
  await expect(topBar).toBeInViewport();

  await scrollTo(550);
  await expect(topBar).not.toBeInViewport();
  const search = topBar.getByRole('button', { name: '빠른 이동 (명령 팔레트 열기)' });
  await search.focus();
  await expect(search).toBeInViewport();
  await expect(search).toBeFocused();
});

test('navigates chapters and toggles reader display from the narrow dock', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 780 });
  const { novel, episodes } = await loadReaderFixture(page);
  const first = episodes[0];
  const last = episodes.at(-1)!;
  await page.goto(`/v2/reader/${first.id}`);

  const dock = page.getByRole('toolbar', { name: '플로팅 리더 제어' });
  const language = dock.getByRole('button', { name: /^표시 언어:/ });
  const glossary = dock.getByRole('button', { name: '본문 용어 강조' });
  const marks = page.locator('.prose-stack mark');

  await expect(dock.getByRole('button', { name: '이전 회차' })).toBeDisabled();
  await expect(glossary).toHaveAttribute('aria-pressed', 'false');
  await expect(marks).toHaveCount(0);
  await glossary.click();
  await expect(glossary).toHaveAttribute('aria-pressed', 'true');
  await expect(marks.first()).toBeVisible();
  await page.reload();
  await expect(glossary).toHaveAttribute('aria-pressed', 'true');
  await glossary.click();
  await expect(marks).toHaveCount(0);

  await expect(language).toHaveText('JA·KO');
  for (const mode of ['JA', 'KO', 'JA·KO']) {
    await language.click();
    await expect(language).toHaveText(mode);
  }
  await expect(dock.getByRole('link', { name: '다음 회차' })).toBeInViewport({ ratio: 1 });
  await dock.getByRole('link', { name: '다음 회차' }).click();
  await expect(page).toHaveURL(`/v2/reader/${episodes[1].id}`);
  await dock.getByRole('link', { name: '이전 회차' }).click();
  await expect(page).toHaveURL(`/v2/reader/${first.id}`);

  await page.goto(`/v2/reader/${last.id}`);
  await expect(dock.getByRole('button', { name: '다음 회차' })).toBeDisabled();
  if (last.translationStatus !== 'available') {
    await expect(language).toHaveText('JA');
    await expect(language).toBeDisabled();
  }
  await dock.getByRole('link', { name: '회차 목록으로 돌아가기' }).click();
  await expect(page).toHaveURL(`/v2/novels/${novel.novelId}?episode=${last.id}`);
});
