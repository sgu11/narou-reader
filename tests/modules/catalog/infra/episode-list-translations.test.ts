import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/postgres-js';
import * as schema from '@/lib/db/schema';
import {
  getEpisodeListTranslations,
  listParagraphShortfallEpisodeIds,
} from '@/modules/catalog/infra/episode-list-translations';
import { createTestDb } from '../../../helpers/db';

describe('episode-list-translations canonical precedence', () => {
  it('orders available lateral subquery by isCanonical DESC before createdAt DESC', () => {
    const fakeDb = drizzle.mock({ schema });
    const { available } = getEpisodeListTranslations(fakeDb as never);
    const dialect = new PgDialect();
    const sqlText = dialect.sqlToQuery(fakeDb.select().from(available).getSQL()).sql;
    expect(sqlText).toMatch(/order by.*"is_canonical" desc.*"created_at" desc.*"id" desc/i);
  });

  it.skipIf(!process.env.TEST_DATABASE_URL)(
    'prefers the canonical edition over a newer non-canonical repair and excludes active standalone chapters',
    async () => {
      const { db, cleanup } = await createTestDb();
      const novelId = randomUUID();
      const epCanonicalOk = randomUUID();
      const epActive = randomUUID();
      const old = new Date('2026-01-01T00:00:00Z');
      const newer = new Date('2026-01-02T00:00:00Z');
      try {
        await db.insert(schema.novels).values({
          id: novelId,
          sourceId: novelId,
          sourceUrl: 'https://example.test/' + novelId,
          titleJa: 'Canonical Precedence',
        });
        await db.insert(schema.episodes).values([
          {
            id: epCanonicalOk,
            novelId,
            sourceEpisodeId: '1',
            episodeNumber: 1,
            sourceUrl: 'https://example.test/1',
            normalizedTextJa: '一。\n\n二。',
            fetchStatus: 'fetched',
          },
          {
            id: epActive,
            novelId,
            sourceEpisodeId: '2',
            episodeNumber: 2,
            sourceUrl: 'https://example.test/2',
            normalizedTextJa: '一。\n\n二。',
            fetchStatus: 'fetched',
          },
        ]);
        await db.insert(schema.translations).values([
          {
            episodeId: epCanonicalOk,
            targetLanguage: 'ko',
            provider: 'cpa',
            modelName: 'canonical-model',
            promptVersion: 'v2',
            sourceChecksum: 'v1',
            status: 'available',
            isCanonical: true,
            translatedText: '첫째.\n\n둘째.',
            createdAt: old,
          },
          {
            episodeId: epCanonicalOk,
            targetLanguage: 'ko',
            provider: 'cpa',
            modelName: 'repaired-noncanonical',
            promptVersion: 'v2',
            sourceChecksum: 'v1',
            promptFingerprint: 'repair',
            status: 'available',
            isCanonical: false,
            translatedText: '짧은 비정본.',
            createdAt: newer,
          },
          {
            episodeId: epActive,
            targetLanguage: 'ko',
            provider: 'cpa',
            modelName: 'short-model',
            promptVersion: 'v2',
            sourceChecksum: 'v1',
            status: 'available',
            isCanonical: true,
            translatedText: '짧은 정본.',
            createdAt: old,
          },
          {
            episodeId: epActive,
            targetLanguage: 'ko',
            provider: 'cpa',
            modelName: 'inflight-model',
            promptVersion: 'v2',
            sourceChecksum: 'v1',
            promptFingerprint: 'retry',
            status: 'processing',
            isCanonical: false,
            createdAt: newer,
          },
        ]);

        expect(await listParagraphShortfallEpisodeIds(db, novelId)).toEqual([epActive]);
        expect(
          await listParagraphShortfallEpisodeIds(db, novelId, { excludeActive: true })
        ).toEqual([]);
      } finally {
        await db.delete(schema.novels).where(eq(schema.novels.id, novelId));
        await cleanup();
      }
    }
  );
});
