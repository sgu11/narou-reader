import { expect, test, type Page } from '@playwright/test';
import type {
  EpisodeWorkPreview,
  EpisodeWorkSelection,
} from '../../src/modules/translation/api/episode-work-schema';
import type { V2LibraryIndexResponse, V2NovelDetailResponse } from '../../v2/src/types/api';

async function workFixture(page: Page) {
  const library = await page.request.get('/api/v2/library/index');
  const { items } = (await library.json()) as V2LibraryIndexResponse;
  const novel = items.find((item) => item.sourceId === 'n1234ab');
  if (!novel) throw new Error('The browser library fixture is required');
  const detailPath = `/api/v2/novels/${novel.novelId}`;
  const detailResponse = await page.request.get(detailPath);
  expect(detailResponse.ok()).toBe(true);
  const detail = (await detailResponse.json()) as V2NovelDetailResponse;
  return { detail, detailPath, path: `/v2/novels/${novel.novelId}` };
}

test('keeps selected chapters across pages and confirms a fresh work preview', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { detail, detailPath, path } = await workFixture(page);
  const episodes = Array.from({ length: 105 }, (_, index) => ({
    ...detail.episodes[0],
    id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
    episodeNumber: index + 1,
    titleKo: `회차 작업 시험 ${index + 1}`,
    fetchStatus: index === 1 ? 'pending' : 'fetched',
  }));
  let collected = false;
  await page.route(`**${detailPath}`, (route) =>
    route.fulfill({
      json: {
        ...detail,
        novel: { ...detail.novel, currentEpisodeNumber: 85, totalEpisodes: 105 },
        episodes: collected
          ? episodes.map((episode) =>
              episode.episodeNumber === 2 ? { ...episode, fetchStatus: 'fetched' } : episode
            )
          : episodes,
      },
    })
  );
  await page.route(
    `**/api/novels/${detail.novel.novelId}/episodes/${episodes[1].id}/collect`,
    (route) => {
      expect(route.request().method()).toBe('POST');
      collected = true;
      return route.fulfill({ json: { status: 'fetched' } });
    }
  );

  const previews: EpisodeWorkSelection[] = [];
  const submissions: Array<{ selection: EpisodeWorkSelection; expected: string }> = [];
  const originalPlan = 'a'.repeat(64);
  const newPlan = 'b'.repeat(64);
  const models = ['fixture/model-a', 'fixture/model-b'];
  await page.route(`**/api/novels/${detail.novel.novelId}/episode-work`, (route) => {
    const { selection, expected } = route.request().postDataJSON() as {
      selection: EpisodeWorkSelection;
      expected?: string;
    };
    if (expected) {
      submissions.push({ selection, expected });
      return submissions.length === 1
        ? route.fulfill({ status: 409, json: { code: 'plan_changed' } })
        : route.fulfill({ status: 202, json: { queued: 1 } });
    }
    previews.push(selection);
    const count = submissions.length ? 1 : 2;
    const preview: EpisodeWorkPreview = {
      total: count,
      available: count,
      excluded: 2 - count,
      busy: 2 - count,
      collect: 0,
      translate: 0,
      numbers: count === 1 ? [101] : [1, 101],
      signature: submissions.length ? newPlan : originalPlan,
      model: selection.modelName ?? models[0],
      availableModels: models,
      modelLocked: false,
    };
    return route.fulfill({ json: preview });
  });

  await page.goto(path);
  const list = page.getByRole('region', { name: '회차 목록' });
  await list.getByRole('button', { name: '2화 원문 수집' }).click();
  await expect(list.getByText('2화 원문을 수집했습니다.')).toBeVisible();
  await expect(list.getByRole('button', { name: '2화 원문 수집' })).toHaveCount(0);

  await list.getByRole('button', { name: '회차 선택' }).click();
  await list.getByRole('checkbox', { name: '1화 선택', exact: true }).check();
  const pager = list.getByRole('navigation', { name: '회차 목록 페이지 이동 상단' });
  await pager.getByRole('button', { name: '다음 페이지' }).click();
  await list.getByRole('checkbox', { name: '101화 선택', exact: true }).check();
  await expect(list.getByText('2화 선택됨')).toBeVisible();
  await list.getByRole('button', { name: '선택 회차 작업' }).click();

  const dialog = page.getByRole('dialog', { name: '회차 작업' });
  await expect(dialog.getByText('실행 대상 2화')).toBeVisible();
  expect(submissions).toEqual([]);
  await dialog.getByRole('combobox', { name: '작업 종류' }).selectOption('retranslate');
  await dialog.getByRole('combobox', { name: '번역 모델' }).selectOption(models[1]);
  await dialog.getByRole('combobox', { name: '추론 수준' }).selectOption('low');
  await expect(dialog.getByText('실행 대상 2화')).toBeVisible();
  await dialog.getByRole('button', { name: '재번역 요청' }).click();
  await expect(dialog.getByRole('alert')).toContainText('회차 상태가 바뀌었습니다.');
  await expect(dialog.getByText('실행 대상 1화')).toBeVisible();
  expect(submissions).toHaveLength(1);
  await dialog.getByRole('button', { name: '재번역 요청' }).click();
  await expect(dialog).toBeHidden();
  await expect(list.getByText('1화의 작업을 요청했습니다.')).toBeVisible();
  expect(submissions).toEqual(
    [originalPlan, newPlan].map((expected) => ({
      expected,
      selection: {
        action: 'retranslate',
        limit: 'all',
        modelName: models[1],
        reasoning: 'low',
        episodeIds: [episodes[0].id, episodes[100].id],
      },
    }))
  );

  await list.getByRole('searchbox').fill('105화');
  await expect(list.getByRole('listitem')).toHaveCount(1);
  await list.getByRole('button', { name: '회차 작업', exact: true }).click();
  await dialog.getByRole('checkbox', { name: '85화 다음부터' }).check();
  await expect
    .poll(() => previews.at(-1))
    .toMatchObject({
      after: 85,
      episodeIds: [episodes[104].id],
    });
  await dialog.getByRole('button', { name: '취소' }).click();
  await expect(dialog).toBeHidden();
});

