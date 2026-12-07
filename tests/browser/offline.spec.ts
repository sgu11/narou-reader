import { expect, test, type Page } from '@playwright/test';

const downloadLabel = /^(Download for offline reading|오프라인 읽기용 저장)$/;
const savedLabel = /^(Manage saved episode|저장본 관리)$/;
const removeLabel = /^(Remove offline download|오프라인 저장 삭제)$/;

test.describe.configure({ timeout: 60_000 });

async function serviceWorkerReady(page: Page): Promise<boolean> {
  await page.goto('/', { waitUntil: 'domcontentloaded' }).catch(() => {});
  for (let i = 0; i < 20; i++) {
    const workers = await page.context().serviceWorkers();
    if (
      workers.length > 0 &&
      (await page.evaluate(() => Boolean(navigator.serviceWorker.controller)))
    )
      return true;
    await page.waitForTimeout(250);
  }
  return false;
}

async function resolveReaderHref(page: Page): Promise<string | null> {
  await page.goto('/library', { waitUntil: 'domcontentloaded' });
  const resumeLink = page.getByRole('link', { name: /이어\s*읽기|continue/i }).first();
  const continueHref = (await resumeLink.count()) ? await resumeLink.getAttribute('href') : null;

  if (continueHref?.startsWith('/reader/')) {
    return continueHref.split('#')[0] ?? continueHref;
  }

  if (continueHref?.startsWith('/novels/')) {
    await page.goto(continueHref, { waitUntil: 'domcontentloaded' });
  } else {
    const novelHref = await page
      .locator('a[href^="/novels/"]')
      .first()
      .getAttribute('href')
      .catch(() => null);
    if (!novelHref) return null;
    await page.goto(novelHref, { waitUntil: 'domcontentloaded' });
  }

  const readerHref = await page
    .locator('a[href^="/reader/"]')
    .first()
    .getAttribute('href')
    .catch(() => null);
  return readerHref ? (readerHref.split('#')[0] ?? readerHref) : null;
}

test('service worker registers and controls the page', async ({ page }) => {
  test.skip(
    !(await serviceWorkerReady(page)),
    'service worker not registered (dev mode skips offline suite)'
  );
  const workers = await page.context().serviceWorkers();
  expect(workers.length).toBeGreaterThan(0);
  expect(workers[0]!.url()).toContain('/sw.js');
});

test('a cold-cache download keeps the styled Korean body and toggle working offline', async ({
  page,
  context,
  baseURL,
}) => {
  test.skip(
    !(await serviceWorkerReady(page)),
    'service worker not registered (dev mode skips offline suite)'
  );
  await context.addCookies([{ name: 'locale', value: 'ko', url: baseURL! }]);
  const shelf = await page.request.get('/api/library?limit=1');
  const { items } = await shelf.json();
  const catalog = await page.request.get(`/api/novels/${items[0].novelId}/episodes`);
  const { episodes } = await catalog.json();
  const episode = episodes.find(
    (candidate: { fetchStatus: string; hasTranslation: boolean }) =>
      candidate.fetchStatus === 'fetched' && candidate.hasTranslation
  );
  expect(episode, 'requires a seeded, translated episode').toBeTruthy();
  await page.route('**/api/progress', (route) =>
    route.request().method() === 'PUT' ? route.fulfill({ status: 204 }) : route.continue()
  );
  await page.goto(`/reader/${episode.id}`);

  const nav = page.locator('nav').filter({ has: page.getByRole('button', { name: 'JA·KO' }) });
  const korean = page.locator('[data-reader-text]');
  const japanese = page.locator('[data-original-text]');
  const download = nav.getByRole('button', { name: downloadLabel });
  const saved = nav.getByRole('button', { name: savedLabel });
  await expect(download).toBeVisible();
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  const staticName = await page.evaluate(async () => {
    const name = (await caches.keys()).find((key) => key.startsWith('static-v'));
    if (!name) throw new Error('Static cache missing');
    await caches.delete(name);
    return name;
  });
  await download.press('Enter');
  await expect(saved).toBeVisible({ timeout: 15_000 });

  const { staticPaths, fontPaths } = await page.evaluate(async (name) => {
    const staticCache = await caches.open(name);
    const fontCache = await caches.open('reader-fonts-v1');
    return {
      staticPaths: (await staticCache.keys()).map((entry) => new URL(entry.url).pathname),
      fontPaths: (await fontCache.keys()).map((entry) => new URL(entry.url).pathname),
    };
  }, staticName);
  expect(staticPaths.some((path) => /\/_next\/static\/.*\.css$/.test(path))).toBe(true);
  expect(staticPaths).toContain('/offline-reader.js');
  expect(fontPaths.some((path) => /\/fonts\/maruburi\/.*\.woff2$/.test(path))).toBe(true);

  await context.setOffline(true);
  await cdp.send('ServiceWorker.enable');
  await cdp.send('ServiceWorker.stopAllWorkers');
  const restoredEpisode = await page.evaluate(async (episodeId) => {
    const response = await fetch(`/api/reader/episodes/${episodeId}`);
    return (await response.json()).episode.id;
  }, episode.id);
  expect(restoredEpisode).toBe(episode.id);

  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('html')).toHaveAttribute('data-offline-reader', 'true');
  await page.getByRole('button', { name: 'KO', exact: true }).press('Enter');
  await expect(korean.locator('[data-reader-paragraph]').first()).toBeVisible();
  await expect(korean).toHaveCSS('font-size', '17px');
  await expect(korean).toHaveCSS('line-height', '30.6px');
  const readerSettings = page.getByRole('button', { name: '리더 설정', exact: true });
  await readerSettings.click();
  await page
    .getByRole('group', { name: '글자', exact: true })
    .getByRole('button', { name: '22px' })
    .click();
  await expect(korean).toHaveCSS('font-size', '22px');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'KO', exact: true }).press('Enter');
  await expect(korean).toHaveCSS('font-size', '22px');
  await page.getByRole('button', { name: 'JA', exact: true }).press('Enter');
  await expect(japanese).toBeVisible();
  await expect(korean).toBeHidden();

  await page.close();
  const reopened = await context.newPage();
  await reopened.goto('/library', { waitUntil: 'domcontentloaded' });
  await expect(reopened.getByRole('heading', { name: '오프라인 서재' })).toBeVisible();
  await reopened.locator(`a[href="/offline/novels/${items[0].novelId}"]`).click();
  await reopened.locator(`a[href="/offline/reader/${episode.id}"]`).first().click();
  await expect(reopened.locator('[data-reader-paragraph]:visible').first()).toBeVisible();
});

