import { expect, test } from '@playwright/test';
import type { V2LibraryIndexResponse, V2NovelDetailResponse } from '../../v2/src/types/api';

test('checks new chapters from their tab and manages the household subscription', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { items } = (await (
    await page.request.get('/api/v2/library/index')
  ).json()) as V2LibraryIndexResponse;
  const { novelId } = items.find(({ sourceId }) => sourceId === 'n1234ab')!;
  const detailPath = `/api/v2/novels/${novelId}`;
  const fixture = (await (await page.request.get(detailPath)).json()) as V2NovelDetailResponse;
  let total = fixture.novel.totalEpisodes + 1;
  let lastChecked = total - 1;
  let subscribed = true;
  const checked: number[] = [];
  const subscriptionRequests: string[] = [];

  await page.route(`**${detailPath}`, (route) =>
    route.fulfill({
      json: {
        ...fixture,
        novel: {
          ...fixture.novel,
          totalEpisodes: total,
          isSubscribed: subscribed,
          newEpisodeCount: total - lastChecked,
          hasNewEpisodes: total > lastChecked,
        },
      },
    })
  );
  await page.route(`**${detailPath}/episodes/checked`, async (route) => {
    expect(route.request().method()).toBe('POST');
    const seen = route.request().postDataJSON().totalEpisodes as number;
    checked.push(seen);
    const changed = seen !== lastChecked;
    lastChecked = seen;
    await route.fulfill({ json: { changed } });
  });
  await page.route(`**/api/novels/${novelId}/episodes?refresh=1`, async (route) => {
    expect(route.request().method()).toBe('POST');
    total += 1;
    await route.fulfill({ json: { totalCount: total, episodes: fixture.episodes } });
  });
  await page.route(`**/api/library/${novelId}/subscribe`, async (route) => {
    const method = route.request().method();
    subscriptionRequests.push(method);
    subscribed = method === 'POST';
    await route.fulfill({ json: { ok: true } });
  });

  await page.goto(`/v2/novels/${novelId}?tab=translation`);
  const management = page.getByRole('group', { name: '작품 관리' });
  await expect(management.getByRole('link', { name: '원본 사이트' })).toHaveAttribute(
    'href',
    fixture.novel.sourceUrl!
  );
  expect(checked).toEqual([]);

  await page.getByRole('button', { name: '회차 목록', exact: true }).click();
  await expect.poll(() => checked).toEqual([total]);
  await management.getByRole('button', { name: '목차 갱신', exact: true }).click();
  await expect(page.getByText('최신 목차를 불러왔습니다.', { exact: true })).toBeVisible();
  await expect.poll(() => checked).toEqual([total - 1, total]);

  await management.getByRole('button', { name: '구독 해제', exact: true }).click();
  await expect(management.getByRole('button', { name: '구독하기', exact: true })).toBeEnabled();
  await expect(page.getByText('작품 구독을 해제했습니다.', { exact: true })).toBeVisible();
  await management.getByRole('button', { name: '구독하기', exact: true }).click();
  await expect(management.getByRole('button', { name: '구독 해제', exact: true })).toBeEnabled();
  expect(subscriptionRequests).toEqual(['DELETE', 'POST']);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('edits confirmed name details and restores a rejected name', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { items } = (await (
    await page.request.get('/api/v2/library/index')
  ).json()) as V2LibraryIndexResponse;
  const { novelId } = items.find(({ sourceId }) => sourceId === 'n1234ab')!;
  const detailPath = `/api/v2/novels/${novelId}`;
  const fixture = (await (await page.request.get(detailPath)).json()) as V2NovelDetailResponse;
  const confirmed = '08feb200-ad8b-4b52-9730-5ed52dc11853';
  const rejected = 'ef1c22ce-b501-4ce4-8801-36965ae06c24';
  const glossary: V2NovelDetailResponse['glossary'] = [
    {
      id: confirmed,
      termJa: '桜',
      termKo: '사쿠라',
      category: 'character',
      status: 'confirmed',
      reading: 'さくら',
      notes: '동료',
      importance: 3,
    },
    {
      id: rejected,
      termJa: '大月',
      termKo: '오쓰키',
      category: 'place',
      status: 'rejected',
      reading: null,
      notes: null,
      importance: 3,
    },
  ];
  await page.route(`**${detailPath}`, (route) => route.fulfill({ json: { ...fixture, glossary } }));
  let blocked = true;
  await page.route(`**/api/novels/${novelId}/glossary/entries/${confirmed}`, async (route) => {
    expect(route.request().method()).toBe('PUT');
    expect(route.request().postDataJSON()).toEqual({ termKo: '사쿠라 씨', notes: '' });
    if (blocked) {
      await route.fulfill({
        status: 409,
        json: { error: 'Confirmed glossary change unavailable' },
      });
      return;
    }
    glossary[0] = { ...glossary[0], termKo: '사쿠라 씨', notes: null };
    await route.fulfill({ json: { entry: glossary[0] } });
  });
  await page.route(`**/api/novels/${novelId}/glossary/entries/${rejected}`, async (route) => {
    expect(route.request().postDataJSON()).toEqual({ status: 'confirmed' });
    glossary[1] = { ...glossary[1], status: 'confirmed' };
    await route.fulfill({ json: { entry: glossary[1] } });
  });

  await page.goto(`/v2/novels/${novelId}?tab=glossary`);
  const panel = page.getByRole('region', { name: '용어집' });
  const filters = panel.getByRole('group', { name: '이름 상태' });
  await panel.getByRole('button', { name: '사쿠라 편집' }).click();
  const editor = page.getByRole('dialog', { name: '이름 편집' });
  await expect(editor.getByRole('textbox', { name: '독음' })).toHaveValue('さくら');
  await editor.getByRole('textbox', { name: '한국어 표기' }).fill('사쿠라 씨');
  await editor.getByRole('textbox', { name: '항목 메모' }).clear();
  await editor.getByRole('button', { name: '저장' }).click();
  await expect(editor.getByRole('alert')).toContainText('번역 세션이 끝난 뒤');
  await expect(editor.getByRole('textbox', { name: '한국어 표기' })).toHaveValue('사쿠라 씨');
  blocked = false;
  await editor.getByRole('button', { name: '저장' }).click();
  await expect(editor).not.toBeVisible();
  await expect(panel.getByRole('button', { name: '사쿠라 씨 편집' })).toBeVisible();

  await filters.getByRole('button', { name: '반려', exact: true }).click();
  await expect(panel.getByRole('button', { name: '사쿠라 씨 편집' })).toHaveCount(0);
  await panel.getByRole('button', { name: '오쓰키 복원' }).click();
  await expect(panel.getByText('반려한 이름을 복원했습니다.')).toBeVisible();
  await filters.getByRole('button', { name: '확정', exact: true }).click();
  await expect(panel.getByRole('button', { name: '오쓰키 편집' })).toBeVisible();
});
