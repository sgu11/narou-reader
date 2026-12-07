import { describe, expect, it, vi } from 'vitest';
import { episodes, novels, translations } from '@/lib/db/schema';
import { listWarnings } from '@/modules/translation/application/quality-warnings-aggregation';
import { withTestDb } from '../../../helpers/db';

const { getDb } = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock('@/lib/db/client', () => ({ getDb }));

describe.skipIf(!process.env.TEST_DATABASE_URL)('quality warning pages', () => {
  it('filters warnings before pagination and matches code and severity on the same warning', async () => {
    await withTestDb(async (db) => {
      getDb.mockReturnValue(db);
      const sourceUrl = 'https://ncode.syosetu.com/n9999qa/';
      const [{ id: novelId }] = await db
        .insert(novels)
        .values({ sourceId: 'n9999qa', sourceUrl, titleJa: '点検小説' })
        .returning({ id: novels.id });
      const fixtures = await db
        .insert(episodes)
        .values(
          [1, 2, 3, 4].map((episodeNumber) => ({
            novelId,
            episodeNumber,
            sourceEpisodeId: String(episodeNumber),
            sourceUrl: `${sourceUrl}${episodeNumber}/`,
          }))
        )
        .returning({ id: episodes.id });
      const match = {
        code: 'LINE_OMISSION',
        severity: 'error',
        message: 'Missing sentence',
      } as const;
      const warningSets = [
        [match],
        [match],
        [
          { ...match, severity: 'info' as const },
          { ...match, code: 'EMPTY_OUTPUT' as const },
        ],
        [],
      ];
      await db.insert(translations).values(
        fixtures.map(({ id }, i) => ({
          episodeId: id,
          provider: 'test',
          modelName: 'test',
          promptVersion: 'v2',
          sourceChecksum: 'test',
          targetLanguage: 'ko' as const,
          isCanonical: true,
          status: 'available' as const,
          completedAt: new Date(Date.UTC(2026, 0, i + 1)),
          qualityWarnings: warningSets[i],
        }))
      );

      const opts = { novelId, code: match.code, severity: match.severity, limit: 1 };
      const first = await listWarnings({ ...opts, offset: 0 });
      expect(first.items.map(({ episodeNumber }) => episodeNumber)).toEqual([2]);
      expect(first.nextOffset).toBe(1);
      const second = await listWarnings({ ...opts, offset: 1 });
      expect(second.items.map(({ episodeNumber }) => episodeNumber)).toEqual([1]);
      expect(second.nextOffset).toBeNull();
    });
  });
});
