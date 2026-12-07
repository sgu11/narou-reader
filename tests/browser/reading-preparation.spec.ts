import { expect, test } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

test('keeps direct previous and next links in the Korean reader without preparation controls', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const library = await (await page.request.get('/api/library?limit=100')).json();
  const novelId = library.items.find(
    (item: { titleJa: string }) => item.titleJa === 'テスト小説'
  )?.novelId;
  expect(novelId).toBeTruthy();
  const { episodes } = await (await page.request.get(`/api/novels/${novelId}/episodes`)).json();
  const [previous, current, next] = [1, 2, 3].map((number) => {
    const episode = episodes.find(
      (item: { episodeNumber: number }) => item.episodeNumber === number
    );
    return `/reader/${episode.id}`;
  });

  await page.goto(`${current}?mode=ko`);
  await expect(page.getByRole('region', { name: '회차 수집·번역' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /다음 화.*준비|화 수집·번역/ })).toHaveCount(0);
  await expect(page.getByRole('link', { name: '이전 회차', exact: true })).toHaveAttribute(
    'href',
    previous
  );
  await expect(page.getByRole('link', { name: '다음 회차', exact: true })).toHaveAttribute(
    'href',
    next
  );
  const footer = page.locator('main footer');
  await expect(footer.getByRole('link', { name: /← 이전/ })).toHaveAttribute('href', previous);
  await footer.getByRole('link', { name: /다음 →/ }).click();
  await expect(page).toHaveURL(new RegExp(`${next}$`));
});

test('adds a ranked novel to the library and opens its detail without starting chapter preparation', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const library = await (await page.request.get('/api/library?limit=100')).json();
  const novelId = library.items.find(
    (item: { titleJa: string }) => item.titleJa === 'テスト小説'
  )?.novelId;
  expect(novelId).toBeTruthy();
  const sourceUrl = 'https://ncode.syosetu.com/n4321ab/';
  let subscribed = false;
  const chapterRequests: string[] = [];
  page.on('request', (request) => {
    if (
      request.method() === 'POST' &&
      /\/api\/novels\/[^/]+\/reading-preparation/.test(request.url())
    )
      chapterRequests.push(request.url());
  });
  await page.route(/\/api\/ranking\?/, (route) =>
    route.fulfill({
      json: {
        sections: [
          {
            site: 'syosetu',
            status: 'ok',
            items: [
              {
                site: 'syosetu',
                rank: 1,
                sourceId: 'n4321ab',
                sourceUrl,
                title: '準備テスト',
                novelId: null,
              },
            ],
          },
        ],
        titleTranslations: { 準備テスト: '준비 테스트' },
      },
    })
  );
  await page.route('**/api/reading-preparation**', (route) => {
    if (route.request().method() === 'POST') {
      expect(route.request().postDataJSON()).toEqual({ input: sourceUrl });
      subscribed = true;
      return route.fulfill({ json: { novelId } });
    }
    return route.fulfill({
      json: subscribed ? { n4321ab: { novelId, subscribed: true } } : {},
    });
  });
  await page.goto('/ranking');
  await page.getByRole('button', { name: '서재에 등록' }).click();
  await expect(page).toHaveURL(new RegExp('/novels/' + novelId + '$'));
  await expect(page.getByRole('button', { name: '일괄 작업' })).toBeEnabled();
  expect(chapterRequests).toEqual([]);
  await page.goto('/ranking');
  await expect(page.getByRole('link', { name: '상세 보기' })).toHaveAttribute(
    'href',
    `/novels/${novelId}`
  );
});

test('previews the published range and refreshes changed targets before submitting', async ({
  page,
}) => {
  const response = await page.request.get('/api/library?limit=100');
  const novelId = (await response.json()).items.find(
    (item: { titleJa: string }) => item.titleJa === 'テスト小説'
  )?.novelId;
  expect(novelId).toBeTruthy();
  const expected = '1'.repeat(64);
  const next = '2'.repeat(64);
  const submissions: unknown[] = [];
  let changed = false;
  await page.route(`**/api/novels/${novelId}/episode-work`, (route) => {
    const input = route.request().postDataJSON();
    if (input.expected) {
      submissions.push(input);
      if (!changed) {
        changed = true;
        return route.fulfill({ status: 409, json: { code: 'plan_changed' } });
      }
      return route.fulfill({ status: 202, json: { queued: 63 } });
    }
    const total = input.selection.limit === 'all' ? (changed ? 63 : 64) : input.selection.limit;
    return route.fulfill({
      json: {
        available: changed ? 63 : 64,
        total,
        collect: total - 2,
        translate: total - 1,
        excluded: 0,
        busy: 0,
        numbers: [2, 3],
        signature: changed ? next : expected,
      },
    });
  });

  await page.goto(`/novels/${novelId}`);
  await page.getByRole('button', { name: '일괄 작업' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: '50화', exact: true }).click();
  await expect(dialog.getByText('수집·번역 50화', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: '남은 전체' }).click();
  await expect(dialog.getByText('원문 수집 62화 · 새 번역 63화 · 선택 범위 64화')).toBeVisible();
  expect(submissions).toEqual([]);
  await dialog.getByRole('button', { name: '대기열에 추가' }).click();
  await expect(dialog.getByRole('alert')).toContainText('대상 회차가 바뀌었습니다');
  await expect(dialog.getByText('수집·번역 63화', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: '대기열에 추가' }).click();
  await expect(page.getByText('대기열에 63화를 추가했습니다.')).toBeVisible();
  expect(submissions).toEqual(
    [expected, next].map((signature) => ({
      selection: { action: 'prepare', filter: 'all', limit: 'all' },
      expected: signature,
    }))
  );
});

test('hides collection and translation when all published chapters are ready and keeps reading progress', async ({
  page,
}) => {
  const { items } = await (await page.request.get('/api/library?limit=100')).json();
  const novelId = items.find((item: { titleJa: string }) => item.titleJa === 'テスト小説')?.novelId;
  expect(novelId).toBeTruthy();
  const { episodes } = await (await page.request.get(`/api/novels/${novelId}/episodes`)).json();
  const chapter = episodes.find((item: { episodeNumber: number }) => item.episodeNumber === 2);
  const saved = await page.request.put('/api/progress', {
    headers: { 'X-Shosetu-Offline-Profile': 'guest' },
    data: { episodeId: chapter.id, language: 'ko', scrollAnchor: 'p-1', progressPercent: 42 },
  });
  expect(saved.ok()).toBe(true);

  await page.goto(`/novels/${novelId}`);
  await expect(page.getByRole('link', { name: /#2 계속 읽기/ })).toHaveAttribute(
    'href',
    `/reader/${chapter.id}`
  );
  await expect(page.getByRole('region', { name: '회차 수집·번역' })).toHaveCount(0);
  await page.getByRole('button', { name: '일괄 작업' }).click();
  await expect(
    page.getByRole('dialog').getByRole('button', { name: '대기열에 추가' })
  ).toBeDisabled();
});
