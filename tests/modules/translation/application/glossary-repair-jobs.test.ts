import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';
import {
  episodes,
  jobRuns,
  novels,
  novelGlossaryEntries,
  translations,
  translationSessions,
} from '@/lib/db/schema';
import type { JobExecutionContext } from '@/modules/jobs/application/job-queue';
import { createJobRun } from '@/modules/jobs/application/job-runs';
import { JobDeferredError } from '@/modules/jobs/domain/job-deferred-error';
import { GlossarySessionActiveError } from '@/modules/translation/application/glossary-session-guard';
import {
  runNovelGlossaryRepairJob,
  startNovelGlossaryRepairJob,
  type NovelGlossaryRepairPayload,
} from '@/modules/translation/application/glossary-repair-jobs';
import { getTranslationQueue } from '@/modules/translation/application/translation-queue';
import type { TranslationRequest } from '@/modules/translation/domain/provider';
import { createTestDb } from '../../../helpers/db';

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  enqueue: vi.fn(),
  getSettings: vi.fn(),
  createProvider: vi.fn(),
}));
vi.mock('@/lib/db/client', () => ({ getDb: mocks.getDb }));
vi.mock('@/modules/jobs/application/job-queue', () => ({
  getJobQueue: () => ({ enqueue: mocks.enqueue }),
}));
vi.mock('@/modules/translation/application/server-model-settings', () => ({
  getServerModelSettings: mocks.getSettings,
}));
vi.mock('@/modules/translation/infra/translation-provider-factory', async (original) => ({
  ...(await original<typeof import('@/modules/translation/infra/translation-provider-factory')>()),
  createTranslationProvider: mocks.createProvider,
  resolveProviderKind: () => 'cpa',
  validateFrozenWorkloadRuntimeProfile: async () => ({ status: 'validated' }),
}));

const kind = 'translation.glossary-repair';
const mismatch = { code: 'GLOSSARY_MISMATCH', severity: 'info', message: 'Old spelling' };
const truncation = { code: 'API_TRUNCATION', severity: 'info', message: 'Recovered' };

