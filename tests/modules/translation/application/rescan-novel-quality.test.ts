import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';
import { episodes, novelGlossaryEntries, novels, translations } from '@/lib/db/schema';
import { rescanNovelQualityWarnings } from '@/modules/translation/application/rescan-novel-quality';
import { createTestDb } from '../../../helpers/db';

const mockDb = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db/client', () => ({ getDb: mockDb }));

const staleWarnings = [
  { code: 'POSSIBLE_TRUNCATION', severity: 'warning', message: 'Old tail heuristic' },
  { code: 'GLOSSARY_MISMATCH', severity: 'info', message: 'Expected 커크=라이트' },
];
const executionWarning = { code: 'API_TRUNCATION', severity: 'info', message: 'Recovered' };

it.skipIf(!process.env.TEST_DATABASE_URL)(
  'replaces obsolete warnings on canonical Korean editions and keeps execution receipts',
  async () => {
    const { db, cleanup } = await createTestDb();
    mockDb.mockReturnValue(db);
    const novelId = randomUUID();
    const episodeRows = Array.from({ length: 24 }, (_, index) => ({
      id: randomUUID(),
      novelId,
      sourceEpisodeId: String(index + 1),
      sourceUrl: 'https://example.org/' + index,
      episodeNumber: index + 1,
      normalizedTextJa:
        index === 21 ? 'カークが出た。' : index === 0 ? 'カーク＝ライトが出た。' : '雨が降った。',
      rawHtmlChecksum: 'source-v1',
      prefaceJa: index === 21 ? '「今日」' : null,
      afterwordJa: index === 21 ? 'ありがとう。' : null,
      orphanedAt: index === 23 ? new Date() : null,
    }));
    try {
      await db.insert(novels).values({
        id: novelId,
        sourceId: novelId,
        sourceUrl: 'https://example.org/' + novelId,
        titleJa: '作品',
      });
      await db.insert(novelGlossaryEntries).values({
        novelId,
        termJa: 'カーク＝ライト',
        termKo: '커크=라이트',
        category: 'character',
        status: 'confirmed',
      });
      await db.insert(episodes).values(episodeRows);
      const canonicalEditions = episodeRows.map((episode, index) => ({
        id: randomUUID(),
        episodeId: episode.id,
        targetLanguage: 'ko' as const,
        provider: 'cpa',
        modelName: 'test',
        promptVersion: 'v1',
        sourceChecksum: 'source-v1',
        status: 'available' as const,
        isCanonical: index !== 22,
        translatedText:
          index === 21 ? '카크가 나왔다.' : index === 0 ? '커크 라이트가 나왔다.' : '비가 내렸다.',
        translatedPreface: index === 21 ? '「오늘」' : null,
        translatedAfterword: index === 21 ? 'ありがとう.' : null,
        qualityWarnings:
          index === 21
            ? [executionWarning, ...staleWarnings]
            : index === 0 || index > 21
              ? staleWarnings
              : null,
      }));
      const nonCanonical = {
        ...canonicalEditions[0],
        id: randomUUID(),
        modelName: 'archived',
        isCanonical: false,
      };
      const foreign = {
        ...canonicalEditions[0],
        id: randomUUID(),
        targetLanguage: 'ja' as const,
      };
      await db.insert(translations).values([...canonicalEditions, nonCanonical, foreign]);

      await expect(rescanNovelQualityWarnings(novelId)).resolves.toEqual({
        scanned: 22,
        updated: 2,
        cleared: 1,
        flagged: 1,
      });
      const saved = new Map((await db.select().from(translations)).map((row) => [row.id, row]));
      expect(saved.get(canonicalEditions[0].id)?.qualityWarnings).toBeNull();
      expect(saved.get(canonicalEditions[21].id)).toMatchObject({
        translatedText: '카크가 나왔다.',
        qualityWarnings: [
          expect.objectContaining({
            code: 'UNTRANSLATED_SEGMENTS',
            message: expect.stringContaining('afterword 1'),
          }),
          expect.objectContaining({ code: 'JAPANESE_PUNCTUATION_LEAK' }),
          expect.objectContaining({
            code: 'GLOSSARY_MISMATCH',
            message: expect.stringContaining('カーク (lines 1)'),
          }),
          executionWarning,
        ],
      });
      for (const skipped of [nonCanonical, foreign, ...canonicalEditions.slice(22)]) {
        expect(saved.get(skipped.id)?.qualityWarnings).toEqual(staleWarnings);
      }
      await expect(rescanNovelQualityWarnings(novelId)).resolves.toEqual({
        scanned: 22,
        updated: 0,
        cleared: 0,
        flagged: 1,
      });
    } finally {
      await db.delete(novels).where(eq(novels.id, novelId));
      await cleanup();
    }
  }
);
