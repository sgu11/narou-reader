import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { TranslationAttempt } from '@/modules/translation/api/schemas';

test.beforeEach(async ({ page }) => {
  await page.route('**/api/progress', (route) =>
    route.request().method() === 'PUT' ? route.fulfill({ status: 204 }) : route.continue()
  );
});

async function openEpisode(page: Page, number: number) {
  await page.goto('/library');
  await page.locator('a[href^="/novels/"]').first().click();
  await page
    .locator(`#episodes article[data-episode-number="${number}"]`)
    .getByRole('link', { name: new RegExp(`^#${number}\\b`) })
    .click();
  await expect(page).toHaveURL(/\/reader\/[0-9a-f-]{36}/);
  return `/api/translations/episodes/${new URL(page.url()).pathname.split('/').at(-1)}`;
}

test('tracks an exact retried request while keeping the selected bilingual translation', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const path = await openEpisode(page, 1);
  const toolbar = page.getByRole('navigation').filter({
    has: page.getByRole('button', { name: 'JA', exact: true }),
  });
  await toolbar.getByRole('button', { name: 'JA·KO', exact: true }).click();
  const bilingual = page.locator('[data-bilingual-text]');
  await expect(bilingual).toBeVisible();
  await expect(bilingual).toContainText('한글 겹받침과 글꼴 테스트');

  const summary = await (await page.request.get(`${path}/status`)).json();
  const saved = summary.translations.find(
    (record: TranslationAttempt) => record.status === 'available'
  );
  expect(saved).toBeDefined();
  const savedStatus = await page.request.get(`${path}/status?translationId=${saved.id}`);
  expect(savedStatus.status()).toBe(200);
  expect(await savedStatus.json()).toMatchObject({ id: saved.id, status: 'available' });
  expect(await savedStatus.json()).not.toHaveProperty('translatedText');

  const id = randomUUID();
  let modelName = '';
  let submissions = 0;
  let releaseFirst!: () => void;
  const firstReceipt = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  let state: TranslationAttempt['status'] | 'disconnected' = 'queued';
  let bodyFetches = 0;
  await page.route(`**${path}/request`, async (route) => {
    modelName = route.request().postDataJSON().modelName;
    if (++submissions === 1) await firstReceipt;
    await route.fulfill({ status: 202, json: { translationId: id, status: state } });
  });
  await page.route(`**${path}/status?*`, async (route) => {
    const search = new URL(route.request().url()).searchParams;
    expect(search.get('translationId')).toBe(id);
    if (state === 'disconnected') return route.fulfill({ status: 503 });
    return route.fulfill({
      json: {
        id,
        status: state,
        modelName,
        startedAt: state === 'processing' ? new Date(Date.now() - 20_000).toISOString() : null,
        completedAt: state === 'available' ? new Date().toISOString() : null,
        failure: state === 'failed' ? 'rate_limited' : null,
      } satisfies TranslationAttempt,
    });
  });
  await page.route(`**${path.replace('/translations/', '/reader/')}?primary=${id}`, (route) => {
    bodyFetches++;
    return route.fulfill({
      json: {
        translation: {
          id,
          status: 'available',
          modelName,
          translatedText: '검증용 새 번역입니다.',
          translatedPreface: null,
          translatedAfterword: null,
        },
      },
    });
  });

  const status = toolbar.locator('[data-translation-status]');
  await toolbar.getByRole('button', { name: /모델|Model/ }).click();
  const menu = await toolbar.getByRole('group').boundingBox();
  expect(menu).not.toBeNull();
  expect(menu!.x + menu!.width).toBeLessThanOrEqual(390);
  await toolbar
    .getByRole('button', { name: /재번역|Re-translate/ })
    .first()
    .click();
  await expect(status.getByRole('status')).toHaveText(/요청 보내는 중|Sending request/);
  releaseFirst();
  await expect(status.getByRole('status')).toHaveText(/대기 중|Queued/);
  await expect(status.getByText(/test-model 번역 읽는 중|Reading test-model/)).toBeVisible();
  await expect(bilingual).toContainText('한글 겹받침과 글꼴 테스트');

  state = 'processing';
  await expect(status.getByRole('status')).toHaveText(/처리 중|Processing/);
  await expect(status.getByText(/경과|Elapsed/)).toBeVisible();

  state = 'disconnected';
  await expect(status.getByRole('status')).toHaveText(/연결 복구 중|Reconnecting/);
  state = 'failed';
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(status.getByRole('status')).toHaveText(/모델 요청 한도|model is rate limited/);
  await expect(bilingual).toContainText('한글 겹받침과 글꼴 테스트');

  state = 'queued';
  await status.getByRole('button', { name: /다시 시도|Retry/ }).click();
  await expect(status.getByRole('status')).toHaveText(/대기 중|Queued/);
  expect(submissions).toBe(2);
  state = 'available';
  const open = status.getByRole('button', { name: /번역 열기|Open translation/ });
  await expect(open).toBeVisible();
  expect(bodyFetches).toBe(0);
  await expect(bilingual).toContainText('한글 겹받침과 글꼴 테스트');
  await open.click();
  await expect(bilingual).toBeVisible();
  await expect(bilingual).toContainText('검증용 새 번역입니다.');
  expect(bodyFetches).toBe(1);
});

