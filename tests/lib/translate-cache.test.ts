import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { titleTranslationCache, novels } from '@/lib/db/schema';
import {
  buildScopedTitleCacheKey,
  buildTitleBatchSystemPrompt,
  lookupCachedTranslations,
  translateTexts,
} from '@/lib/translate-cache';
import { translateNovelMetadata } from '@/modules/catalog/application/translate-novel-metadata';
import { getNovelById } from '@/modules/catalog/application/get-novel';
import { synopsisCacheKey } from '@/modules/catalog/application/novel-synopsis-cache';
import { translateRankingSynopses } from '@/modules/catalog/application/translate-ranking-synopses';
import { CpaCompletionHttpError } from '@/modules/translation/infra/cpa-client';
import { getNovelSummaries } from '@/modules/v2/application/novel-summaries';
import { createTestDb } from '../helpers/db';

const mocks = vi.hoisted(() => ({ getDb: vi.fn(), complete: vi.fn(), resolveRuntime: vi.fn() }));

vi.mock('@/lib/db/client', () => ({ getDb: mocks.getDb }));
vi.mock('@/lib/env', async (original) => {
  const { env } = await original<typeof import('@/lib/env')>();
  return { env: { ...env, CPA_KEY: 'disposable-test-key' } };
});
vi.mock('@/modules/translation/infra/chat-completion', () => ({
  callChatCompletion: mocks.complete,
}));
vi.mock('@/modules/translation/application/resolve-server-workload-runtime', () => ({
  resolveServerWorkloadRuntime: mocks.resolveRuntime,
}));

describe('translate-cache glossary-aware titles', () => {
  it('builds a migration-free novel-scoped cache key without NUL bytes', () => {
    const key = buildScopedTitleCacheKey('novel-123', '第1話　黒崎の決意');
    expect(key).toBe('novel:novel-123::第1話　黒崎の決意');
    expect(key).not.toContain('\0');
  });

  it('injects novel title and matched confirmed glossary terms into the title prompt', () => {
    const prompt = buildTitleBatchSystemPrompt(['第1話　黒崎の決意', '第2話　出発'], {
      novelTitleJa: '異世界転生記',
      confirmedTerms: [
        { termJa: '黒崎', termKo: '쿠로사키', importance: 5 },
        { termJa: '未登場', termKo: '미등장', importance: 5 },
      ],
    });
    expect(prompt).toContain('Novel title (context only): 異世界転生記');
    expect(prompt).toContain('- 黒崎 -> 쿠로사키');
    expect(prompt).not.toContain('未登場');
  });
});

