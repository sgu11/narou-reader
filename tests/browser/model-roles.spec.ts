import { expect, test } from '@playwright/test';

test('server model roles and translation guidelines are shared across profiles', async ({
  page,
  request,
}, testInfo) => {
  const worker = 'deepseek/deepseek-v4-flash';
  const reviewer = 'deepseek/deepseek-v4-pro';
  const catalog = await (
    await page.request.get('/api/translation-models?provider=deepseek-native')
  ).json();
  test.skip(
    ![worker, reviewer].every((id) =>
      catalog.models?.some((model: { id: string }) => model.id === id)
    ),
    'requires the local native-model fixture catalog; never runs paid translation'
  );
  const guestBefore = await (await request.get('/api/translation-settings')).json();
  // Chromium sends Secure cookies on loopback HTTP, so run profile requests in the page.
  await page.goto('/profiles');
  const profile = await page.evaluate(async () => {
    const response = await fetch('/api/profiles', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'System model test', importGuestData: false }),
    });
    if (response.status !== 201) throw new Error(`Profile creation failed (${response.status})`);
    return (await response.json()) as { id: string };
  });
  const personalStyle = `Style for fixture profile ${profile.id}.`;
  const readProfileSettings = () =>
    page.evaluate(async () => (await fetch('/api/translation-settings')).json());
  try {
    const active = await page.evaluate(async () => (await fetch('/api/profiles/active')).json());
    expect(active.activeProfileId).toBe(profile.id);
    const saved = await page.evaluate(
      async ({ worker, reviewer, personalStyle }) => {
        const response = await fetch('/api/translation-settings', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            provider: 'deepseek-native',
            modelName: worker,
            globalPrompt: personalStyle,
            workloadOverrides: {
              translate: worker,
              title: worker,
              summary: reviewer,
              extraction: worker,
              compare: reviewer,
              bootstrap: worker,
            },
          }),
        });
        return response.ok;
      },
      { worker, reviewer, personalStyle }
    );
    expect(saved).toBe(true);
    await page.goto('/settings?section=translation');
    await expect(page.locator('[data-model-role]')).toHaveCount(3);
    const workerRow = page.locator('[data-model-role="worker"]');
    const reviewerRow = page.locator('[data-model-role="reviewer"]');
    await expect(workerRow.locator('.code-label')).toHaveText(worker);
    await expect(reviewerRow.locator('.code-label')).toHaveText(reviewer);
    const systemRow = page.locator('[data-model-role="system"]');
    await expect(systemRow.locator('.code-label')).toHaveText(worker);
    const beforeSave = (await readProfileSettings()).workloadOverrides;
    expect(beforeSave).toMatchObject({ title: worker, summary: reviewer, bootstrap: worker });
    await systemRow.getByRole('button', { expanded: false }).click();
    await systemRow.locator(`button[title="${reviewer}"]`).click();
    await expect(systemRow.locator('.code-label')).toHaveText(reviewer);
    await expect(workerRow.locator('.code-label')).toHaveText(worker);
    const savedResponse = page.waitForResponse(
      (response) =>
        response.url().endsWith('/api/translation-settings') &&
        response.request().method() === 'PUT'
    );
    await page.getByRole('button', { name: /^(저장|Save)$/ }).click();
    expect((await savedResponse).ok()).toBe(true);
    const stored = await readProfileSettings();
    expect(stored.modelName).toBe(worker);
    expect(stored.workloadOverrides).toEqual({
      translate: worker,
      title: reviewer,
      summary: reviewer,
      extraction: reviewer,
      compare: reviewer,
      bootstrap: reviewer,
    });
    expect(stored.workloadDefaults).toMatchObject({ title: reviewer, translate: worker });
    const guest = await (await request.get('/api/translation-settings')).json();
    expect(guest.workloadOverrides).toEqual(stored.workloadOverrides);
    expect(guest.modelName).toBe(worker);
    expect(guest.globalPrompt).toBe(personalStyle);
    expect(stored.globalPrompt).toBe(personalStyle);
    const promptBox = page.getByRole('textbox', {
      name: /서버 번역 지침|Server translation guidelines/,
    });
    await expect(promptBox).toHaveValue(personalStyle);
    await expect(page.getByText(/모든 프로필에 적용|apply to all profiles/)).toBeVisible();
    await page.reload();
    await expect(page.locator('[data-model-role]')).toHaveCount(3);
    await expect(page.locator('[data-model-role="reviewer"] .code-label')).toHaveText(reviewer);
    await expect(systemRow.locator('.code-label')).toHaveText(reviewer);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator('[data-model-role]')).toHaveCount(3);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true
    );
    await systemRow.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath('system-model.png') });
    await promptBox.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath('shared-translation-guidelines.png') });
  } finally {
    const restored = await request.put('/api/translation-settings', {
      data: {
        provider: guestBefore.provider,
        modelName: guestBefore.modelName,
        workloadOverrides: guestBefore.workloadOverrides,
        favoriteModels: guestBefore.favoriteModels,
        globalPrompt: guestBefore.globalPrompt,
      },
    });
    const removed = await page.request.delete(`/api/profiles/${profile.id}`);
    expect(restored.ok()).toBe(true);
    expect(removed.ok()).toBe(true);
  }
});
