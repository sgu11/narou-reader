import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as schema from '@/lib/db/schema';
import { env } from '@/lib/env';
import { setJobQueue } from '@/modules/jobs/application/job-queue';
import { createJobRun } from '@/modules/jobs/application/job-runs';
import { loadNovelStoryRecap } from '@/modules/translation/application/load-translation-context';
import {
  advanceSession,
  generateSessionSummary,
} from '@/modules/translation/application/translation-session-safety';
import { createTestDb } from '../../../helpers/db';

const mocks = vi.hoisted(() => ({ getDb: vi.fn(), complete: vi.fn() }));
vi.mock('@/lib/db/client', () => ({ getDb: mocks.getDb }));
vi.mock('@/modules/translation/infra/chat-completion', () => ({
  callChatCompletion: mocks.complete,
}));

describe.skipIf(!process.env.TEST_DATABASE_URL)('session handoff transaction', () => {
  let fixture: Awaited<ReturnType<typeof createTestDb>>;

  beforeAll(async () => {
    fixture = await createTestDb();
    mocks.getDb.mockReturnValue(fixture.db);
  });

  afterAll(async () => {
    await fixture.cleanup();
  });

  it('rolls back the cursor and completion if durable follow-up admission fails', async () => {
    const { db } = fixture;
    const [novel] = await db
      .insert(schema.novels)
      .values({
        sourceId: randomUUID(),
        sourceUrl: 'https://example.test/handoff',
        titleJa: 'handoff',
      })
      .returning();
    try {
      const [session] = await db
        .insert(schema.translationSessions)
        .values({
          novelId: novel.id,
          modelName: 'fixture',
        })
        .returning();
      const payload = {
        sessionId: session.id,
        novelId: novel.id,
        ownerUserId: randomUUID(),
        episodeIds: [randomUUID()],
        currentIndex: 0,
      };
      let failAdmission = true;
      setJobQueue({
        async enqueue(kind, payload, options) {
          if (!options?.admission) throw new Error('Missing durable admission');
          const row = await createJobRun(
            {
              jobId: randomUUID(),
              jobType: kind,
              payload,
              entityType: options?.entityType,
              entityId: options?.entityId,
              dedupeKey: options?.dedupeKey,
            },
            options.admission.db
          );
          if (failAdmission) throw new Error('injected admission failure');
          return {
            id: row.id,
            kind,
            payload,
            runner: 'redis',
            acceptedAt: row.createdAt.toISOString(),
            entityType: row.entityType,
            entityId: row.entityId,
          };
        },
      });

      const readSession = () =>
        db.query.translationSessions.findFirst({
          where: eq(schema.translationSessions.id, session.id),
        });
      const readJobs = () =>
        db.select().from(schema.jobRuns).where(eq(schema.jobRuns.entityId, novel.id));

      await expect(advanceSession(payload)).rejects.toThrow('injected admission failure');
      expect(await readSession()).toMatchObject({ expectedNextIndex: 0, episodeCount: 0 });
      expect(await readJobs()).toEqual([]);

      failAdmission = false;
      await advanceSession(payload);
      expect(await readSession()).toMatchObject({
        expectedNextIndex: 1,
        episodeCount: 1,
        leaseToken: null,
      });
      expect(await readJobs()).toMatchObject([
        { jobType: 'translation.session-advance', payloadJson: { currentIndex: 1 } },
      ]);

      failAdmission = true;
      await expect(advanceSession({ ...payload, currentIndex: 1 })).rejects.toThrow(
        'injected admission failure'
      );
      expect(await readSession()).toMatchObject({ status: 'active', expectedNextIndex: 1 });
      expect(await readJobs()).toHaveLength(1);

      failAdmission = false;
      await advanceSession({ ...payload, currentIndex: 1 });
      expect(await readSession()).toMatchObject({ status: 'completed', leaseToken: null });
      expect(await readJobs()).toEqual(
        expect.arrayContaining([expect.objectContaining({ jobType: 'glossary.refresh' })])
      );
    } finally {
      await db.delete(schema.jobRuns).where(eq(schema.jobRuns.entityId, novel.id));
      await db.delete(schema.novels).where(eq(schema.novels.id, novel.id));
    }
  });

  it('folds intervening evidence into the next recap and shares it only with later chapters', async () => {
    const { db } = fixture;
    const [novel] = await db
      .insert(schema.novels)
      .values({
        sourceId: randomUUID(),
        sourceUrl: 'https://example.test/recap',
        titleJa: '港の物語',
        summaryKo: '항구에서 시작하는 이야기',
      })
      .returning();
    const previousKey = env.CPA_KEY;
    env.CPA_KEY = 'fixture-key';
    try {
      const chapters = await db
        .insert(schema.episodes)
        .values(
          [3, 4, 5, 6, 7].map((number) => ({
            novelId: novel.id,
            sourceEpisodeId: String(number),
            episodeNumber: number,
            sourceUrl: `https://example.test/recap/${number}`,
            rawHtmlChecksum: `v${number}`,
            normalizedTextJa: `章 ${number} の本文`,
          }))
        )
        .returning();
      const [session] = await db
        .insert(schema.translationSessions)
        .values({
          novelId: novel.id,
          provider: 'cpa',
          modelName: 'fixture',
          expectedNextIndex: 3,
          lastEpisodeNumber: 5,
          contextSummary: JSON.stringify({
            version: 1,
            throughEpisode: 3,
            overview: '항구',
            recent: '배가 떠났다.',
          }),
        })
        .returning();
      const translations = await db
        .insert(schema.translations)
        .values(
          chapters.map((chapter) => ({
            episodeId: chapter.id,
            targetLanguage: 'ko' as const,
            provider: 'cpa',
            modelName: 'fixture',
            promptVersion: 'v3',
            status: 'available' as const,
            sourceChecksum: chapter.rawHtmlChecksum!,
            translatedText: `${chapter.episodeNumber}회 번역`,
            sessionId: session.id,
          }))
        )
        .returning();
      mocks.complete.mockResolvedValueOnce({
        content: '{"overview":"두 사람은 항구에서 만났다.","recent":"마침내 섬에 도착했다."}',
        finishReason: 'stop',
      });
      const enqueue = vi.fn();
      setJobQueue({ enqueue });
      await generateSessionSummary({
        sessionId: session.id,
        novelId: novel.id,
        ownerUserId: randomUUID(),
        episodeId: chapters[3].id,
        translationId: translations[3].id,
        episodeNumber: 6,
        episodeIds: chapters.map((chapter) => chapter.id),
        currentIndex: 3,
      });
      const prompt = mocks.complete.mock.calls.at(-1)?.[0].messages[1].content;
      expect([...prompt.matchAll(/<episode number="(\d+)">/g)].map((match) => match[1])).toEqual([
        '4',
        '5',
        '6',
      ]);
      expect(prompt).toContain('배가 떠났다.');
      expect(enqueue).toHaveBeenCalledWith(
        'translation.session-advance',
        expect.objectContaining({ currentIndex: 4 }),
        expect.anything()
      );
      expect(
        await loadNovelStoryRecap({ novelId: novel.id, episodeId: chapters[4].id })
      ).toMatchObject({ recap: { throughEpisode: 6, recent: '마침내 섬에 도착했다.' } });
      expect(
        await loadNovelStoryRecap({ novelId: novel.id, episodeId: chapters[3].id })
      ).toMatchObject({ recap: null, synopsis: '항구에서 시작하는 이야기' });
    } finally {
      env.CPA_KEY = previousKey;
      await db.delete(schema.novels).where(eq(schema.novels.id, novel.id));
    }
  });
});
