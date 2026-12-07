import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import { describe, expect, it, vi } from 'vitest';
import { episodes, novels, translations } from '@/lib/db/schema';
import { createTestDb } from '../../helpers/db';
import { POST } from '@/app/api/novels/[novelId]/bulk-retranslate/route';

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  createTranslationSession: vi.fn(),
  ActiveTranslationSessionError: class ActiveTranslationSessionError extends Error {
    constructor(
      readonly novelId?: string,
      readonly sessionId?: string,
      readonly modelName?: string
    ) {
      super('Active session');
    }
  },
  NoUntranslatedEpisodesError: class NoUntranslatedEpisodesError extends Error {},
}));

vi.mock('@/lib/db/client', () => ({ getDb: mocks.getDb }));
vi.mock('@/lib/request-dedupe', () => ({
  acquireRequestDeduplicationLock: async () => ({ acquired: true }),
}));
vi.mock('@/lib/rate-limit', () => ({ rateLimit: async () => null }));
vi.mock('@/modules/translation/application/translation-sessions', () => ({
  ActiveTranslationSessionError: mocks.ActiveTranslationSessionError,
  NoUntranslatedEpisodesError: mocks.NoUntranslatedEpisodesError,
  createTranslationSession: mocks.createTranslationSession,
}));

describe.skipIf(!process.env.TEST_DATABASE_URL)('bulk re-translation', () => {
  it('queues only currently flagged episodes in order and reports a concurrent session as a conflict', async () => {
    const { db, cleanup } = await createTestDb();
    const novelId = randomUUID();
    const ids = Array.from({ length: 6 }, () => randomUUID());
    const old = new Date('2026-01-01T00:00:00Z');
    const recent = new Date('2026-01-02T00:00:00Z');
    const request = (scope: string) =>
      POST(
        new NextRequest(`http://localhost/api/novels/${novelId}/bulk-retranslate?scope=${scope}`, {
          method: 'POST',
        }),
        { params: Promise.resolve({ novelId }) }
      );

    try {
      await db.insert(novels).values({
        id: novelId,
        sourceId: novelId,
        sourceUrl: 'https://example.test/novel',
        titleJa: 'Fixture',
      });
      await db.insert(episodes).values(
        ids.map((id, index) => ({
          id,
          novelId,
          sourceEpisodeId: id,
          episodeNumber: index + 1,
          sourceUrl: 'https://example.test/episode',
          normalizedTextJa: '一。\n\n二。',
          fetchStatus: index === 4 ? ('failed' as const) : ('fetched' as const),
        }))
      );
      await db.insert(translations).values(
        [
          { episodeId: ids[0], translatedText: '첫째.', createdAt: old },
          { episodeId: ids[0], translatedText: '첫째.\n\n둘째.', createdAt: recent },
          { episodeId: ids[1], translatedText: '첫째.', createdAt: old },
          { episodeId: ids[3], translatedText: '첫째.', createdAt: old },
          { episodeId: ids[3], status: 'failed' as const, translatedText: null, createdAt: recent },
          { episodeId: ids[4], translatedText: '첫째.', createdAt: old },
          {
            episodeId: ids[5],
            targetLanguage: 'ja' as const,
            translatedText: '一。',
            createdAt: old,
          },
        ].map((row, index) => ({
          targetLanguage: 'ko' as const,
          status: 'available' as const,
          provider: 'test',
          modelName: 'test-model',
          promptVersion: 'test',
          sourceChecksum: String(index),
          ...row,
        }))
      );

      mocks.getDb.mockReturnValue(db);
      mocks.createTranslationSession.mockReset();
      const unsupported = await request('wrong-scope');
      expect(unsupported.status).toBe(400);
      expect(mocks.createTranslationSession).not.toHaveBeenCalled();

      mocks.createTranslationSession.mockResolvedValue({
        sessionId: 'test-session',
        modelName: 'test-model',
        total: 2,
      });
      const queued = await request('paragraph-shortfall');
      expect(queued.status).toBe(202);
      await expect(queued.json()).resolves.toMatchObject({ total: 2, sessionId: 'test-session' });
      expect(mocks.createTranslationSession).toHaveBeenCalledWith(novelId, { shortfallOnly: true });

      mocks.createTranslationSession.mockRejectedValue(
        new mocks.ActiveTranslationSessionError(novelId, 'existing-session', 'active-model')
      );
      const conflict = await request('paragraph-shortfall');
      expect(conflict.status).toBe(409);
      await expect(conflict.json()).resolves.toMatchObject({ code: 'active_session' });

      const fullReused = await POST(
        new NextRequest(`http://localhost/api/novels/${novelId}/bulk-retranslate`, {
          method: 'POST',
        }),
        { params: Promise.resolve({ novelId }) }
      );
      expect(fullReused.status).toBe(200);
      await expect(fullReused.json()).resolves.toMatchObject({
        reused: true,
        queued: 0,
        total: 0,
        sessionId: 'existing-session',
        targetModel: 'active-model',
      });
    } finally {
      await db.delete(novels).where(eq(novels.id, novelId));
      await cleanup();
    }
  });
});

