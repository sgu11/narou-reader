import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { expect, test } from '@playwright/test';

async function moduleUrl(file: string) {
  const source = await readFile(file, 'utf8');
  const script = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
  }).outputText;
  return `data:text/javascript;base64,${Buffer.from(script).toString('base64')}`;
}

test('visible online tab retries transient failures without losing reading time', async ({
  page,
}) => {
  await page.route('http://progress.test/', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<html></html>' })
  );
  const requests: Record<string, unknown>[] = [];
  await page.route('http://progress.test/api/progress', (route) => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({
      status: requests.length === 1 ? 503 : requests.length === 2 ? 429 : 200,
      contentType: 'application/json',
      body: requests.length >= 3 ? '{"ok":true}' : '{}',
    });
  });
  await page.goto('http://progress.test/');
  await page.clock.install();
  const dbUrl = await moduleUrl('src/lib/offline/db.ts');
  const profileUrl = await moduleUrl('src/lib/offline/profile.ts');
  const queueSource = await readFile('src/lib/offline/progress-queue.ts', 'utf8');
  const queueScript = ts
    .transpileModule(queueSource, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
    })
    .outputText.replaceAll("'./db'", JSON.stringify(dbUrl))
    .replaceAll("'./profile'", JSON.stringify(profileUrl));
  await page.addScriptTag({
    type: 'module',
    content: `${queueScript}\nwindow.progressRetry = { queueProgressUpdate, registerProgressSyncListeners };`,
  });
  await page.waitForFunction(() => 'progressRetry' in window);
  await page.evaluate(async () => {
    const api = (
      window as unknown as { progressRetry: typeof import('../../src/lib/offline/progress-queue') }
    ).progressRetry;
    await api.queueProgressUpdate({
      episodeId: 'retry-episode',
      language: 'ko',
      scrollAnchor: 'p-9',
      progressPercent: 80,
      clientUpdatedAt: '2026-01-01T00:00:00.000Z',
    });
    const cleanup = api.registerProgressSyncListeners();
    Object.assign(window, { stopProgressRetry: cleanup });
  });
  await expect.poll(() => requests.length).toBe(1);
  await page.clock.fastForward(30_000);
  await expect.poll(() => requests.length).toBe(2);
  await page.clock.fastForward(60_000);
  await expect.poll(() => requests.length).toBe(3);
  expect(requests.every((request) => request.clientUpdatedAt === '2026-01-01T00:00:00.000Z')).toBe(
    true
  );
  await page.clock.fastForward(300_000);
  expect(requests).toHaveLength(3);
  await page.evaluate(async () => {
    const api = (
      window as unknown as { progressRetry: typeof import('../../src/lib/offline/progress-queue') }
    ).progressRetry;
    await api.queueProgressUpdate({
      episodeId: 'later-episode',
      language: 'ko',
      scrollAnchor: 'p-2',
      progressPercent: 20,
    });
  });
  await page.clock.fastForward(30_000);
  await expect.poll(() => requests.length).toBe(4);
  await page.evaluate(async () => {
    const api = window as unknown as {
      progressRetry: typeof import('../../src/lib/offline/progress-queue');
      stopProgressRetry: () => void;
    };
    await api.progressRetry.queueProgressUpdate({
      episodeId: 'disposed-episode',
      language: 'ko',
      scrollAnchor: 'p-3',
      progressPercent: 30,
    });
    api.stopProgressRetry();
  });
  await page.clock.fastForward(300_000);
  expect(requests).toHaveLength(4);

  await page.evaluate(async (dbUrl) => {
    const dbApi = await import(dbUrl);
    const db = await dbApi.openOfflineDB();
    await dbApi.deletePendingProgress(db, 'guest', 'disposed-episode');
    db.close();
  }, dbUrl);
  let releaseA: (() => Promise<void>) | undefined;
  const profileRequests: string[] = [];
  await page.route('http://progress.test/api/progress', async (route) => {
    const episodeId = route.request().postDataJSON().episodeId as string;
    profileRequests.push(episodeId);
    if (episodeId === 'profile-a') {
      releaseA = () =>
        route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
    } else {
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true}' });
    }
  });
  await page.evaluate(async () => {
    const scope = window as unknown as {
      progressRetry: typeof import('../../src/lib/offline/progress-queue');
      stopProgressRetry: () => void;
    };
    await scope.progressRetry.queueProgressUpdate({
      episodeId: 'profile-a',
      language: 'ko',
      scrollAnchor: null,
      progressPercent: 10,
    });
    scope.stopProgressRetry = scope.progressRetry.registerProgressSyncListeners();
  });
  await expect.poll(() => profileRequests).toEqual(['profile-a']);
  const profileB = '00000000-0000-4000-8000-000000000002';
  await page.evaluate(
    async ({ profileUrl, profileB }) => {
      const profile = await import(profileUrl);
      profile.beginOfflineProfileTransition();
      document.documentElement.dataset.offlineProfile = profileB;
      profile.markOfflineProfileReady();
      const scope = window as unknown as {
        progressRetry: typeof import('../../src/lib/offline/progress-queue');
      };
      await scope.progressRetry.queueProgressUpdate({
        episodeId: 'profile-b',
        language: 'ko',
        scrollAnchor: null,
        progressPercent: 90,
      });
      window.dispatchEvent(new Event('offline-profile-ready'));
    },
    { profileUrl, profileB }
  );
  await releaseA!();
  await page.clock.runFor(1);
  await expect.poll(() => profileRequests).toEqual(['profile-a', 'profile-b']);
  await expect
    .poll(async () =>
      page.evaluate(
        async ({ dbUrl, profileB }) => {
          const dbApi = await import(dbUrl);
          const db = await dbApi.openOfflineDB();
          try {
            return (await dbApi.getPendingProgress(db, profileB)).length;
          } finally {
            db.close();
          }
        },
        { dbUrl, profileB }
      )
    )
    .toBe(0);
  const preserved = await page.evaluate(async (dbUrl) => {
    const dbApi = await import(dbUrl);
    const db = await dbApi.openOfflineDB();
    try {
      return (await dbApi.getPendingProgress(db, 'guest')).map(
        (row: { episodeId: string }) => row.episodeId
      );
    } finally {
      db.close();
    }
  }, dbUrl);
  expect(preserved).toEqual(['profile-a']);
  await page.evaluate(() =>
    (window as unknown as { stopProgressRetry: () => void }).stopProgressRetry()
  );
});
