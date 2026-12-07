import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { Database } from '@/lib/db/client';
import { episodes, novels, translations } from '@/lib/db/schema';
import { selectEpisodeWork } from '@/modules/translation/application/episode-work-selection';
import { listEpisodeQualityFlags } from '@/modules/catalog/infra/episode-list-translations';
import { withTestDb } from '../../../helpers/db';

describe.skipIf(!process.env.TEST_DATABASE_URL)('episode work selection', () => {
  it('includes all actionable warnings in quality while retaining distinct residue and shortfall subsets', async () => {
    await withTestDb(async (tx) => {
      const db = tx as Database;
      const [novel] = await tx
        .insert(novels)
        .values({
          sourceId: randomUUID(),
          sourceUrl: 'https://example.test/quality',
          titleJa: 'Quality',
        })
        .returning();
      const results = [
        { body: '하나', warning: null },
        { body: '하나\n둘', warning: { code: 'GLOSSARY_MISMATCH', severity: 'warning' } },
        { body: '하나\n둘', warning: { code: 'UNTRANSLATED_SEGMENTS', severity: 'error' } },
        { body: '하나\n둘', warning: { code: 'API_TRUNCATION', severity: 'info' } },
        { body: '하나\n둘', warning: { code: 'GLOSSARY_MISMATCH', severity: 'warning' } },
      ];
      const chapters = await tx
        .insert(episodes)
        .values(
          results.map((_, index) => ({
            novelId: novel.id,
            episodeNumber: index + 1,
            sourceEpisodeId: String(index + 1),
            sourceUrl: `https://example.test/quality/${index + 1}`,
            fetchStatus: 'fetched' as const,
            normalizedTextJa: '一\n二',
            orphanedAt: index === 4 ? new Date() : null,
          }))
        )
        .returning();
      const editions = await tx
        .insert(translations)
        .values(
          results.map(({ body, warning }, index) => ({
            episodeId: chapters[index].id,
            modelName: 'worker',
            provider: 'fixture',
            targetLanguage: 'ko' as const,
            promptVersion: '1',
            sourceChecksum: 'fixture',
            status: 'available' as const,
            isCanonical: true,
            translatedText: body,
            qualityWarnings: warning ? [{ ...warning, message: 'Check this.' }] : null,
          }))
        )
        .returning();

      const selected = async (filter: 'quality' | 'paragraph-shortfall' | 'residue') => {
        const work = await selectEpisodeWork(db, novel.id, {
          action: 'retranslate',
          limit: 'all',
          filter,
        });
        return work.targets.map(({ number }) => number);
      };
      expect(await selected('quality')).toEqual([1, 2, 3]);
      expect(await selected('paragraph-shortfall')).toEqual([1]);
      expect(await selected('residue')).toEqual([3]);
      const flags = await listEpisodeQualityFlags(db, novel.id);
      expect(flags).toEqual(
        expect.arrayContaining(
          [1, 2, 3].map((index) => ({
            episodeId: chapters[index].id,
            editionId: editions[index].id,
            hasActionableWarning: index !== 3,
          }))
        )
      );
      expect(flags).toHaveLength(3);
    });
  });

  it('counts eligible episodes before taking a range and fingerprints exact scoped targets', async () => {
    await withTestDb(async (tx) => {
      const db = tx as Database;
      const [novel, other] = await tx
        .insert(novels)
        .values(
          [1, 2].map((n) => ({
            sourceId: randomUUID(),
            sourceUrl: 'https://example.test/' + n,
            titleJa: 'Test',
          }))
        )
        .returning();
      const rows = await tx
        .insert(episodes)
        .values(
          Array.from({ length: 63 }, (_, n) => ({
            novelId: n === 62 ? other.id : novel.id,
            sourceEpisodeId: String(n),
            sourceUrl: 'https://example.test/' + n,
            episodeNumber: n + 1,
            fetchStatus: n === 1 || n === 3 ? ('fetched' as const) : ('pending' as const),
            orphanedAt: n === 5 ? new Date() : null,
            normalizedTextJa: n === 1 ? '一\n二\n三' : null,
          }))
        )
        .returning();
      await tx.insert(translations).values({
        episodeId: rows[1].id,
        modelName: 'fixture',
        provider: 'fixture',
        targetLanguage: 'ko',
        promptVersion: '1',
        sourceChecksum: 'fixture',
        status: 'available',
        translatedText: '한 문단',
      });
      const prepare = await selectEpisodeWork(db, novel.id, { action: 'prepare', limit: 10 });
      expect(prepare.preview).toMatchObject({
        total: 10,
        available: 60,
        collect: 9,
        translate: 10,
      });
      expect(prepare.preview.numbers).toEqual([1, 3, 4, 5, 7, 8, 9, 10]);
      const next = await selectEpisodeWork(db, novel.id, {
        action: 'collect',
        limit: 50,
        after: 2,
      });
      expect(next.preview).toMatchObject({ total: 50, available: 58 });
      const scope = {
        action: 'collect',
        limit: 'all',
        episodeIds: [rows[0].id, rows[62].id, rows[5].id],
      } as const;
      const selected = await selectEpisodeWork(db, novel.id, {
        ...scope,
        episodeIds: [...scope.episodeIds],
      });
      expect(selected.targets.map((row) => row.number)).toEqual([1]);
      await tx.update(episodes).set({ fetchStatus: 'fetched' }).where(eq(episodes.id, rows[0].id));
      const changed = await selectEpisodeWork(db, novel.id, {
        ...scope,
        episodeIds: [...scope.episodeIds],
      });
      expect(changed.preview.total).toBe(0);
      expect(changed.preview.signature).not.toBe(selected.preview.signature);
      const omissions = await selectEpisodeWork(db, novel.id, {
        action: 'retranslate',
        limit: 'all',
        filter: 'paragraph-shortfall',
      });
      expect(omissions.targets.map((row) => row.number)).toEqual([2]);
    });
  });
});
