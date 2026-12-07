import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { publishNovelEvent } from '@/modules/events/application/publish-event';
import * as schema from '@/lib/db/schema';
import { claimQueuedJob } from '@/modules/jobs/application/job-runs';
import {
  getReadingPreparation,
  previewReadingPreparation,
} from '@/modules/translation/application/reading-preparation';
import { cancelTranslationQueue } from '@/modules/translation/application/cancel-translation-queue';
import { recoverStalledSession } from '@/modules/translation/application/recover-stalled-session';
import {
  getActiveNovelSessionSummary,
  getTranslationQueue,
  getTranslationQueueChildren,
} from '@/modules/translation/application/translation-queue';
import { advanceSession } from '@/modules/translation/application/translation-session-safety';

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  enqueue: vi.fn(),
  process: vi.fn(),
  collect: vi.fn(),
}));
vi.mock('@/modules/catalog/application/ingest-episodes', async (original) => ({
  ...(await original<typeof import('@/modules/catalog/application/ingest-episodes')>()),
  collectEpisode: mocks.collect,
}));
vi.mock('@/modules/translation/application/request-translation', async (original) => ({
  ...(await original<typeof import('@/modules/translation/application/request-translation')>()),
  processQueuedTranslation: mocks.process,
}));
vi.mock('@/lib/db/client', () => ({ getDb: mocks.getDb }));
vi.mock('@/modules/jobs/application/job-queue', () => ({
  getJobQueue: () => ({ enqueue: mocks.enqueue }),
}));
vi.mock('@/modules/events/application/publish-event', () => ({
  publishNovelEvent: vi.fn().mockResolvedValue(undefined),
}));

