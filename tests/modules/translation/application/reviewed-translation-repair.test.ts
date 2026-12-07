import { eq } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import {
  episodes,
  novelGlossaries,
  novelGlossaryEntries,
  novels,
  translations,
} from '@/lib/db/schema';
import {
  reviewedRepairSchema,
  runReviewedRepair,
} from '@/modules/translation/application/reviewed-translation-repair';
import { createTestDb } from '../../../helpers/db';

const mocks = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock('@/lib/db/client', () => ({ getDb: mocks.getDb }));

describe.skipIf(!process.env.TEST_DATABASE_URL)('approved translation repairs', () => {
  it('previews, checks exact content, and publishes one replacement with its glossary updates', async () => {
    const { db, cleanup } = await createTestDb();
    mocks.getDb.mockReturnValue(db);
    const [novel] = await db
      .insert(novels)
      .values({
        sourceId: 'n8489rv',
        sourceUrl: 'https://ncode.syosetu.com/n8489rv/',
        titleJa: '修正版',
      })
      .returning();
    try {
      const [episode] = await db
        .insert(episodes)
        .values({
          novelId: novel.id,
          episodeNumber: 1,
          sourceEpisodeId: '1',
          sourceUrl: 'https://ncode.syosetu.com/n8489rv/1/',
          rawHtmlChecksum: 'original',
          normalizedTextJa: 'リナが渡した。\n\n「―――」',
        })
        .returning();
      const edition = {
        episodeId: episode.id,
        targetLanguage: 'ko' as const,
        sourceChecksum: 'original',
        provider: 'test',
        modelName: 'test',
        promptVersion: 'v4',
      };
      const [old] = await db
        .insert(translations)
        .values({
          ...edition,
          status: 'available',
          isCanonical: true,
          translatedText: '리이너가 받았다.\r\n\r\n―――',
        })
        .returning();
      const [name] = await db
        .insert(novelGlossaryEntries)
        .values({
          novelId: novel.id,
          termJa: 'リナ',
          termKo: '리이너',
          category: 'character',
          status: 'confirmed',
        })
        .returning();
      const input = reviewedRepairSchema.parse({
        novelId: novel.id,
        episodes: [
          {
            episodeId: episode.id,
            editionId: old.id,
            sourceChecksum: 'original',
            patches: [
              {
                section: 'body',
                line: 1,
                source: 'リナが渡した。',
                before: '리이너가 받았다.',
                after: '리나가 건넸다.',
              },
              { section: 'body', line: 3, source: '「―――」', before: '―――', after: '“―――”' },
            ],
          },
        ],
        glossary: {
          expectedVersion: 1,
          spellings: [{ entryId: name.id, before: '리이너', after: '리나' }],
          styleGuide: '대사에는 큰따옴표를 쓴다.',
        },
      });
      const preview = await runReviewedRepair(input);
      expect(preview).toMatchObject({ status: 'preview', lines: 2, glossarySpellings: 1 });
      const edited = structuredClone(input);
      edited.episodes[0].patches[0].after = '다른 고침.';
      await expect(runReviewedRepair(edited, preview.digest)).rejects.toThrow('differs');
      edited.episodes[0].patches[0].before = '이미 달라진 초안.';
      await expect(runReviewedRepair(edited)).rejects.toThrow('changed on line');

      const [pending] = await db
        .insert(translations)
        .values({
          ...edition,
          status: 'queued',
          promptFingerprint: 'pending',
        })
        .returning();
      await expect(runReviewedRepair(input, preview.digest)).rejects.toThrow(
        'queued or processing'
      );
      expect(
        await db.select().from(novelGlossaries).where(eq(novelGlossaries.novelId, novel.id))
      ).toEqual([]);
      expect(
        await db.select().from(novelGlossaryEntries).where(eq(novelGlossaryEntries.id, name.id))
      ).toMatchObject([{ termKo: '리이너' }]);
      await db.delete(translations).where(eq(translations.id, pending.id));

      const result = await runReviewedRepair(input, preview.digest);
      expect(result.status).toBe('applied');
      expect(await runReviewedRepair(input, preview.digest)).toMatchObject({
        status: 'already-applied',
      });
      const saved = await db
        .select()
        .from(translations)
        .where(eq(translations.episodeId, episode.id));
      expect(saved).toHaveLength(2);
      expect(saved.find(({ isCanonical }) => isCanonical)).toMatchObject({
        replacesTranslationId: old.id,
        translatedText: '리나가 건넸다.\r\n\r\n“―――”',
        glossaryOccurrences: [{ termId: name.id, line: 1 }],
      });
      expect(saved.find(({ id }) => id === old.id)).toMatchObject({
        isCanonical: false,
        translatedText: '리이너가 받았다.\r\n\r\n―――',
      });
      expect(
        await db.select().from(novelGlossaries).where(eq(novelGlossaries.novelId, novel.id))
      ).toMatchObject([{ glossaryVersion: 3, glossary: input.glossary!.styleGuide }]);
    } finally {
      await db.delete(novels).where(eq(novels.id, novel.id));
      await cleanup();
    }
  });
});
