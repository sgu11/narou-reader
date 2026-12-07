import { readFile } from 'node:fs/promises';
import ts from 'typescript';
import { expect, test } from '@playwright/test';

test('slow acknowledgements preserve newer progress and retries preserve reading time', async ({
  page,
}) => {
  await page.route('http://progress.test/', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<html><body></body></html>' })
  );
  await page.goto('http://progress.test/');
  const source = await readFile('src/lib/offline/db.ts', 'utf8');
  const script = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
  }).outputText;
  await page.addScriptTag({
    type: 'module',
    content: `${script}\nwindow.progressDb = { openOfflineDB, upsertPendingProgress, getPendingProgress, deletePendingProgress, updatePendingProgressFailure };`,
  });
  await page.waitForFunction(() => 'progressDb' in window);
  const result = await page.evaluate(async () => {
    const api = (window as unknown as { progressDb: typeof import('../../src/lib/offline/db') })
      .progressDb;
    const db = await api.openOfflineDB();
    try {
      const older = {
        episodeId: 'episode',
        language: 'ko' as const,
        scrollAnchor: 'p-1',
        progressPercent: 10,
        updatedAt: 100,
      };
      const newer = { ...older, progressPercent: 80, updatedAt: 200 };
      const [initialWrite, newerWrite] = await Promise.all([
        api.upsertPendingProgress(db, 'guest', older),
        api.upsertPendingProgress(db, 'guest', newer),
      ]);
      await api.deletePendingProgress(db, 'guest', 'episode', older.updatedAt);
      await api.updatePendingProgressFailure(
        db,
        'guest',
        'episode',
        'old failure',
        older.updatedAt
      );
      const staleWrite = await api.upsertPendingProgress(db, 'guest', older);
      const [preserved] = await api.getPendingProgress(db, 'guest');
      await api.updatePendingProgressFailure(db, 'guest', 'episode', 'HTTP 429', newer.updatedAt);
      const [retried] = await api.getPendingProgress(db, 'guest');
      await api.deletePendingProgress(db, 'guest', 'episode', newer.updatedAt);
      return {
        initialWrite,
        newerWrite,
        staleWrite,
        preserved,
        retried,
        remaining: await api.getPendingProgress(db, 'guest'),
      };
    } finally {
      db.close();
    }
  });
  expect(result).toMatchObject({ initialWrite: true, newerWrite: true, staleWrite: false });
  expect(result.preserved).toMatchObject({
    progressPercent: 80,
    createdAt: 100,
    updatedAt: 200,
    attemptCount: 2,
    lastError: null,
  });
  expect(result.retried).toMatchObject({
    progressPercent: 80,
    updatedAt: 200,
    attemptCount: 3,
    lastError: 'HTTP 429',
  });
  expect(result.remaining).toEqual([]);
});
