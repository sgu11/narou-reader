import { expect, test } from '@playwright/test';

test('opens the global queue and cancels one planned chapter without cancelling its session', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const id = '00000000-0000-4000-8000-000000000023';
  const first = '00000000-0000-4000-8000-000000000024';
  const next = '00000000-0000-4000-8000-000000000025';
  let skipped = false;
  let all = false;
  const requests: unknown[] = [];
  await page.route(/\/api\/translations\/queue\?/, (route) => {
    const summary = new URL(route.request().url()).searchParams.get('limit') === '0';
    return route.fulfill({
      json: {
        total: all ? 0 : 1,
        running: all ? 0 : 1,
        queued: 0,
        stalled: 0,
        remainingEpisodes: all ? 0 : skipped ? 1 : 2,
        items:
          summary || all
            ? []
            : [
                {
                  id,
                  kind: 'session',
                  novelId: id,
                  novelTitleJa: '作品',
                  novelTitleKo: '회차 선택 검증',
                  episodeNumber: 4,
                  modelName: 'fixture-model',
                  priority: 2,
                  status: 'running',
                  completedEpisodes: 1,
                  skippedEpisodes: skipped ? 1 : 0,
                  remainingEpisodes: skipped ? 1 : 2,
                  totalEpisodes: 3,
                  createdAt: '2026-12-01T00:00:00Z',
                },
              ],
      },
    });
  });
  await page.route(`**/api/translations/queue/sessions/${id}**`, (route) =>
    route.fulfill({
      json: {
        total: 3,
        offset: 1,
        items: [
          {
            episodeId: first,
            episodeNumber: 4,
            titleJa: '四',
            titleKo: '네 번째',
            index: 1,
            status: 'running',
            cancellable: false,
          },
          {
            episodeId: next,
            episodeNumber: 7,
            titleJa: '七',
            titleKo: '일곱 번째',
            index: 2,
            status: skipped ? 'skipped' : 'queued',
            cancellable: !skipped,
          },
        ],
      },
    })
  );
  await page.route('**/api/translations/queue/cancel', (route) => {
    const body = route.request().postDataJSON();
    requests.push(body);
    if ('all' in body) all = true;
    else skipped = true;
    return route.fulfill({ json: { cancelled: 1 } });
  });
  await page.goto('/library');
  await page.getByRole('link', { name: /번역 대기열.*2화|Translation queue.*2 chapters/ }).click();
  await expect(page.getByRole('heading', { name: /번역 대기열|Translation queue/ })).toBeVisible();
  await expect(page.getByText(/^(교정|Correction)$/)).toBeVisible();
  await page.getByRole('button', { name: /회차 목록|^Chapters$/ }).click();
  await expect(page.getByRole('checkbox', { name: /4화 선택|Select Chapter 4/ })).toBeDisabled();
  await page.getByRole('checkbox', { name: /7화 선택|Select Chapter 7/ }).check();
  await page.getByRole('button', { name: /선택 취소.*1|Cancel selected.*1/ }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: /^취소$|^Cancel$/ }).click();
  expect(requests).toHaveLength(0);
  await page.getByRole('button', { name: /선택 취소.*1|Cancel selected.*1/ }).click();
  await dialog.getByRole('button', { name: /번역 취소|Cancel translations/ }).click();
  await expect(page.getByRole('checkbox', { name: /7화 선택|Select Chapter 7/ })).toBeDisabled();
  expect(requests).toEqual([{ items: [{ kind: 'session-episode', id, episodeId: next }] }]);
  await page.getByRole('button', { name: /전체 취소|Cancel all/ }).click();
  await dialog.getByRole('button', { name: /번역 취소|Cancel translations/ }).click();
  await expect(
    page.getByRole('heading', { name: /진행 중인 번역이 없습니다|queue is empty/ })
  ).toBeVisible();
  expect(requests[1]).toEqual({ all: true });
});

test('shows queue read failure with a retry action', async ({ page }) => {
  await page.route(/\/api\/translations\/queue\?/, (route) =>
    route.fulfill({ status: 503, body: '' })
  );
  await page.goto('/queue');
  await expect(page.getByRole('button', { name: /다시 조회|Retry/ })).toBeVisible();
  await expect(
    page.getByRole('heading', { name: /진행 중인 번역이 없습니다|queue is empty/ })
  ).toHaveCount(0);
});
