import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, TransactionRollbackError } from 'drizzle-orm';
import { episodes, novels } from '@/lib/db/schema';
import type { JobExecutionGuard } from '@/modules/jobs/application/job-queue';
import { JobLeaseLostError } from '@/modules/jobs/domain/job-lease-lost-error';
import type { EpisodeContent } from '@/modules/source/domain/source-adapter';
import { parseEpisodePage } from '@/modules/source/infra/episode-scraper';
import {
  discoverNewEpisodes,
  fetchAndPersistEpisode,
  fetchAndReconcileEpisode,
  recoverExpiredEpisodeLeases,
} from '@/modules/catalog/application/ingest-episodes';
import { createTestDb, withTestDb } from '../../../helpers/db';

const dbMocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  getAdapter: vi.fn(),
}));

vi.mock('@/lib/db/client', () => ({
  getDb: dbMocks.getDb,
}));

vi.mock('@/modules/source/infra/registry', () => ({
  getAdapter: dbMocks.getAdapter,
}));

const hasDb = !!process.env.TEST_DATABASE_URL;

beforeEach(() => {
  dbMocks.getDb.mockReset();
  dbMocks.getAdapter.mockReset();
});

describe.skipIf(!hasDb)('discoverNewEpisodes', () => {
  it('updates stale novel episode metadata when the source TOC is already fully discovered', async () => {
    await withTestDb(async (db) => {
      dbMocks.getDb.mockReturnValue(db);

      const tocEntries = Array.from({ length: 4 }, (_, index) => ({
        episodeNumber: index + 1,
        sourceEpisodeId: String(index + 1),
        title: `Episode ${index + 1}`,
        sourceUrl: `https://ncode.syosetu.com/n1234ab/${index + 1}/`,
      }));

      dbMocks.getAdapter.mockReturnValue({
        fetchEpisodeList: vi.fn().mockResolvedValue(tocEntries),
      });

      const [novel] = await db
        .insert(novels)
        .values({
          sourceSite: 'syosetu',
          sourceId: 'n1234ab',
          sourceUrl: 'https://ncode.syosetu.com/n1234ab/',
          titleJa: 'テスト小説',
          totalEpisodes: 3,
        })
        .returning();

      await db.insert(episodes).values(
        tocEntries.map((entry) => ({
          novelId: novel.id,
          sourceEpisodeId: entry.sourceEpisodeId,
          episodeNumber: entry.episodeNumber,
          titleJa: entry.title,
          sourceUrl: entry.sourceUrl,
          fetchStatus: 'fetched' as const,
        }))
      );

      const result = await discoverNewEpisodes(novel.id);

      const [updatedNovel] = await db
        .select({ totalEpisodes: novels.totalEpisodes })
        .from(novels)
        .where(eq(novels.id, novel.id));

      expect(result).toEqual({ discovered: 0, episodeIds: [] });
      expect(updatedNovel?.totalEpisodes).toBe(4);
    });
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

async function waitForCall(mock: ReturnType<typeof vi.fn>, count: number) {
  for (let attempt = 0; attempt < 40; attempt++) {
    if (mock.mock.calls.length >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`Expected mock to be called ${count} times`);
}

type TestDatabase = Awaited<ReturnType<typeof createTestDb>>['db'];

async function withTransactionalFixture(callback: Parameters<TestDatabase['transaction']>[0]) {
  const { db, cleanup } = await createTestDb();
  try {
    // Drizzle uses a savepoint for the nested claim only inside a Drizzle transaction.
    await db.transaction(async (tx) => {
      await callback(tx);
      tx.rollback();
    });
  } catch (error) {
    if (!(error instanceof TransactionRollbackError)) throw error;
  } finally {
    await cleanup();
  }
}

describe.skipIf(!hasDb)('episode fetch lease fencing', () => {
  function loseLeaseBeforeFinalWrite(): JobExecutionGuard {
    let assertions = 0;
    return {
      async assertLease() {
        assertions += 1;
        if (assertions >= 3) throw new JobLeaseLostError('job-stale');
      },
    };
  }

  it('renews the fetch lease after a slow fetch so the completion stays fenced', async () => {
    await withTestDb(async (db) => {
      dbMocks.getDb.mockReturnValue(db);
      const content = deferred<{
        title: string;
        checksum: string;
        normalizedText: string;
        prefaceText: null;
        afterwordText: null;
      }>();
      const fetchEpisodeContent = vi.fn().mockReturnValue(content.promise);
      dbMocks.getAdapter.mockReturnValue({ fetchEpisodeContent });

      const [novel] = await db
        .insert(novels)
        .values({
          sourceSite: 'syosetu',
          sourceId: 'nslowfetch',
          sourceUrl: 'https://ncode.syosetu.com/nslowfetch/',
          titleJa: 'Slow fetch',
        })
        .returning();
      const [episode] = await db
        .insert(episodes)
        .values({
          novelId: novel.id,
          sourceEpisodeId: '1',
          episodeNumber: 1,
          sourceUrl: 'https://ncode.syosetu.com/nslowfetch/1/',
          fetchStatus: 'pending',
        })
        .returning();

      const run = fetchAndPersistEpisode(episode.id);
      await waitForCall(fetchEpisodeContent, 1);

      await db
        .update(episodes)
        .set({ fetchLeaseExpiresAt: new Date(Date.now() - 1_000) })
        .where(eq(episodes.id, episode.id));

      content.resolve({
        title: 'Slow title',
        checksum: 'checksum-slow',
        normalizedText: 'slow source',
        prefaceText: null,
        afterwordText: null,
      });
      await expect(run).resolves.toBe(true);

      const [stored] = await db
        .select({
          status: episodes.fetchStatus,
          token: episodes.fetchLeaseToken,
          checksum: episodes.rawHtmlChecksum,
        })
        .from(episodes)
        .where(eq(episodes.id, episode.id));
      expect(stored).toEqual({
        status: 'fetched',
        token: null,
        checksum: 'checksum-slow',
      });
    });
  });

  it('rejects a stale pending-ingest completion after lease recovery and re-claim', async () => {
    await withTestDb(async (db) => {
      dbMocks.getDb.mockReturnValue(db);
      const firstContent = deferred<EpisodeContent>();
      const secondContent = deferred<EpisodeContent>();
      const fetchEpisodeContent = vi
        .fn()
        .mockReturnValueOnce(firstContent.promise)
        .mockReturnValueOnce(secondContent.promise);
      dbMocks.getAdapter.mockReturnValue({ fetchEpisodeContent });

      const [novel] = await db
        .insert(novels)
        .values({
          sourceSite: 'syosetu',
          sourceId: 'nleasepending',
          sourceUrl: 'https://ncode.syosetu.com/nleasepending/',
          titleJa: 'Lease pending',
        })
        .returning();
      const [episode] = await db
        .insert(episodes)
        .values({
          novelId: novel.id,
          sourceEpisodeId: '1',
          episodeNumber: 1,
          sourceUrl: 'https://ncode.syosetu.com/nleasepending/1/',
          fetchStatus: 'pending',
        })
        .returning();

      const staleRun = fetchAndPersistEpisode(episode.id);
      await waitForCall(fetchEpisodeContent, 1);

      await db
        .update(episodes)
        .set({ fetchLeaseExpiresAt: new Date(Date.now() - 1_000) })
        .where(eq(episodes.id, episode.id));
      await recoverExpiredEpisodeLeases(novel.id);

      const currentRun = fetchAndPersistEpisode(episode.id);
      await waitForCall(fetchEpisodeContent, 2);
      secondContent.resolve({
        title: 'New owner',
        checksum: 'checksum-new',
        rawHtml: '<p>new source</p>',
        normalizedText: 'new source',
        prefaceText: null,
        afterwordText: null,
      });
      await expect(currentRun).resolves.toBe(true);

      firstContent.resolve({
        title: 'Old owner',
        checksum: 'checksum-old',
        rawHtml: '<p>old source</p>',
        normalizedText: 'old source',
        prefaceText: null,
        afterwordText: null,
      });
      await expect(staleRun).resolves.toBe(false);

      const [stored] = await db
        .select({
          fetchStatus: episodes.fetchStatus,
          checksum: episodes.rawHtmlChecksum,
          html: episodes.rawTextJa,
          text: episodes.normalizedTextJa,
          token: episodes.fetchLeaseToken,
        })
        .from(episodes)
        .where(eq(episodes.id, episode.id));
      expect(stored).toMatchObject({
        fetchStatus: 'fetched',
        checksum: 'checksum-new',
        html: '<p>new source</p>',
        text: 'new source',
        token: null,
      });
    });
  });

  it('refreshes legacy ruby text without changing the existing source revision', async () => {
    await withTestDb(async (db) => {
      dbMocks.getDb.mockReturnValue(db);
      const legacyText = '黒崎(くろさき)が来た。';
      const checksum = createHash('sha256').update(legacyText).digest('hex').slice(0, 16);
      const markup = '<p><ruby>黒崎<rp>(</rp><rt>くろさき</rt><rp>)</rp></ruby>が来た。</p>';
      const content = parseEpisodePage(`<div class="p-novel__text">${markup}</div>`);
      dbMocks.getAdapter.mockReturnValue({
        fetchEpisodeContent: vi.fn().mockResolvedValue(content),
      });

      const [novel] = await db
        .insert(novels)
        .values({
          sourceSite: 'syosetu',
          sourceId: 'nlegacyruby',
          sourceUrl: 'https://ncode.syosetu.com/nlegacyruby/',
          titleJa: 'Ruby',
        })
        .returning();
      const [episode] = await db
        .insert(episodes)
        .values({
          novelId: novel.id,
          sourceEpisodeId: '1',
          episodeNumber: 1,
          sourceUrl: 'https://ncode.syosetu.com/nlegacyruby/1/',
          rawHtmlChecksum: checksum,
          rawTextJa: legacyText,
          normalizedTextJa: legacyText,
          fetchStatus: 'fetched',
        })
        .returning();

      await expect(fetchAndReconcileEpisode(episode.id)).resolves.toEqual({
        status: 'unchanged',
        previousChecksum: checksum,
        newChecksum: checksum,
      });
      const [stored] = await db.select().from(episodes).where(eq(episodes.id, episode.id));
      expect(stored).toMatchObject({
        rawHtmlChecksum: checksum,
        rawTextJa: markup,
        normalizedTextJa: '黒崎が来た。',
        fetchLeaseToken: null,
      });
    });
  });

  it('rejects a stale checksum re-ingest completion after another owner wins', async () => {
    await withTestDb(async (db) => {
      dbMocks.getDb.mockReturnValue(db);
      const firstContent = deferred<EpisodeContent>();
      const secondContent = deferred<EpisodeContent>();
      const fetchEpisodeContent = vi
        .fn()
        .mockReturnValueOnce(firstContent.promise)
        .mockReturnValueOnce(secondContent.promise);
      dbMocks.getAdapter.mockReturnValue({ fetchEpisodeContent });

      const [novel] = await db
        .insert(novels)
        .values({
          sourceSite: 'syosetu',
          sourceId: 'nleasereconcile',
          sourceUrl: 'https://ncode.syosetu.com/nleasereconcile/',
          titleJa: 'Lease reconcile',
        })
        .returning();
      const [episode] = await db
        .insert(episodes)
        .values({
          novelId: novel.id,
          sourceEpisodeId: '1',
          episodeNumber: 1,
          sourceUrl: 'https://ncode.syosetu.com/nleasereconcile/1/',
          rawHtmlChecksum: 'checksum-base',
          rawTextJa: 'base source',
          normalizedTextJa: 'base source',
          fetchStatus: 'fetched',
        })
        .returning();

      const staleRun = fetchAndReconcileEpisode(episode.id);
      await waitForCall(fetchEpisodeContent, 1);

      await db
        .update(episodes)
        .set({ fetchLeaseExpiresAt: new Date(Date.now() - 1_000) })
        .where(eq(episodes.id, episode.id));

      const currentRun = fetchAndReconcileEpisode(episode.id);
      await waitForCall(fetchEpisodeContent, 2);
      secondContent.resolve({
        title: 'New owner',
        checksum: 'checksum-new',
        rawHtml: '<p>new source</p>',
        normalizedText: 'new source',
        prefaceText: null,
        afterwordText: null,
      });
      await expect(currentRun).resolves.toMatchObject({ status: 'updated' });

      firstContent.resolve({
        title: 'Old owner',
        checksum: 'checksum-old',
        rawHtml: '<p>old source</p>',
        normalizedText: 'old source',
        prefaceText: null,
        afterwordText: null,
      });
      await expect(staleRun).resolves.toMatchObject({ status: 'lost_lease' });

      const [stored] = await db
        .select({
          checksum: episodes.rawHtmlChecksum,
          text: episodes.normalizedTextJa,
          html: episodes.rawTextJa,
        })
        .from(episodes)
        .where(eq(episodes.id, episode.id));
      expect(stored).toEqual({
        checksum: 'checksum-new',
        text: 'new source',
        html: '<p>new source</p>',
      });
    });
  });

  it('releases its pending claim when the parent job lease is lost', async () => {
    await withTransactionalFixture(async (db) => {
      dbMocks.getDb.mockReturnValue(db);
      dbMocks.getAdapter.mockReturnValue({
        fetchEpisodeContent: vi.fn().mockResolvedValue({
          title: 'Stale result',
          checksum: 'checksum-stale',
          normalizedText: 'stale source',
          prefaceText: null,
          afterwordText: null,
        }),
      });

      const [novel] = await db
        .insert(novels)
        .values({
          sourceSite: 'syosetu',
          sourceId: 'njobleasepending',
          sourceUrl: 'https://ncode.syosetu.com/njobleasepending/',
          titleJa: 'Job lease pending',
        })
        .returning();
      const [episode] = await db
        .insert(episodes)
        .values({
          novelId: novel.id,
          sourceEpisodeId: '1',
          episodeNumber: 1,
          sourceUrl: 'https://ncode.syosetu.com/njobleasepending/1/',
          fetchStatus: 'pending',
        })
        .returning();

      await expect(
        fetchAndPersistEpisode(episode.id, loseLeaseBeforeFinalWrite())
      ).rejects.toBeInstanceOf(JobLeaseLostError);

      const [stored] = await db
        .select({
          status: episodes.fetchStatus,
          token: episodes.fetchLeaseToken,
          checksum: episodes.rawHtmlChecksum,
        })
        .from(episodes)
        .where(eq(episodes.id, episode.id));
      expect(stored).toEqual({ status: 'pending', token: null, checksum: null });
    });
  });

  it('releases its reconcile claim when the parent job lease is lost', async () => {
    await withTransactionalFixture(async (db) => {
      dbMocks.getDb.mockReturnValue(db);
      dbMocks.getAdapter.mockReturnValue({
        fetchEpisodeContent: vi.fn().mockResolvedValue({
          title: 'Stale result',
          checksum: 'checksum-stale',
          normalizedText: 'stale source',
          prefaceText: null,
          afterwordText: null,
        }),
      });

      const [novel] = await db
        .insert(novels)
        .values({
          sourceSite: 'syosetu',
          sourceId: 'njobleasereconcile',
          sourceUrl: 'https://ncode.syosetu.com/njobleasereconcile/',
          titleJa: 'Job lease reconcile',
        })
        .returning();
      const [episode] = await db
        .insert(episodes)
        .values({
          novelId: novel.id,
          sourceEpisodeId: '1',
          episodeNumber: 1,
          sourceUrl: 'https://ncode.syosetu.com/njobleasereconcile/1/',
          rawHtmlChecksum: 'checksum-base',
          rawTextJa: 'base source',
          normalizedTextJa: 'base source',
          fetchStatus: 'fetched',
        })
        .returning();

      await expect(
        fetchAndReconcileEpisode(episode.id, undefined, loseLeaseBeforeFinalWrite())
      ).rejects.toBeInstanceOf(JobLeaseLostError);

      const [stored] = await db
        .select({
          status: episodes.fetchStatus,
          token: episodes.fetchLeaseToken,
          checksum: episodes.rawHtmlChecksum,
        })
        .from(episodes)
        .where(eq(episodes.id, episode.id));
      expect(stored).toEqual({
        status: 'fetched',
        token: null,
        checksum: 'checksum-base',
      });
    });
  });
});
