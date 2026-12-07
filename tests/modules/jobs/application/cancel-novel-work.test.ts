import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as schema from '@/lib/db/schema';
import { cancelNovelWork } from '@/modules/jobs/application/cancel-novel-work';
import { createJobExecutionGuard } from '@/modules/jobs/application/job-execution-guard';
import { claimQueuedJob, createJobRun, getJobRun } from '@/modules/jobs/application/job-runs';
import { withNovelWork } from '@/modules/jobs/application/novel-work-transaction';
import { JobLeaseLostError } from '@/modules/jobs/domain/job-lease-lost-error';

const mocks = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock('@/lib/db/client', () => ({ getDb: mocks.getDb }));
vi.mock('@/modules/events/application/publish-event', () => ({ publishNovelEvent: vi.fn() }));

describe.skipIf(!process.env.TEST_DATABASE_URL)('novel stop admission boundary', () => {
  let client: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle<typeof schema>>;

  beforeAll(() => {
    client = postgres(process.env.TEST_DATABASE_URL!, { max: 4 });
    db = drizzle(client, { schema });
    mocks.getDb.mockReturnValue(db);
  });

  afterAll(async () => {
    await client.end();
  });

  async function fixture() {
    const scope = randomUUID();
    const [novel] = await db
      .insert(schema.novels)
      .values({
        sourceId: scope,
        sourceUrl: 'https://example.test/stop',
        titleJa: 'Stop',
      })
      .returning();
    const [episode] = await db
      .insert(schema.episodes)
      .values({
        novelId: novel.id,
        sourceEpisodeId: '1',
        sourceUrl: 'https://example.test/stop/1',
        episodeNumber: 1,
        fetchStatus: 'fetching',
        fetchLeaseToken: randomUUID(),
        fetchLeaseExpiresAt: new Date(Date.now() + 120_000),
      })
      .returning();
    const [session] = await db
      .insert(schema.translationSessions)
      .values({
        novelId: novel.id,
        modelName: 'fixture',
        leaseToken: randomUUID(),
        leaseExpiresAt: new Date(Date.now() + 120_000),
      })
      .returning();
    const [translation] = await db
      .insert(schema.translations)
      .values({
        episodeId: episode.id,
        targetLanguage: 'ko',
        provider: 'fixture',
        modelName: 'fixture',
        promptVersion: 'v3',
        sourceChecksum: 'fixture',
        sessionId: session.id,
        status: 'processing',
        processingToken: randomUUID(),
        processingLeaseExpiresAt: new Date(Date.now() + 120_000),
      })
      .returning();
    const jobId = randomUUID();
    const childId = randomUUID();
    await createJobRun({
      jobId,
      jobType: 'catalog.ingest-all',
      payload: {},
      entityType: 'novel',
      entityId: novel.id,
    });
    const claimed = await claimQueuedJob(jobId);
    const guard = createJobExecutionGuard({ jobId, leaseToken: claimed!.leaseToken! });

    function queueChild(tx: Parameters<typeof createJobRun>[1]) {
      return createJobRun(
        {
          jobId: childId,
          jobType: 'translation.episode',
          payload: {},
          entityType: 'episode',
          entityId: episode.id,
        },
        tx
      );
    }

    async function cleanup() {
      await db.delete(schema.jobRuns).where(eq(schema.jobRuns.entityId, novel.id));
      await db.delete(schema.jobRuns).where(eq(schema.jobRuns.entityId, episode.id));
      await db.delete(schema.novels).where(eq(schema.novels.id, novel.id));
    }

    return { novel, episode, session, translation, jobId, childId, guard, queueChild, cleanup };
  }

  it('rejects a producer resumed after stop and permits fresh explicit admission', async () => {
    const work = await fixture();
    try {
      await work.guard.assertLease();
      expect(await cancelNovelWork(work.novel.id)).toEqual({
        cancelledJobs: 1,
        cancelledSessions: 1,
        cancelledTranslations: 1,
      });
      await expect(
        withNovelWork(work.novel.id, ({ db }) => work.queueChild(db), work.guard)
      ).rejects.toBeInstanceOf(JobLeaseLostError);
      expect(await getJobRun(work.childId)).toBeNull();
      const [episode] = await db
        .select()
        .from(schema.episodes)
        .where(eq(schema.episodes.id, work.episode.id));
      expect(episode).toMatchObject({ fetchStatus: 'pending', fetchLeaseToken: null });
      const [session] = await db
        .select()
        .from(schema.translationSessions)
        .where(eq(schema.translationSessions.id, work.session.id));
      const [translation] = await db
        .select()
        .from(schema.translations)
        .where(eq(schema.translations.id, work.translation.id));
      expect(session).toMatchObject({ status: 'cancelled', leaseToken: null });
      expect(translation).toMatchObject({
        status: 'failed',
        errorCode: 'CANCELLED',
        processingToken: null,
      });
      await withNovelWork(work.novel.id, ({ db }) => work.queueChild(db));
      expect((await getJobRun(work.childId))?.status).toBe('queued');
    } finally {
      await work.cleanup();
    }
  });

  it('cancels a child committed by an admission already inside the boundary', async () => {
    const work = await fixture();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    try {
      const admit = withNovelWork(
        work.novel.id,
        async ({ db }) => {
          await work.queueChild(db);
          entered.resolve();
          await release.promise;
        },
        work.guard
      );
      await Promise.race([entered.promise, admit]);
      const stop = cancelNovelWork(work.novel.id);
      release.resolve();
      const [, stopped] = await Promise.all([admit, stop]);
      expect(stopped.cancelledJobs).toBe(2);
      for (const id of [work.jobId, work.childId]) {
        expect(await getJobRun(id)).toMatchObject({
          status: 'failed',
          leaseToken: null,
          resultJson: { errorMessage: 'cancelled by user' },
        });
      }
    } finally {
      release.resolve();
      await work.cleanup();
    }
  });
});
