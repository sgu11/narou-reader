import { expect, test as chromiumTest } from '@playwright/test';
import { test as obscuraTest } from './obscura';

const readOnlyTest = process.env.PW_OBSCURA === '1' ? obscuraTest : chromiumTest;

readOnlyTest.describe.configure({ timeout: 60_000 });

readOnlyTest('home page renders with navigation', async ({ page }) => {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const nav = page.getByRole('navigation');
  await expect(nav).toBeVisible();
  await expect(nav.getByRole('link', { name: /서재/i })).toBeVisible();
  await expect(nav.getByRole('link', { name: /프로필/i })).toBeVisible();
});

readOnlyTest('library page renders', async ({ page }) => {
  await page.goto('/library', { waitUntil: 'domcontentloaded' });
  await expect(page.getByText(/서재|library/i).first()).toBeVisible();
});

readOnlyTest('profiles page renders with create button', async ({ page }) => {
  await page.goto('/profiles', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('button', { name: /프로필|profile/i })).toBeVisible();
});

readOnlyTest('navigation stays usable on a small screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/', { waitUntil: 'domcontentloaded' });

  const nav = page.getByRole('navigation');
  await expect(nav.getByRole('link', { name: /서재/i })).toBeVisible();
  await expect(nav.getByRole('link', { name: /프로필/i })).toBeVisible();
  await expect(nav.getByRole('link', { name: /설정/i })).toBeVisible();
});

chromiumTest('creating a profile shows feedback', async ({ page }) => {
  const profileName = 'Browser test profile';
  await page.route('**/api/profiles', (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({ status: 201, contentType: 'application/json', body: '{}' })
      : route.continue()
  );

  await page.goto('/profiles', { waitUntil: 'domcontentloaded' });
  await page.getByPlaceholder(/profile name|프로필 이름/i).fill(profileName);
  await page.getByRole('button', { name: /프로필|profile/i }).click();

  await expect(
    page.getByText(/Profile created and activated|프로필을 만들고 바로 활성화했습니다/)
  ).toBeVisible({ timeout: 10_000 });
});

chromiumTest('profile creation shows feedback on empty name', async ({ page }) => {
  await page.goto('/profiles', { waitUntil: 'domcontentloaded' });
  await page.getByPlaceholder(/profile name|프로필 이름/i).fill('   ');
  await page.getByRole('button', { name: /프로필|profile/i }).click();

  await expect(page.getByText(/Enter a profile name|프로필 이름을 입력해 주세요/)).toBeVisible({
    timeout: 10_000,
  });
});
