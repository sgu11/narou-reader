import { expect, test } from '@playwright/test';

test('translation settings shares catalog requests and allows retry after failure', async ({
  page,
}) => {
  let requests = 0;
  let fail = true;
  await page.route('**/api/translation-models?*', async (route) => {
    requests++;
    await new Promise((resolve) => setTimeout(resolve, 150));
    if (fail) return route.fulfill({ status: 429, json: { error: 'rate limited' } });
    return route.fulfill({
      json: {
        models: [
          {
            id: 'example/model',
            name: 'Example Model',
            contextLength: null,
            promptPrice: null,
            completionPrice: null,
          },
        ],
      },
    });
  });
  await page.goto('/settings?section=translation');
  const retryButton = page.getByRole('button', { name: /다시 시도|Retry/ }).first();
  await expect(retryButton).toBeVisible();
  expect(requests).toBe(1);
  fail = false;
  await retryButton.click();
  await expect(page.getByText('Example Model').first()).toBeVisible();
  expect(requests).toBe(2);
});
