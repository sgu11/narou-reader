import { expect, test } from '@playwright/test';
import type {
  V2LibraryIndexResponse,
  V2NovelDetailResponse,
  V2ReaderEpisodeResponse,
} from '../../v2/src/types/api';

test('collects one chapter and retries its translation without leaving the v2 reader', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const library = await page.request.get('/api/v2/library/index');
  const { items } = (await library.json()) as V2LibraryIndexResponse;
  const novel = items.find((item) => item.sourceId === 'n1234ab');
  expect(novel).toBeDefined();
  if (!novel) return;
  const response = await page.request.get(`/api/v2/novels/${novel.novelId}`);
  const detail = (await response.json()) as V2NovelDetailResponse;
  const episodeId = detail.episodes[0].id;
  const readerEndpoint = `/api/v2/reader/episodes/${episodeId}`;
  const initialResponse = await page.request.get(readerEndpoint);
  const original = (await initialResponse.json()) as V2ReaderEpisodeResponse;
  expect(original.translation).toBeTruthy();
  const chosenModel = 'example-v2/test-model';
  const failedId = '00000000-0000-4000-8000-000000000301';
  const completeId = '00000000-0000-4000-8000-000000000302';
  let collected = false;
  let requests = 0;

  await page.route(`**${readerEndpoint}*`, (route) => {
    const primary = new URL(route.request().url()).searchParams.get('primary');
    const completed = primary === completeId;
    return route.fulfill({
      json: {
        ...original,
        episode: {
          ...original.episode,
          fetchStatus: collected ? 'fetched' : 'pending',
          sourceTextJa: collected ? 'テスト用の原文です。' : null,
          prefaceJa: null,
          afterwordJa: null,
        },
        configuredModel: chosenModel,
        favoriteModels: [],
        translationAttempt: null,
        alignedPairs: [],
        translations: completed
          ? [{ id: completeId, modelName: chosenModel, completedAt: null }]
          : [],
        translation: completed
          ? {
              ...original.translation,
              id: completeId,
              modelName: chosenModel,
              translatedText: '검증용 번역입니다.',
            }
          : null,
      },
    });
  });
  await page.route(`**/api/novels/${novel.novelId}/episodes/${episodeId}/collect`, (route) => {
    expect(route.request().method()).toBe('POST');
    collected = true;
    return route.fulfill({ json: { status: 'fetched' } });
  });
  await page.route(`**/api/translations/episodes/${episodeId}/request`, (route) => {
    expect(route.request().postDataJSON()).toEqual({ modelName: chosenModel });
    requests += 1;
    return route.fulfill({
      status: 202,
      json: { translationId: requests === 1 ? failedId : completeId, status: 'queued' },
    });
  });
  await page.route(`**/api/translations/episodes/${episodeId}/status?*`, (route) => {
    const id = new URL(route.request().url()).searchParams.get('translationId');
    const failed = id === failedId;
    return route.fulfill({
      json: {
        id,
        status: failed ? 'failed' : 'available',
        modelName: chosenModel,
        completedAt: null,
        startedAt: null,
        failure: failed ? 'rate_limited' : null,
      },
    });
  });
  await page.route('**/api/progress', (route) => route.fulfill({ status: 204 }));

  await page.goto(`/v2/reader/${episodeId}`);
  await page.getByRole('button', { name: '이 회차 원문 수집' }).click();
  await expect(page.getByText('テスト用の原文です。', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '이 회차 번역' }).click();
  const dialog = page.getByRole('dialog', { name: '1화 번역' });
  await expect(dialog.getByLabel('번역 모델')).toHaveValue(chosenModel);
  await dialog.getByRole('button', { name: '번역 요청', exact: true }).click();
  await expect(
    page.getByRole('status').filter({ hasText: '번역 제공자의 요청 한도를 넘었습니다.' })
  ).toBeVisible();
  await page.getByRole('button', { name: '번역 다시 시도' }).click();
  await dialog.getByRole('button', { name: '번역 요청', exact: true }).click();
  await page.getByRole('link', { name: '새 판본 열기' }).click();
  await expect(page).toHaveURL(`/v2/reader/${episodeId}?primary=${completeId}`);
  await expect(page.getByText('검증용 번역입니다.', { exact: true })).toBeVisible();
  expect(requests).toBe(2);
});
