import { and, eq, isNotNull, sql } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { subscriptions, novels } from '@/lib/db/schema';

export class NovelNotFoundError extends Error {
  constructor() {
    super('Novel not found');
    this.name = 'NovelNotFoundError';
  }
}

export async function subscribeToNovel(
  novelId: string
): Promise<{ subscriptionId: string; isNew: boolean }> {
  const db = getDb();

  const [novel] = await db
    .select({ id: novels.id, totalEpisodes: novels.totalEpisodes })
    .from(novels)
    .where(eq(novels.id, novelId))
    .limit(1);

  if (!novel) {
    throw new NovelNotFoundError();
  }

  const [row] = await db
    .insert(subscriptions)
    .values({ novelId, lastCheckedEpisodeCount: novel.totalEpisodes })
    .onConflictDoNothing({ target: subscriptions.novelId })
    .returning({ id: subscriptions.id });

  if (row) return { subscriptionId: row.id, isNew: true };

  const [existing] = await db
    .update(subscriptions)
    .set({ isActive: true })
    .where(eq(subscriptions.novelId, novelId))
    .returning({ id: subscriptions.id });

  if (!existing) {
    throw new Error('Failed to subscribe to novel');
  }

  return { subscriptionId: existing.id, isNew: false };
}

export async function unsubscribeFromNovel(novelId: string): Promise<boolean> {
  const db = getDb();

  const result = await db
    .update(subscriptions)
    .set({ isActive: false })
    .where(and(eq(subscriptions.novelId, novelId), eq(subscriptions.isActive, true)))
    .returning({ id: subscriptions.id });

  return result.length > 0;
}

export async function markEpisodesChecked(
  novelId: string,
  totalEpisodes: number | null
): Promise<boolean> {
  if (totalEpisodes == null) return false;
  const db = getDb();
  const checkedCount = sql<number>`least(${novels.totalEpisodes}, greatest(
    coalesce(${subscriptions.lastCheckedEpisodeCount}, 0), ${totalEpisodes}::integer
  ))`;
  const updated = await db
    .update(subscriptions)
    .set({ lastCheckedEpisodeCount: checkedCount })
    .from(novels)
    .where(
      and(
        eq(subscriptions.novelId, novelId),
        eq(novels.id, subscriptions.novelId),
        eq(subscriptions.isActive, true),
        isNotNull(novels.totalEpisodes),
        sql`${subscriptions.lastCheckedEpisodeCount} is distinct from ${checkedCount}`
      )
    )
    .returning({ id: subscriptions.id });
  return updated.length > 0;
}

export async function isSubscribed(novelId: string): Promise<boolean> {
  const db = getDb();

  const [row] = await db
    .select({ id: subscriptions.id })
    .from(subscriptions)
    .where(and(eq(subscriptions.novelId, novelId), eq(subscriptions.isActive, true)))
    .limit(1);

  return !!row;
}