it.skipIf(!process.env.TEST_DATABASE_URL)(
  'deduplicates aligned repairs and publishes only adopted patches from the frozen models',
  async () => {
    const { db, cleanup } = await createTestDb();
    const novelId = randomUUID();
    mocks.getDb.mockReturnValue(db);
    mocks.getSettings.mockResolvedValue({
      modelName: 'fallback',
      workloadOverrides: { translate: 'frozen-worker', compare: 'frozen-reviewer' },
    });
    const ownerUserId = randomUUID();
    try {
      await db.insert(novels).values({
        id: novelId,
        sourceId: novelId,
        sourceUrl: 'https://example.test/repair',
        titleJa: '原作',
      });
      await db.insert(novelGlossaryEntries).values([
        {
          novelId,
          termJa: 'カーク＝ライト',
          termKo: '커크=라이트',
          category: 'character',
          status: 'confirmed',
        },
        { novelId, termJa: 'リサ', termKo: '리사', category: 'character', status: 'confirmed' },
      ]);
      const rows = await db
        .insert(episodes)
        .values(
          Array.from({ length: 5 }, (_, index) => ({
            novelId,
            sourceEpisodeId: String(index + 1),
            episodeNumber: index + 1,
            sourceUrl: `https://example.test/repair/${index + 1}`,
            rawHtmlChecksum: 'source-v1',
            normalizedTextJa: 'カークが来た。\n雨が降っていた。\nリサが笑った。',
          }))
        )
        .returning();
      const draft = '카크가 왔다.\r\n비가 내리고 있었다.\r\n리자도 웃었다.';
      const prior = await db
        .insert(translations)
        .values(
          rows.map(({ id }, index) => ({
            episodeId: id,
            targetLanguage: 'ko' as const,
            provider: 'test',
            modelName: 'original-model',
            promptVersion: 'v1',
            sourceChecksum: 'source-v1',
            status: 'available' as const,
            isCanonical: true,
            translatedText: index === 2 ? '카크가 왔다.' : draft,
            qualityWarnings: index === 4 ? null : [truncation, mismatch],
          }))
        )
        .returning();

      mocks.enqueue.mockImplementation(
        async (jobType, payload, { entityType, entityId, dedupeKey, admission }) =>
          createJobRun(
            { jobId: randomUUID(), jobType, payload, entityType, entityId, dedupeKey },
            admission.db
          )
      );
      const receipt = await startNovelGlossaryRepairJob(novelId, ownerUserId);
      expect(receipt).toEqual({
        jobId: expect.any(String),
        queued: 3,
        skippedUnrepairable: 1,
        alreadyQueued: 0,
      });
      const jobId = receipt.jobId!;
      await expect(startNovelGlossaryRepairJob(novelId, randomUUID())).resolves.toEqual({
        jobId,
        queued: 0,
        skippedUnrepairable: 0,
        alreadyQueued: 3,
      });
      expect(mocks.enqueue).toHaveBeenCalledOnce();
      expect((await getTranslationQueue(10, 0)).backgroundJobs).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: jobId, jobType: kind, processed: 0, total: 3 }),
        ])
      );
      const [job] = await db.select().from(jobRuns).where(eq(jobRuns.id, jobId));
      const payload = job.payloadJson as NovelGlossaryRepairPayload;
      expect(payload).toMatchObject({
        ownerUserId,
        episodes: [0, 1, 3].map((index) => ({
          episodeId: rows[index].id,
          editionId: prior[index].id,
          sourceChecksum: 'source-v1',
        })),
        worker: {
          modelName: 'frozen-worker',
          providerKind: 'cpa',
          reasoning: expect.any(String),
          maxTokens: expect.any(Number),
        },
        reviewer: { modelName: 'frozen-reviewer', providerKind: 'cpa' },
      });
      await db
        .update(episodes)
        .set({ rawHtmlChecksum: 'source-v2' })
        .where(eq(episodes.id, rows[1].id));
      mocks.getSettings.mockResolvedValue({
        modelName: 'changed-after-admission',
        workloadOverrides: {},
      });
      const worker = vi
        .fn<(request: TranslationRequest) => Promise<unknown>>()
        .mockResolvedValueOnce({
          translatedText: '[[1]] 커크가 왔다.\n[[3]] 리자도 웃었다.',
          finishReason: 'stop',
        })
        .mockRejectedValueOnce(new Error('Upstream unavailable'));
      const reviewer = vi
        .fn<(request: TranslationRequest) => Promise<unknown>>()
        .mockResolvedValueOnce({ translatedText: '[[3]] 리사도 웃었다.', finishReason: 'stop' })
        .mockResolvedValueOnce({
          translatedText: '[[1]] 커크が 왔다.\n[[3]] 리사が 웃었다.',
          finishReason: 'stop',
        });
      mocks.createProvider.mockImplementation((name) => ({
        translate: name === 'frozen-worker' ? worker : reviewer,
      }));
      const progress: Record<string, unknown>[] = [];
      const context: JobExecutionContext<NovelGlossaryRepairPayload> = {
        job: {
          id: jobId,
          kind,
          payload,
          runner: 'inline' as const,
          acceptedAt: job.createdAt.toISOString(),
          entityId: novelId,
          entityType: 'novel',
        },
        guard: { assertLease: vi.fn(async () => {}) },
        updateProgress: async (result: Record<string, unknown>) => {
          progress.push({ ...result });
          if (result.processed === 1) {
            const [published] = await db
              .select()
              .from(translations)
              .where(eq(translations.replacesTranslationId, prior[0].id));
            expect(published?.isCanonical).toBe(true);
          }
        },
      };
      await db.insert(translationSessions).values({ novelId, modelName: 'active' });
      await expect(startNovelGlossaryRepairJob(novelId, ownerUserId)).rejects.toBeInstanceOf(
        GlossarySessionActiveError
      );
      await expect(runNovelGlossaryRepairJob(payload, context)).rejects.toBeInstanceOf(
        JobDeferredError
      );
      expect(worker).not.toHaveBeenCalled();
      await db.delete(translationSessions).where(eq(translationSessions.novelId, novelId));

      await expect(runNovelGlossaryRepairJob(payload, context)).resolves.toEqual({
        stage: 'completed',
        total: 3,
        processed: 3,
        updated: 1,
        skipped: 1,
        failed: 1,
      });
      expect(progress.map(({ processed }) => processed)).toEqual([0, 0, 1, 2, 3]);
      expect(worker.mock.calls[0][0].sourceText).toBe('[[1]] 카크가 왔다.\n[[3]] 리자도 웃었다.');
      expect(reviewer.mock.calls[0][0].sourceText).toBe('[[3]] 리자도 웃었다.');
      expect(mocks.createProvider).toHaveBeenCalledWith(
        'frozen-reviewer',
        undefined,
        undefined,
        expect.objectContaining({ runtimeProfile: payload.reviewer })
      );
      const saved = await db
        .select()
        .from(translations)
        .where(
          inArray(
            translations.episodeId,
            rows.map(({ id }) => id)
          )
        );
      expect(saved).toHaveLength(6);
      expect(saved.find(({ id }) => id === prior[0].id)).toMatchObject({
        isCanonical: false,
        translatedText: draft,
        qualityWarnings: [truncation, mismatch],
      });
      expect(
        saved.find(({ replacesTranslationId }) => replacesTranslationId === prior[0].id)
      ).toMatchObject({
        isCanonical: true,
        translatedText: '커크가 왔다.\r\n비가 내리고 있었다.\r\n리사도 웃었다.',
        promptFingerprint: expect.stringMatching(/^glossary-repair:[a-f0-9]{64}$/u),
        qualityWarnings: [truncation],
        qualityRepair: { glossaryRepair: { jobId, adopted: true, lines: [1, 3] } },
      });
    } finally {
      await db.delete(jobRuns).where(eq(jobRuns.entityId, novelId));
      await db.delete(novels).where(eq(novels.id, novelId));
      await cleanup();
    }
  }
);