describe('bulk re-translation active-session precheck', () => {
  it('returns 409 active_session on shortfallOnly and 200 reused with zero totals on full retranslate', async () => {
    const novelId = randomUUID();
    const sessionId = randomUUID();
    const mockDb = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            limit: vi.fn(async () => [{ id: sessionId, modelName: 'cpa/muse-spark' }]),
          })),
        })),
      })),
    };
    mocks.getDb.mockReturnValue(mockDb);
    mocks.createTranslationSession.mockReset();

    const shortfallRes = await POST(
      new NextRequest(
        `http://localhost/api/novels/${novelId}/bulk-retranslate?scope=paragraph-shortfall`,
        { method: 'POST' }
      ),
      { params: Promise.resolve({ novelId }) }
    );
    expect(shortfallRes.status).toBe(409);
    await expect(shortfallRes.json()).resolves.toMatchObject({ code: 'active_session' });
    expect(mocks.createTranslationSession).not.toHaveBeenCalled();

    const fullRes = await POST(
      new NextRequest(`http://localhost/api/novels/${novelId}/bulk-retranslate`, {
        method: 'POST',
      }),
      { params: Promise.resolve({ novelId }) }
    );
    expect(fullRes.status).toBe(200);
    await expect(fullRes.json()).resolves.toMatchObject({
      novelId,
      queued: 0,
      total: 0,
      reused: true,
      sessionId,
      targetModel: 'cpa/muse-spark',
    });
  });

  it('delegates shortfallOnly directly to createTranslationSession so concurrent active sessions return 409', async () => {
    const novelId = randomUUID();
    const mockDb = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => ({
            limit: vi.fn(async () => []),
          })),
        })),
      })),
    };
    mocks.getDb.mockReturnValue(mockDb);
    mocks.createTranslationSession.mockReset();
    mocks.createTranslationSession.mockRejectedValueOnce(
      new mocks.ActiveTranslationSessionError(novelId, randomUUID(), 'cpa/muse-spark')
    );

    const conflictRes = await POST(
      new NextRequest(
        `http://localhost/api/novels/${novelId}/bulk-retranslate?scope=paragraph-shortfall`,
        { method: 'POST' }
      ),
      { params: Promise.resolve({ novelId }) }
    );
    expect(conflictRes.status).toBe(409);
    await expect(conflictRes.json()).resolves.toMatchObject({ code: 'active_session' });
    expect(mocks.createTranslationSession).toHaveBeenCalledWith(novelId, { shortfallOnly: true });

    mocks.createTranslationSession.mockRejectedValueOnce(new mocks.NoUntranslatedEpisodesError());
    const emptyRes = await POST(
      new NextRequest(
        `http://localhost/api/novels/${novelId}/bulk-retranslate?scope=paragraph-shortfall`,
        { method: 'POST' }
      ),
      { params: Promise.resolve({ novelId }) }
    );
    expect(emptyRes.status).toBe(200);
    await expect(emptyRes.json()).resolves.toEqual({ total: 0, queued: 0 });
  });
});