describe.skipIf(!process.env.TEST_DATABASE_URL)('shared translation queue', () => {
  let client: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  const schemaName = 'queue_test_' + randomUUID().replaceAll('-', '');
  beforeAll(async () => {
    client = postgres(process.env.TEST_DATABASE_URL!, {
      max: 4,
      connection: { search_path: schemaName + ',public' },
    });
    await client.unsafe('create schema ' + schemaName);
    for (const table of [
      'novels',
      'episodes',
      'translations',
      'translation_sessions',
      'job_runs',
      'title_translation_cache',
    ]) {
      await client.unsafe(
        'create table ' + schemaName + '.' + table + ' (like public.' + table + ' including all)'
      );
    }
    db = drizzle(client, { schema });
    mocks.getDb.mockReturnValue(db);
  });
  afterAll(async () => {
    await client.unsafe('drop schema ' + schemaName + ' cascade');
    await client.end();
  });

  it('lists background work across novel and episode jobs without changing translation counts', async () => {
    const [novel] = await db
      .insert(schema.novels)
      .values({
        sourceId: randomUUID(),
        sourceUrl: 'https://example.test/background',
        titleJa: '作品',
        titleKo: '작품',
      })
      .returning();
    const [episode] = await db
      .insert(schema.episodes)
      .values({
        novelId: novel.id,
        episodeNumber: 1,
        sourceEpisodeId: '1',
        sourceUrl: 'https://example.test/background/1',
      })
      .returning();
    const before = await getTranslationQueue(25, 0);
    const jobs = await db
      .insert(schema.jobRuns)
      .values([
        {
          entityType: 'novel',
          entityId: novel.id,
          jobType: 'catalog.ingest-all',
          status: 'running',
          resultJson: { stage: 'fetching', processed: 2, total: 10 },
        },
        {
          entityType: 'episode',
          entityId: episode.id,
          jobType: 'translation.semantic-audit',
          status: 'queued',
        },
        {
          entityType: 'novel',
          entityId: novel.id,
          jobType: 'glossary.generate',
          status: 'completed',
        },
        { entityType: 'novel', entityId: novel.id, jobType: 'glossary.extract', status: 'queued' },
        {
          entityType: 'novel',
          entityId: 'old-job-entity',
          jobType: 'glossary.spelling-review',
          status: 'queued',
        },
      ])
      .returning();
    try {
      const { backgroundJobs, ...translations } = await getTranslationQueue(25, 0);
      expect(translations).toEqual({ ...before, backgroundJobs: undefined });
      expect(backgroundJobs).toEqual([
        {
          id: jobs[0].id,
          jobType: 'catalog.ingest-all',
          novelId: novel.id,
          novelTitleJa: '作品',
          novelTitleKo: '작품',
          status: 'running',
          stage: 'fetching',
          processed: 2,
          total: 10,
          createdAt: expect.any(String),
        },
        {
          id: jobs[1].id,
          jobType: 'translation.semantic-audit',
          novelId: novel.id,
          novelTitleJa: '作品',
          novelTitleKo: '작품',
          status: 'queued',
          stage: null,
          processed: null,
          total: null,
          createdAt: expect.any(String),
        },
      ]);
    } finally {
      await db.delete(schema.jobRuns).where(
        inArray(
          schema.jobRuns.id,
          jobs.map(({ id }) => id)
        )
      );
      await db.delete(schema.episodes).where(eq(schema.episodes.id, episode.id));
      await db.delete(schema.novels).where(eq(schema.novels.id, novel.id));
    }
  });

  it('prepares an unfetched chapter, accounts source failure, and preserves completed work on stop', async () => {
    const [novel] = await db
      .insert(schema.novels)
      .values({
        sourceId: randomUUID(),
        sourceUrl: 'https://example.test/prepare',
        titleJa: 'Reading plan',
      })
      .returning();
    const chapters = await db
      .insert(schema.episodes)
      .values(
        [1, 2, 4, 8].map((number) => ({
          novelId: novel.id,
          episodeNumber: number,
          sourceEpisodeId: String(number),
          sourceUrl: `https://example.test/prepare/${number}`,
        }))
      )
      .returning();
    const plan = chapters.map(({ id }) => id);
    const [session] = await db
      .insert(schema.translationSessions)
      .values({
        novelId: novel.id,
        modelName: 'fixture',
        provider: 'fixture',
        episodePlan: plan,
        prepareReading: true,
      })
      .returning();
    const payload = {
      novelId: novel.id,
      sessionId: session.id,
      episodeIds: plan,
      ownerUserId: randomUUID(),
      currentIndex: 0,
    };
    try {
      expect(
        await previewReadingPreparation(novel.id, { after: 1, through: 4, scope: 'all' })
      ).toEqual({
        through: 4,
        total: 2,
        collect: 2,
        translate: 2,
      });
      mocks.collect
        .mockRejectedValueOnce(new Error('fixture source failed'))
        .mockImplementationOnce(async (_novelId, episodeId) => {
          await db
            .update(schema.episodes)
            .set({
              fetchStatus: 'fetched',
              normalizedTextJa: '試験',
              rawHtmlChecksum: 'fixture',
            })
            .where(eq(schema.episodes.id, episodeId));
          return 'fetched';
        });
      mocks.process.mockImplementationOnce(async ({ translationId }) => {
        await db
          .update(schema.translations)
          .set({ status: 'available', translatedText: '번역' })
          .where(eq(schema.translations.id, translationId));
        return 'available';
      });
      await advanceSession(payload);
      expect(await getReadingPreparation(novel.id, 0)).toMatchObject({
        run: { total: 4, sourceFailed: 1, failed: 1, ready: 0 },
      });
      await advanceSession({ ...payload, currentIndex: 1 });
      expect(await getReadingPreparation(novel.id, 1)).toMatchObject({
        next: { number: 2, state: 'ready' },
        run: { total: 4, failed: 1, ready: 1 },
      });
      expect(
        await previewReadingPreparation(novel.id, { after: 1, through: 4, scope: 'all' })
      ).toEqual({
        through: 4,
        total: 1,
        collect: 1,
        translate: 1,
      });
      expect(await getReadingPreparation(novel.id, 0)).toMatchObject({ next: { number: 1 } });
      expect(mocks.collect.mock.calls.map((call) => call[1])).toEqual(plan.slice(0, 2));
      expect(
        await cancelTranslationQueue({ items: [{ id: session.id, kind: 'session' }] })
      ).toEqual({ cancelled: 1 });
      expect(await getReadingPreparation(novel.id, 1)).toMatchObject({
        next: { number: 2, state: 'ready' },
        run: { state: 'cancelled', ready: 1 },
      });
    } finally {
      mocks.collect.mockReset();
      mocks.process.mockReset();
      mocks.enqueue.mockClear();
      await db
        .delete(schema.translationSessions)
        .where(eq(schema.translationSessions.id, session.id));
      await db.delete(schema.translations).where(inArray(schema.translations.episodeId, plan));
      await db.delete(schema.episodes).where(eq(schema.episodes.novelId, novel.id));
      await db.delete(schema.novels).where(eq(schema.novels.id, novel.id));
    }
  });

  it('counts only unfinished published chapters for a novel that is still ongoing', async () => {
    const [novel] = await db
      .insert(schema.novels)
      .values({
        sourceId: randomUUID(),
        sourceUrl: 'https://example.test/ongoing',
        titleJa: 'Ongoing',
      })
      .returning();
    const chapters = await db
      .insert(schema.episodes)
      .values(
        Array.from({ length: 14 }, (_, index) => ({
          novelId: novel.id,
          episodeNumber: index + 1,
          sourceEpisodeId: String(index + 1),
          sourceUrl: `https://example.test/ongoing/${index + 1}`,
          fetchStatus: 'fetched' as const,
          orphanedAt: index === 13 ? new Date() : null,
        }))
      )
      .returning();
    const editions = chapters.map((episode) => ({
      episodeId: episode.id,
      targetLanguage: 'ko' as const,
      provider: 'test',
      modelName: 'fixture',
      promptVersion: 'test',
      sourceChecksum: 'fixture',
      status: 'available' as const,
    }));
    try {
      await db.insert(schema.translations).values(editions.slice(0, 2));
      expect(await getReadingPreparation(novel.id, 0)).toMatchObject({
        completedNovel: false,
        next: { number: 1, state: 'ready' },
        remaining: 11,
      });
      expect(await previewReadingPreparation(novel.id, { after: 0, scope: 10 })).toEqual({
        through: 12,
        collect: 0,
        translate: 10,
        total: 10,
      });
      await db.insert(schema.translations).values(editions.slice(2, 13));
      expect(await getReadingPreparation(novel.id, 0)).toMatchObject({
        completedNovel: false,
        next: { number: 1, state: 'ready' },
        remaining: 0,
      });
    } finally {
      await db.delete(schema.translations).where(
        inArray(
          schema.translations.episodeId,
          chapters.map(({ id }) => id)
        )
      );
      await db.delete(schema.episodes).where(eq(schema.episodes.novelId, novel.id));
      await db.delete(schema.novels).where(eq(schema.novels.id, novel.id));
    }
  });

  it('claims due work by priority then by age, with one lease per delivery', async () => {
    const [novel] = await db
      .insert(schema.novels)
      .values({
        sourceId: randomUUID(),
        sourceUrl: 'https://example.test/priority',
        titleJa: 'Priority',
      })
      .returning();
    const chapters = await db
      .insert(schema.episodes)
      .values(
        Array.from({ length: 5 }, (_, index) => ({
          novelId: novel.id,
          sourceEpisodeId: String(index + 1),
          sourceUrl: `https://example.test/priority/${index}`,
          episodeNumber: index + 1,
        }))
      )
      .returning();
    const [repair, translated, first, second, delayed] = chapters.sort(
      (a, b) => a.episodeNumber - b.episodeNumber
    );
    const edition = {
      targetLanguage: 'ko' as const,
      provider: 'test',
      modelName: 'model',
      promptVersion: 'test',
    };
    await db.insert(schema.translations).values(
      [repair, translated].map((chapter) => ({
        ...edition,
        episodeId: chapter.id,
        sourceChecksum: 'old',
        status: 'available' as const,
      }))
    );
    const requests = await db
      .insert(schema.translations)
      .values(
        chapters.map((chapter, index) => ({
          ...edition,
          episodeId: chapter.id,
          sourceChecksum: 'new',
          status: 'queued' as const,
          createdAt: new Date(Date.UTC(2026, 0, index + 1)),
        }))
      )
      .returning();
    const [correction] = await db
      .insert(schema.translationSessions)
      .values({
        novelId: novel.id,
        modelName: 'model',
        episodePlan: [first.id],
        isCorrection: true,
      })
      .returning();
    const jobs = await db
      .insert(schema.jobRuns)
      .values([
        ...requests.map((request, index) => ({
          jobType: 'translation.episode',
          entityType: 'episode',
          entityId: request.episodeId,
          payloadJson: { translationId: request.id, ...(index === 0 ? { residueRepair: {} } : {}) },
          status: 'queued' as const,
          createdAt: new Date(Date.UTC(2026, 0, index + 1)),
          scheduledAt: request.episodeId === delayed.id ? new Date(Date.now() + 60_000) : null,
        })),
        {
          jobType: 'translation.session-advance',
          entityType: 'novel',
          entityId: novel.id,
          status: 'queued' as const,
          payloadJson: { sessionId: correction.id, currentIndex: 0 },
          createdAt: new Date('2026-01-07'),
        },
      ])
      .returning();
    try {
      const queue = await getTranslationQueue(10, 0);
      expect(queue.items.map(({ id, priority }) => [id, priority])).toEqual([
        [requests[2].id, 0],
        [requests[3].id, 0],
        [requests[4].id, 0],
        [requests[1].id, 1],
        [requests[0].id, 2],
        [correction.id, 2],
      ]);
      expect((await claimQueuedJob())?.entityId).toBe(first.id);
      const pair = await Promise.all([claimQueuedJob(), claimQueuedJob()]);
      expect(pair.map((row) => row?.entityId).sort()).toEqual([second.id, translated.id].sort());
      expect((await claimQueuedJob())?.entityId).toBe(repair.id);
      expect((await claimQueuedJob())?.entityId).toBe(novel.id);
      expect(await claimQueuedJob()).toBeNull();
    } finally {
      await db.delete(schema.jobRuns).where(
        inArray(
          schema.jobRuns.id,
          jobs.map(({ id }) => id)
        )
      );
      await db
        .delete(schema.translationSessions)
        .where(eq(schema.translationSessions.id, correction.id));
      await db.delete(schema.translations).where(
        inArray(
          schema.translations.episodeId,
          chapters.map(({ id }) => id)
        )
      );
      await db.delete(schema.episodes).where(eq(schema.episodes.novelId, novel.id));
      await db.delete(schema.novels).where(eq(schema.novels.id, novel.id));
    }
  });

  it('counts domain work once, skips unclaimed members without changing the plan, and fences the selected jobs only', async () => {
    const [novel] = await db
      .insert(schema.novels)
      .values({ sourceId: randomUUID(), sourceUrl: 'https://example.test/queue', titleJa: 'Queue' })
      .returning();
    const jobIds = [randomUUID(), randomUUID(), randomUUID()];
    try {
      const chapters = await db
        .insert(schema.episodes)
        .values(
          Array.from({ length: 4 }, (_, index) => ({
            novelId: novel.id,
            sourceEpisodeId: String(index + 1),
            sourceUrl: 'https://example.test/queue/' + index,
            episodeNumber: index + 1,
            normalizedTextJa: 'fixture',
            fetchStatus: 'fetched' as const,
          }))
        )
        .returning();
      chapters.sort((a, b) => a.episodeNumber - b.episodeNumber);
      const plan = chapters.slice(0, 3).map((ch) => ch.id);
      const [session] = await db
        .insert(schema.translationSessions)
        .values({ novelId: novel.id, modelName: 'fixture', episodePlan: plan })
        .returning();
      const [manual] = await db
        .insert(schema.translations)
        .values({
          episodeId: chapters[3].id,
          targetLanguage: 'ko',
          provider: 'test',
          modelName: 'fixture',
          promptVersion: 'test',
          sourceChecksum: 'test',
          status: 'queued',
        })
        .returning();
      await db.insert(schema.jobRuns).values([
        {
          id: jobIds[0],
          jobType: 'translation.session-advance',
          entityType: 'novel',
          entityId: novel.id,
          status: 'queued',
          payloadJson: { sessionId: session.id, currentIndex: 0, episodeIds: plan },
        },
        {
          id: jobIds[1],
          jobType: 'translation.episode',
          entityType: 'episode',
          entityId: manual.episodeId,
          status: 'queued',
          payloadJson: { translationId: manual.id },
        },
        {
          id: jobIds[2],
          jobType: 'catalog.ingest-all',
          entityType: 'novel',
          entityId: novel.id,
          status: 'queued',
        },
      ]);
      let queue = await getTranslationQueue(100, 0);
      const item = queue.items.find((entry) => entry.id === session.id);
      expect(item).toMatchObject({
        kind: 'session',
        totalEpisodes: 3,
        remainingEpisodes: 3,
        status: 'queued',
      });
      expect(queue.items.find((entry) => entry.id === manual.id)).toMatchObject({
        kind: 'episode',
        status: 'queued',
      });
      expect((await getTranslationQueue(0, 0)).items).toEqual([]);
      const skip = [0, 1].map((i) => ({
        kind: 'session-episode' as const,
        id: session.id,
        episodeId: plan[i],
      }));
      expect(await cancelTranslationQueue({ items: skip })).toEqual({ cancelled: 2 });
      expect(await cancelTranslationQueue({ items: skip })).toEqual({ cancelled: 0 });
      const members = await getTranslationQueueChildren(session.id, 50, 0);
      expect(members?.items.map((ch) => ch.status)).toEqual(['skipped', 'skipped', 'queued']);
      expect((await getTranslationQueueChildren(session.id, 1, 1))?.items[0].index).toBe(1);
      await advanceSession({
        sessionId: session.id,
        novelId: novel.id,
        ownerUserId: randomUUID(),
        episodeIds: plan,
        currentIndex: 0,
      });
      expect(mocks.enqueue).toHaveBeenCalledWith(
        'translation.session-advance',
        expect.objectContaining({ currentIndex: 2, episodeIds: plan }),
        expect.anything()
      );
      expect((await getTranslationQueueChildren(session.id, 10, null))?.items[0].status).toBe(
        'stalled'
      );
      await db
        .update(schema.jobRuns)
        .set({ status: 'failed', attemptCount: 3 })
        .where(eq(schema.jobRuns.id, jobIds[0]));
      queue = await getTranslationQueue(100, 0);
      expect(queue.items.find((entry) => entry.id === session.id)).toMatchObject({
        totalEpisodes: 3,
        skippedEpisodes: 2,
        completedEpisodes: 0,
        remainingEpisodes: 1,
        status: 'stalled',
      });
      await db
        .update(schema.translationSessions)
        .set({ leaseToken: randomUUID(), leaseExpiresAt: new Date(Date.now() + 60_000) })
        .where(eq(schema.translationSessions.id, session.id));
      expect((await getTranslationQueueChildren(session.id, 10, null))?.items[0]).toMatchObject({
        episodeId: plan[2],
        cancellable: false,
        status: 'running',
      });
      expect(
        await cancelTranslationQueue({
          items: [{ kind: 'session-episode', id: session.id, episodeId: plan[2] }],
        })
      ).toEqual({ cancelled: 0 });
      await db
        .update(schema.translations)
        .set({ status: 'failed', errorCode: 'TRANSLATION_ERROR' })
        .where(eq(schema.translations.id, manual.id));
      expect(
        (await getTranslationQueue(100, 0)).items.find((row) => row.id === manual.id)?.status
      ).toBe('queued');
      expect(await cancelTranslationQueue({ items: [{ kind: 'episode', id: manual.id }] })).toEqual(
        { cancelled: 1 }
      );
      const [cancelled] = await db
        .select()
        .from(schema.translations)
        .where(eq(schema.translations.id, manual.id));
      expect(cancelled).toMatchObject({ errorCode: 'CANCELLED', processingToken: null });
      expect(
        await cancelTranslationQueue({ items: [{ kind: 'session', id: session.id }] })
      ).toEqual({ cancelled: 1 });
      const rows = await db.select().from(schema.jobRuns).where(inArray(schema.jobRuns.id, jobIds));
      expect(rows.find((row) => row.id === jobIds[2])?.status).toBe('queued');
      expect(
        rows.filter((row) => row.id !== jobIds[2]).every((row) => row.status === 'failed')
      ).toBe(true);
      expect(await getTranslationQueueChildren(session.id, 10, null)).toBeNull();
    } finally {
      await db.delete(schema.jobRuns).where(inArray(schema.jobRuns.id, jobIds));
      await db.delete(schema.novels).where(eq(schema.novels.id, novel.id));
    }
  });
  it('reports final session failures separately from processed, cancelled and retrying chapters', async () => {
    const [novel] = await db
      .insert(schema.novels)
      .values({
        sourceId: randomUUID(),
        sourceUrl: 'https://example.test/outcomes',
        titleJa: 'Outcomes',
      })
      .returning();
    const chapters = await db
      .insert(schema.episodes)
      .values(
        Array.from({ length: 5 }, (_, index) => ({
          novelId: novel.id,
          sourceEpisodeId: String(index + 1),
          sourceUrl: 'https://example.test/outcomes/' + index,
          episodeNumber: index + 1,
        }))
      )
      .returning();
    const plan = chapters
      .sort((a, b) => a.episodeNumber - b.episodeNumber)
      .map((chapter) => chapter.id);
    const [session] = await db
      .insert(schema.translationSessions)
      .values({
        novelId: novel.id,
        modelName: 'fixture',
        episodePlan: plan,
        expectedNextIndex: 4,
        skippedIndexes: [3],
      })
      .returning();
    const base = {
      sessionId: session.id,
      targetLanguage: 'ko' as const,
      provider: 'test',
      modelName: 'fixture',
      promptVersion: 'v3',
      sourceChecksum: 'a',
      createdAt: new Date('2026-01-01'),
    };
    await db.insert(schema.translations).values([
      { ...base, episodeId: plan[0], status: 'failed' },
      {
        ...base,
        episodeId: plan[0],
        sourceChecksum: 'b',
        createdAt: new Date('2026-01-02'),
        status: 'available',
      },
      { ...base, episodeId: plan[1], status: 'failed' },
      { ...base, episodeId: plan[2], sessionId: null, status: 'failed' },
      { ...base, episodeId: plan[3], status: 'failed' },
      { ...base, episodeId: plan[4], status: 'failed' },
    ]);
    const expected = {
      completedEpisodes: 3,
      failedEpisodes: 1,
      skippedEpisodes: 1,
      remainingEpisodes: 1,
      totalEpisodes: 5,
    };
    expect(await getActiveNovelSessionSummary(novel.id)).toMatchObject(expected);
    expect(
      (await getTranslationQueue(100, 0)).items.find((item) => item.id === session.id)
    ).toMatchObject({ ...expected, episodeNumber: 5 });
    const children = await getTranslationQueueChildren(session.id, 10, 0);
    expect(children?.items.map(({ status, outcome }) => [status, outcome])).toEqual([
      ['finished', 'available'],
      ['finished', 'failed'],
      ['finished', null],
      ['skipped', null],
      ['stalled', null],
    ]);
    await db
      .update(schema.translationSessions)
      .set({ status: 'completed' })
      .where(eq(schema.translationSessions.id, session.id));
  });

  it('resets a retryable failure, fences a provider returning after cancellation and never revives the run', async () => {
    const [novel] = await db
      .insert(schema.novels)
      .values({ sourceId: randomUUID(), sourceUrl: 'https://example.test/retry', titleJa: 'Retry' })
      .returning();
    const [chapter] = await db
      .insert(schema.episodes)
      .values({
        novelId: novel.id,
        sourceEpisodeId: '1',
        sourceUrl: 'https://example.test/retry/1',
        episodeNumber: 1,
        normalizedTextJa: '試験',
      })
      .returning();
    const [session] = await db
      .insert(schema.translationSessions)
      .values({
        novelId: novel.id,
        provider: 'fixture',
        modelName: 'retry',
        glossarySnapshot: '',
        promptFingerprint: 'fixture',
        episodePlan: [chapter.id],
      })
      .returning();
    const [failed] = await db
      .insert(schema.translations)
      .values({
        episodeId: chapter.id,
        targetLanguage: 'ko',
        provider: 'fixture',
        modelName: 'retry',
        promptVersion: 'v3',
        sourceChecksum: 'unknown',
        promptFingerprint: 'fixture',
        status: 'failed',
        errorCode: 'TRANSLATION_ERROR',
        sessionId: session.id,
      })
      .returning();
    const payload = {
      novelId: novel.id,
      sessionId: session.id,
      episodeIds: [chapter.id],
      currentIndex: 0,
      ownerUserId: randomUUID(),
    };
    mocks.process.mockResolvedValue('available');
    await advanceSession(payload);
    expect(mocks.process).toHaveBeenCalledTimes(1);
    const [retried] = await db
      .select()
      .from(schema.translations)
      .where(eq(schema.translations.id, failed.id));
    expect(retried).toMatchObject({ status: 'queued', errorCode: null });
    await db
      .update(schema.translations)
      .set({ status: 'failed', errorCode: 'STALE_RECOVERY' })
      .where(eq(schema.translations.id, failed.id));
    const [batch, ingest] = await db
      .insert(schema.jobRuns)
      .values([
        {
          entityType: 'novel',
          entityId: novel.id,
          jobType: 'translation.bulk-translate-all',
          payloadJson: { episodeIds: [chapter.id] },
          status: 'running',
        },
        {
          entityType: 'novel',
          entityId: novel.id,
          jobType: 'catalog.ingest-all',
          status: 'running',
        },
      ])
      .returning();
    let providerEntered!: () => void;
    let providerReturned!: () => void;
    const entered = new Promise<void>((resolve) => (providerEntered = resolve));
    const returned = new Promise<void>((resolve) => (providerReturned = resolve));
    mocks.process.mockImplementationOnce(async () => {
      providerEntered();
      await returned;
      return 'available';
    });
    const inFlight = advanceSession(payload);
    await entered;
    await db
      .update(schema.translations)
      .set({ status: 'failed', errorCode: 'TRANSLATION_ERROR' })
      .where(eq(schema.translations.id, failed.id));
    const jobsBeforeStop = mocks.enqueue.mock.calls.length;
    expect((await cancelTranslationQueue({ all: true })).cancelled).toBe(2);
    providerReturned();
    await inFlight;
    expect((await cancelTranslationQueue({ all: true })).cancelled).toBe(0);
    await advanceSession(payload);
    expect(mocks.enqueue.mock.calls.length).toBe(jobsBeforeStop);
    expect(mocks.process).toHaveBeenCalledTimes(2);
    const [fenced] = await db
      .select()
      .from(schema.translations)
      .where(eq(schema.translations.id, failed.id));
    expect(fenced).toMatchObject({ status: 'failed', errorCode: 'CANCELLED' });
    expect(
      (await db.select().from(schema.jobRuns).where(eq(schema.jobRuns.id, batch.id)))[0].status
    ).toBe('failed');
    expect(
      (await db.select().from(schema.jobRuns).where(eq(schema.jobRuns.id, ingest.id)))[0].status
    ).toBe('running');
  });
  it('finishes a fully skipped plan, publishes the released cursor and never calls the model or glossary refresh', async () => {
    mocks.enqueue.mockClear();
    mocks.process.mockClear();
    vi.mocked(publishNovelEvent).mockClear();
    const [novel] = await db
      .insert(schema.novels)
      .values({
        sourceId: randomUUID(),
        sourceUrl: 'https://example.test/all-skip',
        titleJa: 'Skip',
      })
      .returning();
    const episodeIds = [randomUUID(), randomUUID()];
    const [session] = await db
      .insert(schema.translationSessions)
      .values({ novelId: novel.id, episodePlan: episodeIds, modelName: 'skip' })
      .returning();
    const [deliveryJob] = await db
      .insert(schema.jobRuns)
      .values({
        jobType: 'translation.session-advance',
        entityType: 'novel',
        entityId: novel.id,
        status: 'queued',
        payloadJson: { sessionId: session.id, currentIndex: 0, episodeIds },
      })
      .returning();
    const params = {
      sessionId: session.id,
      novelId: novel.id,
      ownerUserId: randomUUID(),
      episodeIds,
      currentIndex: 0,
    };
    try {
      expect(
        await cancelTranslationQueue({
          items: episodeIds.map((episodeId) => ({
            kind: 'session-episode',
            id: session.id,
            episodeId,
          })),
        })
      ).toEqual({ cancelled: 2 });
      await advanceSession(params);
      await advanceSession({ ...params, currentIndex: 2 });
      const [finished] = await db
        .select()
        .from(schema.translationSessions)
        .where(eq(schema.translationSessions.id, session.id));
      expect(finished).toMatchObject({
        status: 'completed',
        expectedNextIndex: 2,
        episodeCount: 0,
        leaseToken: null,
      });
      expect(mocks.enqueue).toHaveBeenCalledTimes(1);
      expect(mocks.process).not.toHaveBeenCalled();
      expect(publishNovelEvent).toHaveBeenCalledTimes(3);
      expect(publishNovelEvent).toHaveBeenCalledWith(
        novel.id,
        expect.objectContaining({ reason: 'translation.progress' })
      );
    } finally {
      await db.delete(schema.jobRuns).where(eq(schema.jobRuns.id, deliveryJob.id));
    }
  });

  it('closes stalled sessions atomically when skipping the last remaining chapter and resumes stalled sessions preserving skips', async () => {
    mocks.enqueue.mockClear();
    const [novel] = await db
      .insert(schema.novels)
      .values({
        sourceId: randomUUID(),
        sourceUrl: 'https://example.test/stalled-ops',
        titleJa: 'Stalled Ops',
      })
      .returning();
    try {
      const planA = [randomUUID(), randomUUID()];
      const [sessionA] = await db
        .insert(schema.translationSessions)
        .values({ novelId: novel.id, episodePlan: planA, modelName: 'muse' })
        .returning();
      expect(
        await cancelTranslationQueue({
          items: planA.map((episodeId) => ({
            kind: 'session-episode' as const,
            id: sessionA.id,
            episodeId,
          })),
        })
      ).toEqual({ cancelled: 2 });
      const [closedA] = await db
        .select()
        .from(schema.translationSessions)
        .where(eq(schema.translationSessions.id, sessionA.id));
      expect(closedA.status).toBe('cancelled');
      expect(closedA.skippedIndexes).toEqual([0, 1]);

      const planB = [randomUUID(), randomUUID()];
      const [sessionB] = await db
        .insert(schema.translationSessions)
        .values({
          novelId: novel.id,
          episodePlan: planB,
          expectedNextIndex: 1,
          modelName: 'muse',
        })
        .returning();
      expect(
        await cancelTranslationQueue({
          items: [{ kind: 'session-episode', id: sessionB.id, episodeId: planB[1] }],
        })
      ).toEqual({ cancelled: 1 });
      const [closedB] = await db
        .select()
        .from(schema.translationSessions)
        .where(eq(schema.translationSessions.id, sessionB.id));
      expect(closedB.status).toBe('completed');
      expect(closedB.skippedIndexes).toEqual([1]);

      const [ep1] = await db
        .insert(schema.episodes)
        .values({
          novelId: novel.id,
          sourceEpisodeId: 'ep-recover-1',
          sourceUrl: 'https://example.test/stalled-ops/1',
          episodeNumber: 1,
          normalizedTextJa: '本文',
          fetchStatus: 'fetched',
        })
        .returning();
      const planC = [randomUUID(), ep1.id, randomUUID()];
      const [sessionC] = await db
        .insert(schema.translationSessions)
        .values({
          novelId: novel.id,
          episodePlan: planC,
          expectedNextIndex: 0,
          skippedIndexes: [0],
          modelName: 'muse',
        })
        .returning();
      const [staleRow] = await db
        .insert(schema.translations)
        .values({
          episodeId: ep1.id,
          targetLanguage: 'ko',
          provider: 'test',
          modelName: 'muse',
          promptVersion: 'v3',
          sourceChecksum: 'old-checksum',
          status: 'queued',
          sessionId: sessionC.id,
        })
        .returning();
      const recovered = await recoverStalledSession(sessionC.id);
      expect(recovered).toEqual({ status: 'resumed', remaining: 2 });
      const [clearedRow] = await db
        .select()
        .from(schema.translations)
        .where(eq(schema.translations.id, staleRow.id));
      expect(clearedRow).toMatchObject({ status: 'failed', errorCode: 'STALE_RECOVERY' });
      expect(mocks.enqueue).toHaveBeenCalledWith(
        'translation.session-advance',
        expect.objectContaining({
          sessionId: sessionC.id,
          episodeIds: planC,
          currentIndex: 1,
        }),
        expect.objectContaining({ entityType: 'novel', entityId: novel.id })
      );

      await db
        .update(schema.translationSessions)
        .set({ status: 'completed' })
        .where(eq(schema.translationSessions.id, sessionC.id));
      const [legacySession] = await db
        .insert(schema.translationSessions)
        .values({
          novelId: novel.id,
          episodePlan: null,
          modelName: 'muse',
        })
        .returning();
      expect(await recoverStalledSession(legacySession.id)).toEqual({
        status: 'not_stalled',
        remaining: 0,
      });
      const [legacyAfter] = await db
        .select()
        .from(schema.translationSessions)
        .where(eq(schema.translationSessions.id, legacySession.id));
      expect(legacyAfter.status).toBe('active');
    } finally {
      await db.delete(schema.novels).where(eq(schema.novels.id, novel.id));
    }
  });
});