test('an already available first request can be opened without switching the original on receipt', async ({
  page,
}) => {
  const path = await openEpisode(page, 4);
  const id = randomUUID();
  const modelName = 'test-cached-model';
  await page.route(`**${path}/request`, (route) =>
    route.fulfill({ status: 202, json: { translationId: id, status: 'available' } })
  );
  await page.route(`**${path}/status?*`, (route) => {
    const query = new URL(route.request().url()).searchParams;
    expect(query.get('translationId')).toBe(id);
    return route.fulfill({
      json: {
        id,
        modelName,
        status: 'available',
        startedAt: null,
        completedAt: null,
        failure: null,
      },
    });
  });
  await page.route(`**${path.replace('/translations/', '/reader/')}?primary=${id}`, (route) =>
    route.fulfill({
      json: {
        translation: {
          id,
          status: 'available',
          modelName,
          translatedText: '캐시된 첫 번역입니다.',
          translatedPreface: null,
          translatedAfterword: null,
        },
      },
    })
  );
  const toolbar = page.getByRole('navigation').filter({
    has: page.getByRole('button', { name: 'JA', exact: true }),
  });
  await toolbar.getByRole('button', { name: /번역|Translate/ }).click();
  await toolbar
    .getByRole('group')
    .getByRole('button', { name: /번역|Translate/ })
    .first()
    .click();
  const status = toolbar.locator('[data-translation-status]');
  await expect(status.getByRole('status')).toHaveText(
    /test-cached-model.*(번역 완료|Translation ready)/
  );
  await expect(page.locator('[data-original-text]')).toBeVisible();
  await status.getByRole('button', { name: /번역 열기|Open translation/ }).click();
  await expect(page.locator('[data-reader-text]')).toContainText('캐시된 첫 번역입니다.');
  await expect(page.locator('[data-reader-text]')).toBeVisible();
});

test('favorite models appear as distinct quick retranslation choices', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const settings = '/api/translation-settings';
  const initial = await (await page.request.get(settings)).json();
  const favorite =
    initial.modelName === 'deepseek/deepseek-v4-pro'
      ? 'deepseek/deepseek-v4-flash'
      : 'deepseek/deepseek-v4-pro';
  const update = await page.request.put(settings, {
    data: { favoriteModels: [initial.modelName, favorite] },
  });
  expect(update.ok()).toBe(true);

  try {
    const path = await openEpisode(page, 1);
    const id = randomUUID();
    await page.route(`**${path}/request`, (route) => {
      expect(route.request().postDataJSON()).toEqual({ modelName: favorite });
      return route.fulfill({ status: 202, json: { translationId: id, status: 'queued' } });
    });
    await page.route(`**${path}/status?*`, (route) => {
      expect(new URL(route.request().url()).searchParams.get('translationId')).toBe(id);
      return route.fulfill({
        json: {
          id,
          status: 'queued',
          modelName: favorite,
          startedAt: null,
          completedAt: null,
          failure: null,
        } satisfies TranslationAttempt,
      });
    });
    const toolbar = page.getByRole('navigation').filter({
      has: page.getByRole('button', { name: 'JA', exact: true }),
    });
    await toolbar.getByRole('button', { name: 'KO', exact: true }).click();
    const modelMenuButton = toolbar.getByRole('button', { name: /^(모델|Model)/ });
    await modelMenuButton.click();
    const menu = toolbar.getByRole('group');
    const candidates = menu.getByRole('button', { name: /^(재번역|Re-translate)/ });
    await expect(candidates).toHaveCount(2);
    await expect(candidates.nth(0)).toHaveAttribute('title', initial.modelName);
    await expect(candidates.nth(1)).toHaveAttribute('title', favorite);
    await candidates.nth(1).click();
    const status = toolbar.locator('[data-translation-status]').getByRole('status');
    await expect(status).toContainText(favorite.split('/').pop()!);
    await expect(status).toHaveText(/대기 중|Queued/);
    await expect(page.locator('[data-reader-text]')).toBeVisible();

    await modelMenuButton.click();
    await expect(candidates.nth(1)).toBeDisabled();
    await expect(menu.getByRole('button', { name: /^test-model/ })).toBeEnabled();
  } finally {
    const restore = await page.request.put(settings, {
      data: { favoriteModels: initial.favoriteModels },
    });
    expect(restore.ok()).toBe(true);
  }
});