test('removing the downloaded episode clears the offline affordance', async ({ page }) => {
  test.skip(
    !(await serviceWorkerReady(page)),
    'service worker not registered (dev mode skips offline suite)'
  );

  const readerHref = await resolveReaderHref(page);
  if (!readerHref) {
    test.skip(true, 'no reader episode available in the DB — skipping offline remove smoke');
    return;
  }

  await page.goto(readerHref, { waitUntil: 'domcontentloaded' });

  const download = page.getByRole('button', { name: downloadLabel });
  await expect(download).toBeVisible();
  await download.press('Enter');
  const manage = page.getByRole('button', { name: savedLabel });
  await expect(manage).toBeVisible({ timeout: 15_000 });
  await manage.press('Enter');
  await page.getByRole('dialog').getByRole('button', { name: removeLabel }).click();
  await expect(download).toBeVisible({ timeout: 10_000 });
});

test('reconciles an interrupted download and missing cache without removing an intact episode', async ({
  page,
  context,
}) => {
  expect(await serviceWorkerReady(page)).toBe(true);
  await page.goto('/library', { waitUntil: 'domcontentloaded' });
  const novelHref = await page
    .getByRole('link', { name: /작품 열기|Open book/i })
    .first()
    .getAttribute('href');
  const novelId = new URL(novelHref!, page.url()).pathname.split('/').at(-1);
  const response = await page.request.get(`/api/novels/${novelId}/episodes`);
  expect(response.ok()).toBe(true);
  const { episodes } = (await response.json()) as {
    episodes: Array<{ id: string; fetchStatus: string }>;
  };
  const hrefs = episodes
    .filter(({ fetchStatus }) => fetchStatus === 'fetched')
    .map(({ id }) => `/reader/${id}`);
  expect(hrefs.length).toBeGreaterThanOrEqual(3);
  const [broken, orphan, intact] = hrefs;
  const saved = page.getByRole('button', { name: savedLabel });
  for (const href of [broken!, intact!]) {
    await page.goto(href, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: downloadLabel }).press('Enter');
    await expect(saved).toBeVisible({ timeout: 15_000 });
  }

  const cacheState = {
    brokenId: broken!.split('/').at(-1)!,
    orphanId: orphan!.split('/').at(-1)!,
    intactId: intact!.split('/').at(-1)!,
  };
  await page.evaluate(async ({ brokenId, orphanId }) => {
    const worker = navigator.serviceWorker.controller;
    if (!worker) throw new Error('No active worker');
    const cache = await caches.open('reader-api-download:guest');
    await cache.delete(
      new URL(`/api/reader/episodes/${brokenId}?__offline_profile=guest`, location.origin)
    );
    const channel = new MessageChannel();
    const result = new Promise<{ success: boolean }>((resolve) => {
      channel.port1.onmessage = ({ data }) => resolve(data);
    });
    await navigator.locks.request('shosetu:offline-metadata:guest', async () => {
      worker.postMessage(
        {
          type: 'DOWNLOAD_EPISODE',
          profileKey: 'guest',
          coordinated: true,
          episodeId: orphanId,
          apiUrl: `/api/reader/episodes/${orphanId}`,
          readerUrl: `/reader/${orphanId}`,
        },
        [channel.port2]
      );
      if (!(await result).success) throw new Error('Could not stage cache-only download');
      channel.port1.close();
    });
  }, cacheState);
  await page.close();

  const reopened = await context.newPage();
  await reopened.goto('/library', { waitUntil: 'domcontentloaded' });
  await expect
    .poll(() =>
      reopened.evaluate(async ({ brokenId, orphanId, intactId }) => {
        const api = await caches.open('reader-api-download:guest');
        const pages = await caches.open('reader-page-download:guest');
        const profileUrl = (path: string) =>
          new URL(`${path}?__offline_profile=guest`, location.origin);
        const storage = await new Promise<IDBDatabase>((resolve, reject) => {
          const req = indexedDB.open('shosetu-offline');
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        const index = await new Promise<string[]>((resolve, reject) => {
          const req = storage
            .transaction('offline_episodes_v2')
            .objectStore('offline_episodes_v2')
            .getAllKeys();
          req.onsuccess = () => resolve(req.result as string[]);
          req.onerror = () => reject(req.error);
        });
        storage.close();
        return {
          brokenListed: index.includes(`guest:${brokenId}`),
          brokenPage: Boolean(await pages.match(profileUrl(`/reader/${brokenId}`))),
          orphanPage: Boolean(await pages.match(profileUrl(`/reader/${orphanId}`))),
          orphanApi: Boolean(await api.match(profileUrl(`/api/reader/episodes/${orphanId}`))),
          intactListed: index.includes(`guest:${intactId}`),
          intactPage: Boolean(await pages.match(profileUrl(`/reader/${intactId}`))),
        };
      }, cacheState)
    )
    .toEqual({
      brokenListed: false,
      brokenPage: false,
      orphanPage: false,
      orphanApi: false,
      intactListed: true,
      intactPage: true,
    });
});

test('a stale tab cannot write progress or replace downloads after another tab selects a profile', async ({
  page,
  context,
}) => {
  expect(await serviceWorkerReady(page)).toBe(true);
  const readerHref = await resolveReaderHref(page);
  expect(readerHref).toBeTruthy();
  await page.goto(readerHref!);
  await page.getByRole('button', { name: downloadLabel }).click();
  await expect(page.getByRole('button', { name: savedLabel })).toBeVisible();

  const other = await context.newPage();
  await other.goto('/profiles');
  const created = await other.request.post('/api/profiles', {
    data: { displayName: 'Offline profile switch test', importGuestData: false },
  });
  expect(created.status()).toBe(201);
  const { id } = await created.json();
  try {
    const episodeId = readerHref!.split('/').at(-1)!;
    const apiUrl = `/api/reader/episodes/${episodeId}`;
    const result = await page.evaluate(
      async ({ apiUrl, episodeId, readerHref }) => {
        const cached = await caches.open('reader-api-download:guest');
        const cacheKey = new URL(apiUrl, location.origin);
        cacheKey.searchParams.set('__offline_profile', 'guest');

        const live = await fetch(apiUrl);
        const progress = await fetch('/api/progress', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', 'X-Shosetu-Offline-Profile': 'guest' },
          body: JSON.stringify({ episodeId, language: 'ko', progressPercent: 73 }),
        });
        const controller = navigator.serviceWorker.controller;
        if (!controller) throw new Error('Reader is uncontrolled');
        const channel = new MessageChannel();
        const reply = new Promise<{ success: boolean; error?: string }>((resolve) => {
          channel.port1.onmessage = (event) => resolve(event.data);
        });
        controller.postMessage(
          {
            type: 'DOWNLOAD_EPISODE',
            profileKey: 'guest',
            episodeId,
            apiUrl,
            readerUrl: readerHref,
          },
          [channel.port2]
        );

        return {
          pageProfile: document.documentElement.dataset.offlineProfile,
          liveProfile: live.headers.get('X-Shosetu-Offline-Profile'),
          cachedProfile: (await cached.match(cacheKey.href))?.headers.get(
            'X-Shosetu-Offline-Profile'
          ),
          progressStatus: progress.status,
          download: await reply,
          progress: (await live.json()).progress,
        };
      },
      { apiUrl, episodeId, readerHref: readerHref! }
    );

    expect(result).toMatchObject({
      pageProfile: 'guest',
      liveProfile: id,
      cachedProfile: 'guest',
      progressStatus: 409,
      download: { success: false, error: expect.stringContaining('Profile changed') },
      progress: null,
    });
    // The Playwright Node request client drops Secure cookies on loopback HTTP.
    const selected = await other.evaluate(async (url) => {
      const response = await fetch(url, { cache: 'no-store' });
      return {
        status: response.status,
        profile: response.headers.get('X-Shosetu-Offline-Profile'),
        progress: (await response.json()).progress,
      };
    }, apiUrl);
    expect(selected).toEqual({ status: 200, profile: id, progress: null });
  } finally {
    await other.request.delete(`/api/profiles/${id}`);
    await other.close();
  }
});

