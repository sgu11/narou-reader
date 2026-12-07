import { expect, test, type Page } from '@playwright/test';
import type { EpisodeListItem } from '@/modules/catalog/api/schemas';

async function openLongList(page: Page) {
  await page.setViewportSize({ width: 844, height: 390 });
  const library = await page.request.get('/api/library?limit=1');
  expect(library.ok()).toBe(true);
  const novelId = (await library.json()).items[0]?.novelId as string | undefined;
  test.skip(!novelId, 'requires a seeded library');
  const novelPath = `/novels/${novelId}`;
  const statusPath = `/api${novelPath}/live-status`;
  const status = await page.request.get(statusPath);
  expect(status.ok()).toBe(true);
  const { episodes: seed } = (await status.json()) as { episodes: EpisodeListItem[] };
  test.skip(seed.length < 3, 'requires the browser episode seed');

  const totalCount = 317;
  const hasLongSeed = seed.length === totalCount;
  const target = hasLongSeed ? seed[249] : seed[1];
  const episodes = Array.from({ length: totalCount }, (_, index) => {
    const episodeNumber = index + 1;
    const id = `00000000-0000-4000-8000-${String(episodeNumber).padStart(12, '0')}`;
    return {
      ...seed[0],
      id: episodeNumber === 250 ? target.id : id,
      episodeNumber,
      titleKo: String(episodeNumber === 87 ? 88 : episodeNumber),
      titleJa: episodeNumber === 1 ? '１' : String(episodeNumber === 87 ? 88 : episodeNumber),
      paragraphShortfall:
        episodeNumber === 6 ? { sourceParagraphs: 3, translatedParagraphs: 1 } : null,
    };
  });
  if (!hasLongSeed) {
    await page.route(`**${statusPath}`, (route) =>
      route.fulfill({ json: { episodes, totalCount, job: null } })
    );
  }
  await page.goto(novelPath, { waitUntil: 'domcontentloaded' });
  const list = page.locator('#episodes');
  const row = (episode: number) => list.locator(`article[data-episode-number="${episode}"]`);
  await expect(list.getByRole('heading')).toHaveText('에피소드 (317)');
  return { list, row, target, hasLongSeed };
}

test('uses both pagers and fits the reading list in mobile portrait and landscape', async ({
  page,
}) => {
  const { list, row } = await openLongList(page);
  await expect(page.getByText('공용 서재에 있음', { exact: true })).toHaveCount(1);
  await expect(page.getByRole('button', { name: '공용 서재에서 제거', exact: true })).toBeVisible();
  const synopsis = page
    .locator('details')
    .filter({ has: page.locator('summary[aria-label="작품 줄거리"]') });
  await expect(synopsis).not.toHaveAttribute('open');
  await synopsis.locator('summary').click();
  await expect(synopsis).toHaveAttribute('open', '');
  await synopsis.locator('summary').click();
  await expect(page.locator('a[href$="#episodes"]')).toBeVisible();
  await list.evaluate((section) => {
    window.scrollTo(0, window.scrollY + section.getBoundingClientRect().top - 90);
  });

  await expect(row(1).getByRole('link')).toHaveText('#1');
  await expect(row(6).getByRole('link', { name: '누락 의심', exact: true })).toBeAttached();
  const first = (await row(1).boundingBox())!;
  const second = (await row(2).boundingBox())!;
  expect(second.y).toBeGreaterThan(first.y);
  expect(second.x).toBeCloseTo(first.x);
  await expect(list.getByRole('button', { name: /수집됨|번역됨/ })).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(async () => (await row(2).boundingBox())!.y - (await row(1).boundingBox())!.y)
    .toBeGreaterThan(35);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await list.getByRole('button', { name: '일괄 작업' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: '오프라인 저장', exact: true }).click();
  await dialog.getByRole('button', { name: '50화', exact: true }).click();
  await expect(dialog.getByText('오프라인 저장 50화', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');

  const bottom = list.getByRole('navigation', { name: '에피소드 페이지 이동 하단' });
  await bottom.getByRole('button', { name: '다음 페이지' }).click();
  await expect(list.getByRole('navigation', { name: '에피소드 페이지 이동 상단' })).toContainText(
    '2/4'
  );
  await expect(row(101)).toBeInViewport();
  await expect(row(101).getByRole('link')).toBeFocused();
  await expect(bottom).toContainText('2/4');
});

test('jumps to the exact virtualized episode, restores it from the reader, and explains invalid jumps', async ({
  page,
}) => {
  const { list, row, target, hasLongSeed } = await openLongList(page);
  await page.route('**/api/progress', (route) =>
    route.request().method() === 'PUT' ? route.fulfill({ status: 204 }) : route.continue()
  );
  const input = list.getByRole('textbox', { name: '회차 번호' });
  await input.fill('87');
  await input.press('Enter');
  await expect(row(87)).toBeInViewport();
  await expect(row(87).getByRole('link')).toHaveText('#87제목 88');

  await list.getByRole('button', { name: '품질 확인 1' }).click();
  await expect(list.getByRole('navigation')).toHaveCount(0);
  await input.fill('250');
  await input.press('Enter');
  await expect(list.getByRole('alert')).toContainText('현재 필터');
  await list.getByRole('button', { name: '전체 목록에서 이동' }).click();
  await expect(page).toHaveURL(new RegExp(`episode=${target.id}$`));
  await expect(row(250)).toBeInViewport();
  await expect(row(250).getByRole('link')).toBeFocused();

  await row(250).getByRole('link').click();
  await expect(page).toHaveURL(new RegExp(`/reader/${target.id}$`));
  const returnLink = page
    .locator('main.reader-area footer')
    .getByRole('link', { name: '에피소드 목록', exact: true });
  await returnLink.scrollIntoViewIfNeeded();
  if (hasLongSeed) await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(2000);
  await returnLink.click();
  await expect(row(250)).toBeInViewport();
  await expect(row(250)).toHaveAttribute('data-episode-target', '');
  await expect(row(250).getByRole('link')).toBeFocused();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(row(250)).toBeInViewport();
  await expect(row(250).getByRole('link')).toBeFocused();
  await input.fill('999');
  await input.press('Enter');
  await expect(list.getByRole('alert')).toContainText('#999');
});