test('downloads selected episodes and opens a saved edition offline', async ({ page, context }) => {
  const { detail, path } = await workFixture(page);
  const episodes = detail.episodes
    .filter(({ fetchStatus }) => fetchStatus === 'fetched')
    .slice(0, 2);
  expect(episodes).toHaveLength(2);
  await page.route('**/api/progress', (route) =>
    route.request().method() === 'PUT' ? route.fulfill({ status: 204 }) : route.continue()
  );
  await page.goto(path);
  const list = page.getByRole('region', { name: '회차 목록' });
  await list.getByRole('button', { name: '회차 선택' }).click();
  for (const { episodeNumber } of episodes) {
    await list.getByRole('checkbox', { name: `${episodeNumber}화 선택`, exact: true }).check();
  }
  await list.getByRole('button', { name: '선택 회차 작업' }).click();
  const dialog = page.getByRole('dialog', { name: '회차 작업' });
  await dialog.getByRole('combobox', { name: '작업 종류' }).selectOption('offline');
  await expect(dialog.getByText('실행 대상 2화')).toBeVisible();
  await dialog.getByRole('button', { name: '기기에 저장', exact: true }).click();
  await expect(list.getByText('2화 저장', { exact: true })).toBeVisible();

  await context.setOffline(true);
  await list.locator(`a[href="/v2/reader/${episodes[1].id}"]`).click();
  const chapter = page.locator('.ch-header');
  await expect(chapter.getByRole('heading')).toBeVisible();
  await expect(chapter.getByText('오프라인', { exact: true })).toBeVisible();
  await expect(chapter.getByRole('button', { name: '✓ 오프라인 저장됨' })).toBeVisible();
});
