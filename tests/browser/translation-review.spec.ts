import { expect, test } from '@playwright/test';

test('keeps one glossary status request in flight and recovers from a missing job', async ({
  page,
}) => {
  const jobId = '00000000-0000-4000-8000-000000000033';
  let polls = 0;
  let releaseStatus!: () => void;
  const statusGate = new Promise<void>((resolve) => {
    releaseStatus = resolve;
  });
  await page.clock.install();
  await page.route('**/api/novels/*/glossary', (route) =>
    route.fulfill({ json: { activeJob: { id: jobId } } })
  );
  await page.route(`**/api/jobs/${jobId}`, async (route) => {
    polls++;
    await statusGate;
    await route.fulfill({ status: 404, json: { error: 'Job not found' } });
  });

  await page.goto('/library');
  await page
    .getByRole('link', { name: /작품 열기|Open book/i })
    .first()
    .click();
  await page.getByRole('link', { name: /^(글로서리|Glossary)$/ }).click();
  try {
    await expect(page.getByRole('button', { name: /추출 중|Extracting/ })).toBeDisabled();
    await expect.poll(() => polls).toBe(1);
    await page.clock.fastForward(5_500);
    expect(polls).toBe(1);
  } finally {
    releaseStatus();
  }
  await expect(
    page.getByText(
      /번역본에서 인명·지명 후보를 추출하지 못했습니다|Could not extract names from translations/
    )
  ).toBeVisible();
  await expect(
    page.getByRole('button', {
      name: /^(번역본에서 후보 추출|Extract from translations)$/,
    })
  ).toBeEnabled();
  await page.clock.fastForward(10_000);
  expect(polls).toBe(1);
});

test('filters possible omissions and opens bilingual review without advancing reading progress', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let progressWrites = 0;
  await page.route('**/api/progress', (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    progressWrites++;
    return route.fulfill({ status: 204 });
  });

  await page.goto('/library');
  await page
    .getByRole('link', { name: /작품 열기|Open book/i })
    .first()
    .click();
  await expect(page).toHaveURL(/\/novels\/[0-9a-f-]+$/);
  const workspace = page.locator('#episodes');
  const filter = workspace.getByRole('button', {
    name: /품질 확인 [1-9]|Quality check [1-9]/i,
  });
  const row = workspace.getByRole('article').filter({ hasText: '第3章 テスト' });
  const badge = row.getByRole('link', { name: /누락 의심|Possible omission/i });
  await expect(badge).toHaveText(/누락 의심|Possible omission/);
  await filter.click();
  await expect(filter).toHaveAttribute('aria-pressed', 'true');
  await expect(workspace.locator('[data-episode-number="1"]')).toHaveCount(0);
  await badge.click();
  await expect(page).toHaveURL(/\/reader\/[0-9a-f-]+\?review=novel$/);

  const bilingual = page.locator('[data-bilingual-text]');
  await expect(bilingual).toBeVisible();
  await expect(bilingual).toContainText('市場へ出かけた。');
  await expect(bilingual).toContainText('이것은 제3장의 테스트 번역 콘텐츠입니다.');

  const episodeId = new URL(page.url()).pathname.split('/').at(-1);
  const statusPath = `/api/translations/episodes/${episodeId}`;
  const response = await page.request.get(`${statusPath}/status`);
  expect(response.ok()).toBe(true);
  const [saved] = (await response.json()).translations;
  let requestBody: unknown;
  await page.route(`**${statusPath}/request`, (route) => {
    requestBody = route.request().postDataJSON();
    return route.fulfill({ status: 202, json: { translationId: saved.id, status: 'available' } });
  });
  await page.getByRole('button', { name: /모델|Model/ }).click();
  await page
    .getByRole('button', { name: /재번역|Re-translate/ })
    .first()
    .click();
  await expect.poll(() => requestBody).toMatchObject({ replacesTranslationId: saved.id });
  await expect(bilingual).toBeVisible();

  await page.getByRole('link', { name: /누락 의심 목록으로|Back to possible omissions/i }).click();
  await expect(page).toHaveURL(
    /\/novels\/[0-9a-f-]+\?episode=[0-9a-f-]+&filter=paragraph-shortfall$/
  );
  await expect(
    workspace.getByRole('button', { name: /누락 의심 [1-9]|Possible omission [1-9]/i })
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(row).toHaveAttribute('data-episode-target', '');
  expect(progressWrites).toBe(0);
});

test('starts a scoped re-translation after confirming the flagged episode count', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const submitted: unknown[] = [];
  await page.route(/\/api\/novels\/[^/]+\/episode-work$/, (route) => {
    const input = route.request().postDataJSON();
    expect(input.selection.filter).toBe('paragraph-shortfall');
    if (input.expected) {
      submitted.push(input);
      return route.fulfill({ status: 202, json: { queued: 1 } });
    }
    return route.fulfill({
      json: {
        available: 1,
        total: 1,
        collect: 0,
        translate: 0,
        excluded: 0,
        busy: 0,
        numbers: [3],
        signature: '1'.repeat(64),
      },
    });
  });

  await page.goto('/library');
  await page
    .getByRole('link', { name: /작품 열기|Open book/i })
    .first()
    .click();
  await page.getByRole('button', { name: /품질 확인|Quality check/ }).click();
  const action = page.getByRole('button', {
    name: /누락 의심 일괄 재번역|Re-translate possible omissions/,
  });
  await action.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText(/재번역 1화|Retranslate · 1 chapters/);
  await page.screenshot({ path: testInfo.outputPath('confirm-shortfall-retranslation.png') });
  await dialog.getByRole('button', { name: /취소|Cancel/ }).click();
  expect(submitted).toHaveLength(0);
  await action.click();
  await dialog.getByRole('button', { name: /대기열에 추가|Add to queue/ }).click();
  await expect(page.getByText(/대기열에 1화를 추가|Added 1 chapters/)).toBeVisible();
  expect(submitted).toHaveLength(1);
});