test.describe('saved reading on a phone', () => {
  test.use({ viewport: { width: 393, height: 852 }, isMobile: true, hasTouch: true });

  test('browse a book, resume the paragraph and open the next saved episode without the server', async ({
    page,
    context,
    baseURL,
  }) => {
    await context.addCookies([{ name: 'locale', value: 'ko', url: baseURL! }]);
    expect(await serviceWorkerReady(page)).toBe(true);
    const shelf = await page.request.get('/api/library?limit=1');
    const { items } = await shelf.json();
    const novelId: string = items[0].novelId;
    const catalog = await page.request.get(`/api/novels/${novelId}/episodes`);
    const { episodes } = await catalog.json();
    const [first, next] = episodes.filter(
      (e: { fetchStatus: string; hasTranslation: boolean }) =>
        e.fetchStatus === 'fetched' && e.hasTranslation
    );
    for (const episode of [first, next]) {
      await page.goto(`/reader/${episode.id}`, { waitUntil: 'domcontentloaded' });
      await page.getByRole('button', { name: '더 보기' }).tap();
      await page.getByRole('menuitem', { name: downloadLabel }).tap();
      await expect(page.getByRole('menuitem', { name: savedLabel })).toBeVisible();
    }
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    await cdp.send('ServiceWorker.enable');
    const reader = await context.newPage();
    await context.setOffline(true);
    await cdp.send('ServiceWorker.stopAllWorkers');
    await cdp.detach();
    await page.close();
    await reader.goto('/library', { waitUntil: 'domcontentloaded' });
    const contentsUrl = `/offline/novels/${novelId}`;
    const savedUrl = (id: string) => `/offline/reader/${id}`;
    await reader.locator(`a[href="${contentsUrl}"]`).tap();
    await reader
      .locator(`a[href="${savedUrl(first.id)}"]`)
      .first()
      .tap();
    await reader.getByRole('button', { name: 'KO', exact: true }).tap();
    const paragraph = reader.locator('[data-reader-paragraph]:visible').nth(18);
    await paragraph.evaluate((p) => p.scrollIntoView({ block: 'center' }));
    const position = await paragraph.evaluate((p) => p.getBoundingClientRect().top);
    await expect
      .poll(() =>
        reader.evaluate(() =>
          Object.keys(localStorage).some(
            (k) =>
              k.includes('reader-session:') &&
              Number(JSON.parse(localStorage[k]).progressPercent) > 0
          )
        )
      )
      .toBe(true);
    await reader.close();
    const reopened = await context.newPage();
    await reopened.goto('/offline');
    await reopened
      .locator(`a[href="${savedUrl(first.id)}"]`)
      .first()
      .tap();
    const restored = reopened.locator('[data-reader-paragraph]:visible').nth(18);
    await expect
      .poll(() =>
        restored.evaluate((p, y) => Math.abs(p.getBoundingClientRect().top - y), position)
      )
      .toBeLessThan(80);

    const unexpected: string[] = [];
    await context.route(/\/(?:offline\/|reader\/|api\/reader\/)/, (route) => {
      unexpected.push(new URL(route.request().url()).pathname);
      return route.abort('internetdisconnected');
    });
    await context.setOffline(false);
    await reopened
      .locator(`a[href="${savedUrl(next.id)}"]`)
      .last()
      .tap();
    await expect(reopened).toHaveURL(new RegExp(next.id + '$'));
    await expect(reopened.locator('[data-reader-paragraph]:visible').first()).toBeVisible();
    await reopened.locator(`a[href="${contentsUrl}"]`).last().tap();
    await expect(reopened.locator(`a[href="${savedUrl(next.id)}"]`).last()).toBeVisible();
    expect(unexpected).toEqual([]);
  });
});