describe.skipIf(!process.env.TEST_DATABASE_URL)('ranking title persistence', () => {
  beforeEach(() => {
    mocks.complete.mockReset();
    mocks.resolveRuntime.mockReset().mockResolvedValue({
      modelName: 'fixture',
      providerKind: 'cpa',
      profile: { reasoning: 'off' },
    });
  });

  it('stores a translation and reuses it without calling the provider a second time', async () => {
    const fixture = await createTestDb();
    const title = `保存される題名 ${randomUUID()}`;
    mocks.getDb.mockReturnValue(fixture.db);
    mocks.complete.mockResolvedValue({ content: '1. 저장할 제목' });
    try {
      expect(await translateTexts([title])).toEqual(new Map([[title, '저장할 제목']]));
      expect(await lookupCachedTranslations([title])).toEqual(new Map([[title, '저장할 제목']]));
      await translateTexts([title]);
      expect(mocks.complete).toHaveBeenCalledTimes(1);
    } finally {
      await fixture.db
        .delete(titleTranslationCache)
        .where(eq(titleTranslationCache.titleJa, title));
      await fixture.cleanup();
    }
  });

  it('repairs only residual spans, keeps source-backed quotes and skips incomplete candidates', async () => {
    const fixture = await createTestDb();
    mocks.getDb.mockReturnValue(fixture.db);
    const id = randomUUID();
    const titles = ['再会 【ライラ】', '喧嘩', '朝の光', '雪'].map((v) => v + id);
    mocks.complete
      .mockResolvedValueOnce({ content: '1. 재회 【ライラ】\n2. 싸움(喧嘩)\n3. 아침 光\n4. 눈 雪' })
      .mockResolvedValueOnce({
        finishReason: 'stop',
        content: JSON.stringify({
          titles: [
            { id: 0, replacements: ['라일라'] },
            { id: 1, replacements: ['빛光'] },
            { id: 2, replacements: [] },
          ],
        }),
      });
    try {
      const result = await translateTexts(titles);
      expect(result).toEqual(
        new Map([
          [titles[0], '재회 【라일라】'],
          [titles[1], '싸움(喧嘩)'],
        ])
      );
      expect(await lookupCachedTranslations(titles)).toEqual(result);
      const request = JSON.parse(mocks.complete.mock.calls[1][0].messages[1].content);
      expect(request.titles.map((row: { fragments: string[] }) => row.fragments)).toEqual([
        ['ライラ'],
        ['光'],
        ['雪'],
      ]);
    } finally {
      await fixture.db
        .delete(titleTranslationCache)
        .where(inArray(titleTranslationCache.titleJa, titles));
      await fixture.cleanup();
    }
  });

  it('repairs historical global hits and preserves the scoped manual override', async () => {
    const fixture = await createTestDb();
    mocks.getDb.mockReturnValue(fixture.db);
    const title = '魔女との再会' + randomUUID();
    const novelId = randomUUID();
    const scoped = buildScopedTitleCacheKey(novelId, title);
    try {
      await fixture.db.insert(titleTranslationCache).values([
        { titleJa: title, titleKo: '그 魔女와 재회' },
        { titleJa: scoped, titleKo: '직접 쓴 魔女' },
      ]);
      expect(await lookupCachedTranslations([title], { cleanTitlesOnly: true })).toEqual(new Map());
      mocks.complete.mockResolvedValueOnce({
        finishReason: 'length',
        content: '{"titles":[{"id":0,"replacements":["마녀"]}]}',
      });
      expect(await translateTexts([title])).toEqual(new Map());
      mocks.complete.mockResolvedValueOnce({
        finishReason: 'stop',
        content: '{"titles":[{"id":0,"replacements":["마녀"]}]}',
      });
      expect((await translateTexts([title])).get(title)).toBe('그 마녀와 재회');
      expect((await lookupCachedTranslations([title], { cleanTitlesOnly: true })).get(title)).toBe(
        '그 마녀와 재회'
      );
      expect((await translateTexts([title], undefined, { novelId })).get(title)).toBe(
        '직접 쓴 魔女'
      );
      expect(mocks.complete).toHaveBeenCalledTimes(2);
    } finally {
      await fixture.db
        .delete(titleTranslationCache)
        .where(inArray(titleTranslationCache.titleJa, [scoped, title]));
      await fixture.cleanup();
    }
  });

  it('repairs a saved novel title and its ranking cache without changing the synopsis', async () => {
    const fixture = await createTestDb();
    mocks.getDb.mockReturnValue(fixture.db);
    const id = randomUUID();
    const title = '美魔女' + id;
    try {
      await fixture.db.insert(novels).values({
        id,
        sourceId: id,
        sourceUrl: 'fixture',
        titleJa: title,
        titleKo: '미魔女',
        summaryKo: '기존 소개',
      });
      await fixture.db.insert(titleTranslationCache).values({ titleJa: title, titleKo: '미魔女' });
      mocks.complete.mockResolvedValueOnce({
        finishReason: 'stop',
        content: '{"titles":[{"id":0,"replacements":["마녀"]}]}',
      });
      await translateNovelMetadata(id);
      expect(
        await fixture.db
          .select({ title: novels.titleKo, summary: novels.summaryKo })
          .from(novels)
          .where(eq(novels.id, id))
      ).toEqual([{ title: '미마녀', summary: '기존 소개' }]);
      expect((await lookupCachedTranslations([title])).get(title)).toBe('미마녀');
      expect(mocks.complete).toHaveBeenCalledTimes(1);
    } finally {
      await fixture.db
        .delete(titleTranslationCache)
        .where(eq(titleTranslationCache.titleJa, title));
      await fixture.db.delete(novels).where(eq(novels.id, id));
      await fixture.cleanup();
    }
  });

  it('does not retry or switch models on a different CPA HTTP 400', async () => {
    const fixture = await createTestDb();
    const title = `未翻訳の題名 ${randomUUID()}`;
    mocks.getDb.mockReturnValue(fixture.db);
    mocks.complete.mockRejectedValue(
      new CpaCompletionHttpError(400, '{"error":{"code":"invalid_request_error"}}')
    );
    try {
      expect(await translateTexts([title])).toEqual(new Map());
      expect(mocks.complete).toHaveBeenCalledTimes(1);
      expect(mocks.resolveRuntime).toHaveBeenCalledTimes(1);
      expect(await lookupCachedTranslations([title])).toEqual(new Map());
    } finally {
      await fixture.cleanup();
    }
  });

  it('deduplicates long ranking synopses and reuses the full translation in novel details', async () => {
    const fixture = await createTestDb();
    mocks.getDb.mockReturnValue(fixture.db);
    const id = randomUUID();
    const summaryJa = `最初の段落\n\n${'遠い国の物語。'.repeat(200)}\n\n終わり ${id}`;
    const summaryKo = '첫 단락\n\n머나먼 나라의 이야기.\n\n마지막 단락';
    const item = {
      rank: 1,
      site: 'syosetu' as const,
      sourceId: id,
      title: '物語',
      authorName: '作家',
      totalEpisodes: 1,
      isCompleted: true,
      sourceUrl: 'fixture',
      novelId: null,
      summaryJa,
      summaryKo: null,
      previousRank: null,
      rankDelta: null,
    };
    mocks.complete.mockResolvedValue({
      finishReason: 'stop',
      content: JSON.stringify({ summaryKo }),
    });
    try {
      const translated = [{ sourceId: id, summaryJa, summaryKo }];
      expect(
        await Promise.all([translateRankingSynopses([item]), translateRankingSynopses([item])])
      ).toEqual([translated, translated]);
      expect(await translateRankingSynopses([item])).toEqual(translated);
      expect(JSON.parse(mocks.complete.mock.calls[0][0].messages[1].content).synopsis).toBe(
        summaryJa
      );

      await fixture.db.insert(novels).values({
        id,
        sourceId: id,
        sourceUrl: 'fixture',
        titleJa: item.title,
        titleKo: '이야기',
        summaryJa,
      });
      expect((await getNovelSummaries(id, id))[0].item.synopsisKo).toBe(summaryKo);
      expect((await getNovelById(id))?.summaryKo).toBe(summaryKo);
      await translateNovelMetadata(id);
      expect(
        await fixture.db
          .select({ summaryKo: novels.summaryKo })
          .from(novels)
          .where(eq(novels.id, id))
      ).toEqual([{ summaryKo }]);

      const editedSynopsis = '보관한 작품 소개';
      await fixture.db.update(novels).set({ summaryKo: editedSynopsis }).where(eq(novels.id, id));
      expect((await getNovelSummaries(id, id))[0].item.synopsisKo).toBe(editedSynopsis);
      expect((await getNovelById(id))?.summaryKo).toBe(editedSynopsis);

      await fixture.db
        .update(novels)
        .set({ summaryJa: summaryJa + '追記', summaryKo: null })
        .where(eq(novels.id, id));
      expect((await getNovelSummaries(id, id))[0].item.synopsisKo).toBeNull();
      expect((await getNovelById(id))?.summaryKo).toBeNull();
      expect(mocks.complete).toHaveBeenCalledTimes(1);
    } finally {
      await fixture.db
        .delete(titleTranslationCache)
        .where(eq(titleTranslationCache.titleJa, synopsisCacheKey(summaryJa)));
      await fixture.db.delete(novels).where(eq(novels.id, id));
      await fixture.cleanup();
    }
  });

  it('keeps the selected provider when CPA is pinned', async () => {
    const fixture = await createTestDb();
    const title = `専用の題名 ${randomUUID()}`;
    mocks.getDb.mockReturnValue(fixture.db);
    mocks.resolveRuntime.mockResolvedValue({
      modelName: 'unavailable-fixture',
      providerPreference: 'cpa',
      providerKind: 'cpa',
      profile: { reasoning: 'off' },
    });
    mocks.complete.mockRejectedValue(
      new CpaCompletionHttpError(400, '{"error":{"code":"model_not_found"}}')
    );
    try {
      expect(await translateTexts([title])).toEqual(new Map());
      expect(mocks.complete).toHaveBeenCalledTimes(1);
      expect(mocks.resolveRuntime).toHaveBeenCalledTimes(1);
    } finally {
      await fixture.cleanup();
    }
  });

  it('uses the same OpenCode Go session for a title batch retry', async () => {
    const fixture = await createTestDb();
    const title = `再試行の題名 ${randomUUID()}`;
    mocks.getDb.mockReturnValue(fixture.db);
    mocks.resolveRuntime.mockResolvedValue({
      modelName: 'opencode-go/fixture',
      providerKind: 'opencode-go',
      profile: { reasoning: 'off' },
    });
    mocks.complete
      .mockRejectedValueOnce(new Error('OpenCode Go completion HTTP 503'))
      .mockResolvedValueOnce({ content: '1. 재시도 제목' });
    try {
      expect(await translateTexts([title])).toEqual(new Map([[title, '재시도 제목']]));
      const sessions = mocks.complete.mock.calls.map(([request]) => request.sessionId);
      expect(sessions).toEqual([expect.any(String), sessions[0]]);
      expect(sessions[0]).toBeTruthy();
    } finally {
      await fixture.db
        .delete(titleTranslationCache)
        .where(eq(titleTranslationCache.titleJa, title));
      await fixture.cleanup();
    }
  });
});
