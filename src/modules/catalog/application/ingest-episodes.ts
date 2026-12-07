import { randomUUID } from 'node:crypto';
import { and, eq, gt, inArray, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { novels, episodes } from '@/lib/db/schema';
import { getAdapter } from '@/modules/source/infra/registry';
import type { SourceSite } from '@/modules/source/domain/source-adapter';
import { createAdaptivePacer, fetchWithRetry, isRateLimitError } from './fetch-retry';
import type { JobExecutionGuard } from '@/modules/jobs/application/job-queue';
import { JobLeaseLostError } from '@/modules/jobs/domain/job-lease-lost-error';

const FETCH_DELAY_MS = 1000;

const MAX_FETCH_PER_RUN = 5000;

const FETCH_LEASE_MS = 5 * 60 * 1000;

type EpisodeRow = typeof episodes.$inferSelect;

interface EpisodeLease {
  episode: EpisodeRow;
  token: string;
}

function leaseIsAvailable(now: Date) {
  return or(
    isNull(episodes.fetchLeaseToken),
    isNull(episodes.fetchLeaseExpiresAt),
    lt(episodes.fetchLeaseExpiresAt, now)
  );
}

function activeLeaseWhere(episodeId: string, token: string, now: Date) {
  return and(
    eq(episodes.id, episodeId),
    eq(episodes.fetchLeaseToken, token),
    gt(episodes.fetchLeaseExpiresAt, now)
  );
}

function newLeaseExpiry(now: Date): Date {
  return new Date(now.getTime() + FETCH_LEASE_MS);
}

async function renewEpisodeLease(episodeId: string, token: string): Promise<void> {
  await getDb()
    .update(episodes)
    .set({
      fetchLeaseExpiresAt: newLeaseExpiry(new Date()),
      updatedAt: new Date(),
    })
    .where(and(eq(episodes.id, episodeId), eq(episodes.fetchLeaseToken, token)));
}

async function claimPendingEpisode(
  episodeId: string,
  guard?: JobExecutionGuard
): Promise<EpisodeLease | null> {
  const db = getDb();
  const now = new Date();
  const token = randomUUID();
  const update = (target: Pick<typeof db, 'update'>) =>
    target
      .update(episodes)
      .set({
        fetchStatus: 'fetching',
        fetchLeaseToken: token,
        fetchLeaseExpiresAt: newLeaseExpiry(now),
        updatedAt: now,
      })
      .where(
        and(eq(episodes.id, episodeId), eq(episodes.fetchStatus, 'pending'), leaseIsAvailable(now))
      )
      .returning();

  const [episode] = guard
    ? await db.transaction(async (tx) => {
        await guard.assertLease(tx);
        return update(tx);
      })
    : await update(db);

  return episode ? { episode, token } : null;
}

async function claimFetchedEpisode(
  episodeId: string,
  guard?: JobExecutionGuard
): Promise<EpisodeLease | null> {
  const db = getDb();
  const now = new Date();
  const token = randomUUID();
  const update = (target: Pick<typeof db, 'update'>) =>
    target
      .update(episodes)
      .set({
        fetchLeaseToken: token,
        fetchLeaseExpiresAt: newLeaseExpiry(now),
        updatedAt: now,
      })
      .where(
        and(eq(episodes.id, episodeId), eq(episodes.fetchStatus, 'fetched'), leaseIsAvailable(now))
      )
      .returning();

  const [episode] = guard
    ? await db.transaction(async (tx) => {
        await guard.assertLease(tx);
        return update(tx);
      })
    : await update(db);

  return episode ? { episode, token } : null;
}

/** Release expired claims while preserving already-fetched content and status. */
export async function recoverExpiredEpisodeLeases(
  novelId: string,
  now: Date = new Date(),
  episodeIds?: string[]
): Promise<{ pending: number; fetched: number }> {
  const db = getDb();
  const recoverableLease = leaseIsAvailable(now);
  const selected =
    episodeIds === undefined
      ? undefined
      : and(isNull(episodes.orphanedAt), selectedEpisodeIds(episodeIds));
  const [pendingRows, fetchedRows] = await Promise.all([
    db
      .update(episodes)
      .set({
        fetchStatus: 'pending',
        fetchLeaseToken: null,
        fetchLeaseExpiresAt: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(episodes.novelId, novelId),
          selected,
          or(
            eq(episodes.fetchStatus, 'failed'),
            and(eq(episodes.fetchStatus, 'fetching'), recoverableLease)
          )
        )
      )
      .returning({ id: episodes.id }),
    db
      .update(episodes)
      .set({
        fetchLeaseToken: null,
        fetchLeaseExpiresAt: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(episodes.novelId, novelId),
          selected,
          eq(episodes.fetchStatus, 'fetched'),
          isNotNull(episodes.fetchLeaseToken),
          recoverableLease
        )
      )
      .returning({ id: episodes.id }),
  ]);

  return { pending: pendingRows.length, fetched: fetchedRows.length };
}

async function assertLease(guard?: JobExecutionGuard): Promise<void> {
  await guard?.assertLease();
}

async function releasePendingEpisodeLease(episodeId: string, token: string): Promise<void> {
  await getDb()
    .update(episodes)
    .set({
      fetchStatus: 'pending',
      fetchLeaseToken: null,
      fetchLeaseExpiresAt: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(episodes.id, episodeId),
        eq(episodes.fetchStatus, 'fetching'),
        eq(episodes.fetchLeaseToken, token)
      )
    );
}

async function releaseFetchedEpisodeLease(episodeId: string, token: string): Promise<void> {
  await getDb()
    .update(episodes)
    .set({
      fetchLeaseToken: null,
      fetchLeaseExpiresAt: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(episodes.id, episodeId),
        eq(episodes.fetchStatus, 'fetched'),
        eq(episodes.fetchLeaseToken, token)
      )
    );
}

const foregroundDiscoveries = new Map<string, Promise<number>>();

export async function discoverEpisodes(
  novelId: string,
  guard?: JobExecutionGuard
): Promise<number> {
  if (guard) return (await discoverNewEpisodes(novelId, guard)).discovered;
  const inFlight = foregroundDiscoveries.get(novelId);
  if (inFlight) return inFlight;
  const discovery = discoverNewEpisodes(novelId).then(({ discovered }) => discovered);
  foregroundDiscoveries.set(novelId, discovery);
  try {
    return await discovery;
  } finally {
    foregroundDiscoveries.delete(novelId);
  }
}

export async function discoverNewEpisodes(
  novelId: string,
  guard?: JobExecutionGuard
): Promise<{ discovered: number; episodeIds: string[] }> {
  const db = getDb();

  const [novel] = await db.select().from(novels).where(eq(novels.id, novelId)).limit(1);

  if (!novel) throw new Error(`Novel not found: ${novelId}`);

  const adapter = getAdapter(novel.sourceSite as SourceSite);
  await assertLease(guard);
  const tocEntries = await adapter.fetchEpisodeList(novel.sourceId);
  if (tocEntries.length === 0) return { discovered: 0, episodeIds: [] };

  if (novel.totalEpisodes !== tocEntries.length) {
    await assertLease(guard);
    await db
      .update(novels)
      .set({ totalEpisodes: tocEntries.length, updatedAt: new Date() })
      .where(eq(novels.id, novelId));
  }

  const sourceIds = tocEntries.map((e) => e.sourceEpisodeId);
  const remoteIdSet = new Set(sourceIds);
  const localRows = await db
    .select({
      id: episodes.id,
      sourceEpisodeId: episodes.sourceEpisodeId,
      orphanedAt: episodes.orphanedAt,
    })
    .from(episodes)
    .where(eq(episodes.novelId, novelId));
  const existingSet = new Set(localRows.map((r) => r.sourceEpisodeId));

  const newlyOrphaned = localRows
    .filter((r) => !remoteIdSet.has(r.sourceEpisodeId) && !r.orphanedAt)
    .map((r) => r.id);
  const reappeared = localRows
    .filter((r) => remoteIdSet.has(r.sourceEpisodeId) && r.orphanedAt)
    .map((r) => r.id);

  if (newlyOrphaned.length > 0) {
    await assertLease(guard);
    await db
      .update(episodes)
      .set({ orphanedAt: new Date(), updatedAt: new Date() })
      .where(inArray(episodes.id, newlyOrphaned));
  }
  if (reappeared.length > 0) {
    await assertLease(guard);
    await db
      .update(episodes)
      .set({ orphanedAt: null, updatedAt: new Date() })
      .where(inArray(episodes.id, reappeared));
  }

  const toInsert = tocEntries
    .filter((entry) => !existingSet.has(entry.sourceEpisodeId))
    .map((entry) => {
      const parsedTimestamp = entry.sourceUpdatedAt ? new Date(entry.sourceUpdatedAt) : null;
      return {
        novelId,
        sourceEpisodeId: entry.sourceEpisodeId,
        episodeNumber: entry.episodeNumber,
        titleJa: entry.title,
        sourceUrl: entry.sourceUrl,
        updatedAtSource:
          parsedTimestamp && !Number.isNaN(parsedTimestamp.getTime()) ? parsedTimestamp : null,
        fetchStatus: 'pending' as const,
      };
    });

  if (toInsert.length === 0) {
    return { discovered: 0, episodeIds: [] };
  }

  await assertLease(guard);
  const inserted = await db
    .insert(episodes)
    .values(toInsert)
    .onConflictDoNothing({
      target: [episodes.novelId, episodes.sourceEpisodeId],
    })
    .returning({ id: episodes.id });

  return { discovered: inserted.length, episodeIds: inserted.map((r) => r.id) };
}

export async function resetFetchedEpisodes(novelId: string): Promise<number> {
  const db = getDb();

  const result = await db
    .update(episodes)
    .set({
      fetchStatus: 'pending',
      fetchLeaseToken: null,
      fetchLeaseExpiresAt: null,
      updatedAt: new Date(),
    })
    .where(
      and(eq(episodes.novelId, novelId), sql`${episodes.fetchStatus} IN ('fetched', 'failed')`)
    )
    .returning({ id: episodes.id });

  return result.length;
}

export async function collectEpisode(
  novelId: string,
  episodeId: string,
  guard?: JobExecutionGuard
) {
  const db = getDb();
  const where = and(eq(episodes.novelId, novelId), eq(episodes.id, episodeId));
  const status = async () =>
    (await db.select({ status: episodes.fetchStatus }).from(episodes).where(where).limit(1))[0]
      ?.status;
  const current = await status();
  if (!current || current === 'fetched') return current;
  await assertLease(guard);
  await db
    .update(episodes)
    .set({
      fetchStatus: 'pending',
      fetchLeaseToken: null,
      fetchLeaseExpiresAt: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        where,
        inArray(episodes.fetchStatus, ['failed', 'fetching']),
        leaseIsAvailable(new Date())
      )
    );
  return (await fetchAndPersistEpisode(episodeId, guard)) ? 'fetched' : await status();
}

export async function fetchAndPersistEpisode(
  episodeId: string,
  guard?: JobExecutionGuard
): Promise<boolean> {
  const db = getDb();

  await assertLease(guard);
  const lease = await claimPendingEpisode(episodeId, guard);
  if (!lease) return false;
  const { episode, token } = lease;

  try {
    const [novel] = await db.select().from(novels).where(eq(novels.id, episode.novelId)).limit(1);
    if (!novel) throw new Error(`Novel not found for episode: ${episodeId}`);

    const adapter = getAdapter(novel.sourceSite as SourceSite);
    await assertLease(guard);
    const content = await fetchWithRetry(
      () =>
        adapter.fetchEpisodeContent(novel.sourceId, {
          episodeNumber: episode.episodeNumber,
          sourceEpisodeId: episode.sourceEpisodeId,
        }),
      { label: `episode ${novel.sourceId}#${episode.episodeNumber}` }
    );

    await renewEpisodeLease(episodeId, token);
    await assertLease(guard);
    const [persisted] = await db
      .update(episodes)
      .set({
        titleJa: content.title || episode.titleJa,
        rawHtmlChecksum: content.checksum,
        rawTextJa: content.rawHtml,
        normalizedTextJa: content.normalizedText,
        prefaceJa: content.prefaceText,
        afterwordJa: content.afterwordText,
        fetchStatus: 'fetched',
        fetchLeaseToken: null,
        fetchLeaseExpiresAt: null,
        lastFetchedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(
        and(eq(episodes.fetchStatus, 'fetching'), activeLeaseWhere(episodeId, token, new Date()))
      )
      .returning({ id: episodes.id });
    if (!persisted) {
      await releasePendingEpisodeLease(episodeId, token);
      return false;
    }
    return true;
  } catch (err) {
    if (err instanceof JobLeaseLostError) {
      await releasePendingEpisodeLease(episodeId, token);
      throw err;
    }
    try {
      await assertLease(guard);
    } catch (leaseError) {
      await releasePendingEpisodeLease(episodeId, token);
      throw leaseError;
    }
    await db
      .update(episodes)
      .set({
        fetchStatus: 'failed',
        fetchLeaseToken: null,
        fetchLeaseExpiresAt: null,
        updatedAt: new Date(),
      })
      .where(
        and(eq(episodes.fetchStatus, 'fetching'), activeLeaseWhere(episodeId, token, new Date()))
      );
    await releasePendingEpisodeLease(episodeId, token);
    throw err;
  }
}

export interface ReconcileResult {
  status: 'unchanged' | 'updated' | 'failed' | 'lost_lease';
  previousChecksum: string | null;
  newChecksum: string | null;
  rateLimited?: boolean;
}

/** Existing translations are retained and may still refer to the prior source revision. */
export async function fetchAndReconcileEpisode(
  episodeId: string,
  sourceUpdatedAt?: Date,
  guard?: JobExecutionGuard
): Promise<ReconcileResult> {
  const db = getDb();

  await assertLease(guard);
  const lease = await claimFetchedEpisode(episodeId, guard);
  if (!lease) {
    const [current] = await db
      .select({ rawHtmlChecksum: episodes.rawHtmlChecksum })
      .from(episodes)
      .where(eq(episodes.id, episodeId))
      .limit(1);
    if (!current) throw new Error(`Episode not found: ${episodeId}`);
    return {
      status: 'lost_lease',
      previousChecksum: current.rawHtmlChecksum,
      newChecksum: null,
    };
  }

  const { episode, token } = lease;

  try {
    const [novel] = await db.select().from(novels).where(eq(novels.id, episode.novelId)).limit(1);
    if (!novel) throw new Error(`Novel not found for episode: ${episodeId}`);

    const adapter = getAdapter(novel.sourceSite as SourceSite);
    await assertLease(guard);
    const content = await fetchWithRetry(
      () =>
        adapter.fetchEpisodeContent(novel.sourceId, {
          episodeNumber: episode.episodeNumber,
          sourceEpisodeId: episode.sourceEpisodeId,
        }),
      { label: `reconcile ${novel.sourceId}#${episode.episodeNumber}` }
    );

    await renewEpisodeLease(episodeId, token);

    const now = new Date();
    if (content.checksum === episode.rawHtmlChecksum) {
      await assertLease(guard);
      const [persisted] = await db
        .update(episodes)
        .set({
          ...(episode.rawTextJa !== content.rawHtml ? { rawTextJa: content.rawHtml } : {}),
          ...(episode.normalizedTextJa !== content.normalizedText
            ? { normalizedTextJa: content.normalizedText }
            : {}),
          ...(episode.prefaceJa !== content.prefaceText ? { prefaceJa: content.prefaceText } : {}),
          ...(episode.afterwordJa !== content.afterwordText
            ? { afterwordJa: content.afterwordText }
            : {}),
          lastFetchedAt: now,
          fetchLeaseToken: null,
          fetchLeaseExpiresAt: null,
          ...(sourceUpdatedAt ? { updatedAtSource: sourceUpdatedAt } : {}),
          updatedAt: now,
        })
        .where(and(eq(episodes.fetchStatus, 'fetched'), activeLeaseWhere(episodeId, token, now)))
        .returning({ id: episodes.id });
      if (!persisted) {
        await releaseFetchedEpisodeLease(episodeId, token);
        return {
          status: 'lost_lease',
          previousChecksum: episode.rawHtmlChecksum,
          newChecksum: content.checksum,
        };
      }
      return {
        status: 'unchanged',
        previousChecksum: episode.rawHtmlChecksum,
        newChecksum: content.checksum,
      };
    }

    await assertLease(guard);
    const [persisted] = await db
      .update(episodes)
      .set({
        titleJa: content.title || episode.titleJa,
        rawHtmlChecksum: content.checksum,
        rawTextJa: content.rawHtml,
        normalizedTextJa: content.normalizedText,
        prefaceJa: content.prefaceText,
        afterwordJa: content.afterwordText,
        fetchStatus: 'fetched',
        lastFetchedAt: now,
        fetchLeaseToken: null,
        fetchLeaseExpiresAt: null,
        ...(sourceUpdatedAt ? { updatedAtSource: sourceUpdatedAt } : {}),
        updatedAt: now,
      })
      .where(and(eq(episodes.fetchStatus, 'fetched'), activeLeaseWhere(episodeId, token, now)))
      .returning({ id: episodes.id });

    if (!persisted) {
      await releaseFetchedEpisodeLease(episodeId, token);
      return {
        status: 'lost_lease',
        previousChecksum: episode.rawHtmlChecksum,
        newChecksum: content.checksum,
      };
    }

    return {
      status: 'updated',
      previousChecksum: episode.rawHtmlChecksum,
      newChecksum: content.checksum,
    };
  } catch (err) {
    if (err instanceof JobLeaseLostError) {
      await releaseFetchedEpisodeLease(episodeId, token);
      throw err;
    }
    try {
      await assertLease(guard);
    } catch (leaseError) {
      await releaseFetchedEpisodeLease(episodeId, token);
      throw leaseError;
    }
    const now = new Date();
    const [released] = await db
      .update(episodes)
      .set({
        fetchLeaseToken: null,
        fetchLeaseExpiresAt: null,
        updatedAt: now,
      })
      .where(and(eq(episodes.fetchStatus, 'fetched'), activeLeaseWhere(episodeId, token, now)))
      .returning({ id: episodes.id });
    if (!released) {
      await releaseFetchedEpisodeLease(episodeId, token);
    }
    return {
      status: released ? 'failed' : 'lost_lease',
      previousChecksum: episode.rawHtmlChecksum,
      newChecksum: null,
      rateLimited: released ? isRateLimitError(err) : undefined,
    };
  }
}

async function markReconcileTimestampUnchanged(
  episodeId: string,
  sourceUpdatedAt: Date,
  guard?: JobExecutionGuard
): Promise<boolean> {
  const db = getDb();
  await assertLease(guard);
  const lease = await claimFetchedEpisode(episodeId);
  if (!lease) return false;

  const now = new Date();
  try {
    await assertLease(guard);
  } catch (error) {
    await releaseFetchedEpisodeLease(episodeId, lease.token);
    throw error;
  }
  const [persisted] = await db
    .update(episodes)
    .set({
      lastFetchedAt: now,
      updatedAtSource: sourceUpdatedAt,
      fetchLeaseToken: null,
      fetchLeaseExpiresAt: null,
      updatedAt: now,
    })
    .where(and(eq(episodes.fetchStatus, 'fetched'), activeLeaseWhere(episodeId, lease.token, now)))
    .returning({ id: episodes.id });

  if (!persisted) {
    await releaseFetchedEpisodeLease(episodeId, lease.token);
    return false;
  }
  return true;
}

export function sourceTimestampUnchanged(
  upstream: string | null | undefined,
  stored: Date | null
): boolean {
  if (!upstream) return false;
  const upstreamTime = Date.parse(upstream);
  if (Number.isNaN(upstreamTime)) return false;
  if (!stored) return false;
  return upstreamTime === stored.getTime();
}

export async function reingestNovelByChecksum(
  novelId: string,
  onProgress?: (progress: {
    processed: number;
    total: number;
    unchanged: number;
    updated: number;
    failed: number;
    currentEpisodeId: string;
  }) => Promise<void> | void,
  guard?: JobExecutionGuard
): Promise<{
  unchanged: number;
  updated: number;
  failed: number;
  total: number;
  skippedByMetadata?: boolean;
}> {
  const db = getDb();

  const [novel] = await db.select().from(novels).where(eq(novels.id, novelId)).limit(1);
  if (!novel) throw new Error(`Novel not found: ${novelId}`);

  await assertLease(guard);
  await recoverExpiredEpisodeLeases(novelId);

  const rows = await db
    .select({
      id: episodes.id,
      sourceEpisodeId: episodes.sourceEpisodeId,
      lastFetchedAt: episodes.lastFetchedAt,
      updatedAtSource: episodes.updatedAtSource,
    })
    .from(episodes)
    .where(and(eq(episodes.novelId, novelId), eq(episodes.fetchStatus, 'fetched')))
    .orderBy(episodes.episodeNumber);

  const total = rows.length;

  if (total > 0) {
    try {
      const adapter = getAdapter(novel.sourceSite as SourceSite);
      await assertLease(guard);
      const meta = await adapter.fetchNovelMetadata(novel.sourceId);
      const upstreamUpdated = meta.lastUpdatedAt ? new Date(meta.lastUpdatedAt).getTime() : null;
      const localNewest = rows.reduce((max, r) => {
        const t = r.lastFetchedAt ? r.lastFetchedAt.getTime() : 0;
        return t > max ? t : max;
      }, 0);
      if (upstreamUpdated != null && localNewest > 0 && upstreamUpdated <= localNewest) {
        await assertLease(guard);
        await db
          .update(novels)
          .set({ lastSourceSyncAt: new Date(), updatedAt: new Date() })
          .where(eq(novels.id, novelId));
        await assertLease(guard);
        await onProgress?.({
          processed: total,
          total,
          unchanged: total,
          updated: 0,
          failed: 0,
          currentEpisodeId: rows[0].id,
        });
        return { unchanged: total, updated: 0, failed: 0, total, skippedByMetadata: true };
      }
    } catch {
      await assertLease(guard);
    }
  }

  let tocBySourceId = new Map<string, string | null | undefined>();
  try {
    const adapter = getAdapter(novel.sourceSite as SourceSite);
    await assertLease(guard);
    const toc = await adapter.fetchEpisodeList(novel.sourceId);
    tocBySourceId = new Map(toc.map((e) => [e.sourceEpisodeId, e.sourceUpdatedAt]));
  } catch {
    await assertLease(guard);
  }

  let unchanged = 0;
  let updated = 0;
  let failed = 0;
  let skippedBySourceTimestamp = 0;
  const pacer = createAdaptivePacer(FETCH_DELAY_MS);

  for (const [index, ep] of rows.entries()) {
    const upstreamTimestamp = tocBySourceId.get(ep.sourceEpisodeId);
    if (sourceTimestampUnchanged(upstreamTimestamp, ep.updatedAtSource)) {
      const sourceUpdatedAt = new Date(upstreamTimestamp!);
      const persisted = await markReconcileTimestampUnchanged(ep.id, sourceUpdatedAt, guard);
      unchanged += 1;
      if (persisted) skippedBySourceTimestamp += 1;
      await assertLease(guard);
      await onProgress?.({
        processed: index + 1,
        total,
        unchanged,
        updated,
        failed,
        currentEpisodeId: ep.id,
      });
      continue;
    }

    const parsedTimestamp = upstreamTimestamp ? new Date(upstreamTimestamp) : undefined;
    const sourceUpdatedAt =
      parsedTimestamp && !Number.isNaN(parsedTimestamp.getTime()) ? parsedTimestamp : undefined;
    const result = await fetchAndReconcileEpisode(ep.id, sourceUpdatedAt, guard);

    if (result.status === 'unchanged') unchanged += 1;
    else if (result.status === 'updated') updated += 1;
    else if (result.status === 'failed') failed += 1;
    else unchanged += 1;

    if (result.status === 'failed' && result.rateLimited) {
      pacer.onRateLimited();
    } else if (result.status !== 'failed') {
      pacer.onSuccess();
    }

    await assertLease(guard);
    await onProgress?.({
      processed: index + 1,
      total,
      unchanged,
      updated,
      failed,
      currentEpisodeId: ep.id,
    });

    if (index < rows.length - 1) {
      await new Promise((resolve) => setTimeout(resolve, pacer.currentDelayMs()));
    }
  }

  if (skippedBySourceTimestamp > 0 && skippedBySourceTimestamp === total) {
    await assertLease(guard);
    await db
      .update(novels)
      .set({ lastSourceSyncAt: new Date(), updatedAt: new Date() })
      .where(eq(novels.id, novelId));
  }

  return { unchanged, updated, failed, total };
}

function selectedEpisodeIds(ids: string[]) {
  return sql`${episodes.id} in (select value::uuid from jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))`;
}

export async function fetchPendingEpisodes(
  novelId: string,
  limit: number = 5,
  onProgress?: (progress: {
    processed: number;
    total: number;
    fetched: number;
    failed: number;
    currentEpisodeId: string;
  }) => Promise<void> | void,
  guard?: JobExecutionGuard,
  episodeIds?: string[]
): Promise<{ fetched: number; failed: number; total: number }> {
  const db = getDb();

  await assertLease(guard);
  await recoverExpiredEpisodeLeases(novelId, undefined, episodeIds);

  const effectiveLimit = Math.max(1, Math.min(limit, MAX_FETCH_PER_RUN));

  const pending = await db
    .select({ id: episodes.id })
    .from(episodes)
    .where(
      and(
        eq(episodes.novelId, novelId),
        eq(episodes.fetchStatus, 'pending'),
        episodeIds === undefined
          ? undefined
          : and(isNull(episodes.orphanedAt), selectedEpisodeIds(episodeIds))
      )
    )
    .orderBy(episodes.episodeNumber)
    .limit(episodeIds?.length ?? effectiveLimit);

  let fetched = 0;
  let failed = 0;
  const total = pending.length;
  const pacer = createAdaptivePacer(FETCH_DELAY_MS);

  for (const [index, ep] of pending.entries()) {
    try {
      const claimedAndFetched = await fetchAndPersistEpisode(ep.id, guard);
      if (claimedAndFetched) {
        fetched++;
        pacer.onSuccess();
      }
    } catch (err) {
      await assertLease(guard);
      failed++;
      if (isRateLimitError(err)) pacer.onRateLimited();
    }

    await assertLease(guard);
    await onProgress?.({
      processed: index + 1,
      total,
      fetched,
      failed,
      currentEpisodeId: ep.id,
    });

    if (index < pending.length - 1) {
      await new Promise((resolve) => setTimeout(resolve, pacer.currentDelayMs()));
    }
  }

  return { fetched, failed, total };
}
