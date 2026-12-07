import { expect, test, type Page } from '@playwright/test';

async function openReader(page: Page) {
  await page.goto('/library');
  await page.locator('a[href^="/novels/"]').first().click();
  await page
    .locator('#episodes article[data-episode-number="1"]')
    .getByRole('link', { name: /^#1/ })
    .click();
  await expect(page.locator('[data-reader-grid]')).toBeVisible();
  await page
    .getByRole('navigation')
    .filter({ has: page.getByRole('button', { name: 'JA', exact: true }) })
    .getByRole('button', { name: 'KO', exact: true })
    .click();
  await expect(page.locator('[data-reader-text]')).toBeVisible();
}

async function renderedFonts(page: Page) {
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('DOM.enable');
    await session.send('CSS.enable');
    const { root } = await session.send('DOM.getDocument');
    const { nodeId } = await session.send('DOM.querySelector', {
      nodeId: root.nodeId,
      selector: '[data-reader-text] p',
    });
    return (await session.send('CSS.getPlatformFontsForNode', { nodeId })).fonts;
  } finally {
    await session.detach();
  }
}

test('fresh defaults use sepia and actual MaruBuri Regular without a GPU renderer', async ({
  page,
  context,
  baseURL,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await context.addCookies([{ name: 'reader-smoothing', value: 'on', url: baseURL! }]);
  await page.addInitScript(() => {
    if (navigator.gpu)
      navigator.gpu.requestAdapter = () => {
        throw new Error('Unexpected reader GPU request');
      };
  });
  await page.emulateMedia({ colorScheme: 'dark' });
  await openReader(page);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'sepia');
  const paragraph = page.locator('[data-reader-text] p').first();
  await page.evaluate(() => document.fonts.load('400 16px MaruBuri', '한글'));
  expect(await renderedFonts(page)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ postScriptName: 'MaruBuri-Regular', isCustomFont: true }),
    ])
  );
  expect(await paragraph.evaluate((p) => getComputedStyle(p).fontFamily)).toContain('MaruBuri');
  await expect(page.locator('canvas')).toHaveCount(0);
  await page.getByRole('button', { name: /^(리더 설정|Reader settings)$/ }).click();
  await expect(page.getByLabel(/글자 부드럽게|Smoother text/)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test.describe('mobile MaruBuri', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
  });

  test('offers every pixel size and shares it with the reading settings', async ({ page }) => {
    await openReader(page);
    const readerUrl = page.url();
    const options = page.getByRole('group', { name: /^(글자|Size)$/ });
    const paragraph = page.locator('[data-reader-text] p').first();
    await page.getByRole('button', { name: /^(리더 설정|Reader settings)$/ }).click();
    await expect(options.getByRole('button')).toHaveText([
      '15px',
      '16px',
      '17px',
      '18px',
      '19px',
      '20px',
      '21px',
      '22px',
    ]);
    await options.getByRole('button', { name: '22px' }).click();
    await expect(paragraph).toHaveCSS('font-size', '22px');
    await page.reload();
    await expect(paragraph).toHaveCSS('font-size', '22px');

    await page.goto('/settings?section=reading');
    await expect(page.getByText('22px', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: /^(글자|Size) −$/ }).click();
    await expect(page.getByText('21px', { exact: true })).toBeVisible();
    await page.goto(readerUrl);
    await expect(paragraph).toHaveCSS('font-size', '21px');
  });
  test('loads actual Bold, preserves weight during continuous scrolling and persists it', async ({
    page,
  }) => {
    await openReader(page);
    const normalFonts = await page.evaluate(() => document.fonts.load('400 16px MaruBuri', '한글'));
    expect(normalFonts.length).toBeGreaterThan(0);
    const boldResponse = page.waitForResponse((response) =>
      /\/fonts\/maruburi\/MaruBuri-Bold\.[a-f0-9]+\.woff2/.test(response.url())
    );
    await page.getByRole('button', { name: /^(리더 설정|Reader settings)$/ }).click();
    await expect(page.getByRole('button', { name: /^(Extra Bold|아주 굵게)$/ })).toHaveCount(0);
    await page.getByRole('button', { name: /^(Bold|굵게)$/ }).click();
    expect((await boldResponse).status()).toBe(200);
    await page.evaluate(() => document.fonts.load('700 16px MaruBuri', '한글'));
    expect(await renderedFonts(page)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ postScriptName: 'MaruBuri-Bold', isCustomFont: true }),
      ])
    );
    await page.keyboard.press('Escape');
    await expect(
      page.getByRole('button', { name: /^(리더 설정|Reader settings)$/ })
    ).toHaveAttribute('aria-expanded', 'false');
    const observations = await page.evaluate(async () => {
      const p = document.querySelector<HTMLElement>('[data-reader-text] p')!;
      const sizes = new Set<string>();
      const weights = new Set<string>();
      const fills = new Set<string>();
      const initialHeight = p.getBoundingClientRect().height;
      for (let i = 0; i < 40; i++) {
        scrollBy(0, i < 20 ? 220 : -220);
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        const style = getComputedStyle(p);
        sizes.add(style.fontSize);
        weights.add(style.fontWeight);
        fills.add(style.webkitTextFillColor);
      }
      return {
        sizes: [...sizes],
        weights: [...weights],
        fills: [...fills],
        heightStable: initialHeight === p.getBoundingClientRect().height,
        canvases: document.querySelectorAll('canvas').length,
      };
    });
    expect(observations).toMatchObject({
      sizes: ['17px'],
      weights: ['700'],
      heightStable: true,
      canvases: 0,
    });
    expect(observations.fills).not.toContain('rgba(0, 0, 0, 0)');
    await page.reload();
    await page.evaluate(() => document.fonts.load('700 16px MaruBuri', '한글'));
    await expect(page.locator('[data-reader-text]')).toBeVisible();
    expect(await renderedFonts(page)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ postScriptName: 'MaruBuri-Bold', isCustomFont: true }),
      ])
    );
  });
});

