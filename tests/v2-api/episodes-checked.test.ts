import { eq } from 'drizzle-orm';
import { NextRequest } from 'next/server';
import { describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/v2/novels/[novelId]/episodes/checked/route';
import { novels, subscriptions } from '@/lib/db/schema';
import { withTestDb } from '../helpers/db';

const getDb = vi.hoisted(() => vi.fn());
vi.mock('@/lib/db/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/db/client')>()),
  getDb,
}));
vi.mock('@/lib/rate-limit', () => ({ rateLimit: vi.fn().mockResolvedValue(null) }));

function acknowledge(novelId: string, totalEpisodes: number) {
  const request = new NextRequest(`http://localhost/api/v2/novels/${novelId}/episodes/checked`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ totalEpisodes }),
  });
  return POST(request, { params: Promise.resolve({ novelId }) });
}

describe.skipIf(!process.env.TEST_DATABASE_URL)('v2 episode list acknowledgement', () => {
  it('acknowledges the chapter count the user saw, preserving newer acknowledgements', async () => {
    await withTestDb(async (db) => {
      getDb.mockReturnValue(db);
      const [{ id }] = await db
        .insert(novels)
        .values({
          sourceId: 'episode-acknowledgement',
          sourceUrl: 'https://example.test/episode-acknowledgement',
          titleJa: 'Episode acknowledgement',
          totalEpisodes: 16,
        })
        .returning({ id: novels.id });
      await db.insert(subscriptions).values({ novelId: id, lastCheckedEpisodeCount: 9 });
      const readCount = async () =>
        (
          await db
            .select({ count: subscriptions.lastCheckedEpisodeCount })
            .from(subscriptions)
            .where(eq(subscriptions.novelId, id))
        )[0]?.count;

      const response = await acknowledge(id, 12);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ changed: true });
      expect(await readCount()).toBe(12);

      expect(await (await acknowledge(id, 11)).json()).toEqual({ changed: false });
      expect(await readCount()).toBe(12);

      expect(await (await acknowledge(id, 99)).json()).toEqual({ changed: true });
      expect(await readCount()).toBe(16);
      expect((await acknowledge(id, 2 ** 31)).status).toBe(400);

      await db.update(novels).set({ totalEpisodes: 14 }).where(eq(novels.id, id));
      expect(await (await acknowledge(id, 14)).json()).toEqual({ changed: true });
      expect(await readCount()).toBe(14);

      await db.update(subscriptions).set({ isActive: false }).where(eq(subscriptions.novelId, id));
      await db.update(novels).set({ totalEpisodes: 20 }).where(eq(novels.id, id));
      expect(await (await acknowledge(id, 20)).json()).toEqual({ changed: false });
      expect(await readCount()).toBe(14);
    });
  });
});
