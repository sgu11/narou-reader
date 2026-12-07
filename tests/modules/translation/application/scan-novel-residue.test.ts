import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';
import { episodes, novels, translations } from '@/lib/db/schema';
import {
  parseResidueCursor,
  refreshNovelResidueWarnings,
  scanNovelResidue,
} from '@/modules/translation/application/scan-novel-residue';
import {
  getWarningSummary,
  listWarnings,
} from '@/modules/translation/application/quality-warnings-aggregation';
import { createTestDb } from '../../../helpers/db';

const mockDb = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db/client', () => ({ getDb: mockDb }));

it('accepts only a complete PostgreSQL integer and episode UUID as a continuation', () => {
  const id = randomUUID();
  expect(parseResidueCursor('5:' + id)).toEqual({ episodeNumber: 5, episodeId: id });
  for (const bad of ['', id, '5:no', '2.4:' + id, '2147483648:' + id, '2:' + id + ':ignored'])
    expect(parseResidueCursor(bad)).toBeNull();
});

it.skipIf(!process.env.TEST_DATABASE_URL)(
  'scans one selected Korean edition per episode through gaps and tied episode numbers',
  async () => {
    const { db, cleanup } = await createTestDb();
    mockDb.mockReturnValue(db);
    const novelId = randomUUID(),
      otherId = randomUUID();
    const episodeRows = Array.from({ length: 24 }, (_, i) => ({
      id: randomUUID(),
      novelId: i === 23 ? otherId : novelId,
      sourceEpisodeId: 'source-' + i,
      sourceUrl: 'https://example.org/' + i,
      episodeNumber: i >= 20 ? 25 : i + 1,
      normalizedTextJa: '猫がいる。',
      afterwordJa: '感謝',
    }));
    try {
      await db.insert(novels).values(
        [novelId, otherId].map((id) => ({
          id,
          sourceId: id,
          sourceUrl: 'https://example.org/' + id,
          titleJa: '作品',
        }))
      );
      await db.insert(episodes).values(episodeRows);
      const makeEdition = (index: number, body: string, canonical: boolean, createdAt: Date) => ({
        id: randomUUID(),
        episodeId: episodeRows[index].id,
        targetLanguage: 'ko' as const,
        provider: 'cpa',
        modelName: randomUUID(),
        promptVersion: 'v1',
        sourceChecksum: 'v1',
        status: 'available' as const,
        isCanonical: canonical,
        translatedText: body,
        createdAt,
      });
      const old = new Date('2020-01-01'),
        recent = new Date('2022-03-01');
      const editions = episodeRows.flatMap((_, i) =>
        i === 7 ? [] : [makeEdition(i, i === 0 ? '고양이(猫)가 있다.' : '猫가 있다.', i === 0, old)]
      );
      const fallback = makeEdition(1, '고양이가 있다.', false, recent);
      await db
        .insert(translations)
        .values([
          ...editions,
          makeEdition(0, '잘못된 猫', false, recent),
          { ...fallback, translatedAfterword: '感謝합니다.' },
          { ...makeEdition(7, '猫', false, recent), status: 'failed' },
          { ...makeEdition(7, '猫', false, recent), targetLanguage: 'ja' },
        ]);
      await db
        .update(translations)
        .set({
          qualityWarnings: [
            { code: 'UNTRANSLATED_SEGMENTS', severity: 'warning', message: 'Old flag' },
            { code: 'GLOSSARY_MISMATCH', severity: 'error', message: 'Preserve this' },
          ],
        })
        .where(eq(translations.id, editions[0].id));

      await expect(refreshNovelResidueWarnings(novelId)).resolves.toEqual({
        scanned: 22,
        flagged: 21,
      });
      await expect(refreshNovelResidueWarnings(novelId)).resolves.toEqual({
        scanned: 22,
        flagged: 21,
      });
      const summary = await getWarningSummary({ novelId });
      expect(summary.total).toBe(22);
      expect(summary.byCode).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ code: 'UNTRANSLATED_SEGMENTS', count: 21 }),
          expect.objectContaining({ code: 'GLOSSARY_MISMATCH', count: 1 }),
        ])
      );
      const { items: flagged } = await listWarnings({
        novelId,
        code: 'UNTRANSLATED_SEGMENTS',
        limit: 50,
        offset: 0,
      });
      expect(flagged).toHaveLength(21);
      expect(flagged).toContainEqual(expect.objectContaining({ translationId: fallback.id }));
      expect(flagged.some((item) => item.episodeId === episodeRows[0].id)).toBe(false);
      const firstFlagged = await scanNovelResidue(novelId, null, true);
      expect(firstFlagged.findings).toHaveLength(20);

      const first = await scanNovelResidue(novelId);
      expect(first.checked).toBe(20);
      expect(first.findings).toHaveLength(19);
      expect(first.findings).toContainEqual({
        episodeId: episodeRows[1].id,
        episodeNumber: 2,
        translationId: fallback.id,
        lines: 1,
        repairable: false,
        reason: 'source_changed',
      });
      expect(first.next).toMatch(/^25:/);
      const cursor = parseResidueCursor(first.next!)!;
      await db.delete(episodes).where(eq(episodes.id, cursor.episodeId));
      const second = await scanNovelResidue(novelId, cursor);
      expect(second.checked).toBe(2);
      expect(second.next).toBeNull();
      const pageIds = [...first.findings, ...second.findings].map((f) => f.episodeId);
      expect(new Set(pageIds)).toEqual(
        new Set(episodeRows.filter((_, i) => ![0, 7, 23].includes(i)).map((e) => e.id))
      );
    } finally {
      await db.delete(novels).where(inArray(novels.id, [novelId, otherId]));
      await cleanup();
    }
  }
);