test('explicit system theme persists and legacy MaruBuri extra bold resolves to real Bold', async ({
  page,
  context,
  baseURL,
}) => {
  await context.addCookies([
    { name: 'theme', value: 'night', url: baseURL! },
    {
      name: 'reader-prefs',
      value: encodeURIComponent(
        JSON.stringify({ fontFamily: 'maruburi', fontWeight: 'extrabold' })
      ),
      url: baseURL!,
    },
  ]);
  await openReader(page);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'night');
  expect(
    await page
      .locator('[data-reader-text] p')
      .first()
      .evaluate((p) => getComputedStyle(p).fontWeight)
  ).toBe('700');
  await page.goto('/settings?section=reading');
  await page.getByRole('button', { name: /System/i }).click();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'system');
  expect((await context.cookies()).find((cookie) => cookie.name === 'theme')?.value).toBe('system');
  await page.getByRole('button', { name: /Sepia/i }).click();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'sepia');
});

test('JA·KO shows the original first and recovers alignment after an inserted translation line', async ({
  page,
}) => {
  await page.goto('/library');
  const novelHref = await page.locator('a[href^="/novels/"]').first().getAttribute('href');
  await page.goto(novelHref!);
  const episodeHref = await page
    .locator('#episodes article[data-episode-number="2"]')
    .getByRole('link', { name: /^#2/ })
    .getAttribute('href');
  await page.goto(episodeHref!);
  await page.getByRole('button', { name: 'JA·KO', exact: true }).click();
  const bilingual = page.locator('[data-bilingual-text]');
  await expect(bilingual).toBeVisible();
  const inserted = bilingual.locator('.para-pair').filter({ hasText: '“네.”' });
  await expect(inserted.locator('p[lang=ko]')).toHaveText('“네.”');
  await expect(inserted.locator('.para-ja')).toHaveCount(0);
  const realigned = bilingual.locator('[data-reader-paragraph="p-2"]');
  const original = realigned.locator('p[lang=ja]:first-child');
  const translation = realigned.locator('p[lang=ko]:last-child');
  await expect(original).toHaveText(/店員がうなずく/);
  await expect(translation).toHaveText(/점원이 고개를 끄덕이는/);
  expect((await original.boundingBox())!.y).toBeLessThan((await translation.boundingBox())!.y);
  await expect(bilingual.locator('[data-reader-paragraph="p-6"] p[lang=ko]')).toHaveText(
    /낡은 저울/
  );
});
