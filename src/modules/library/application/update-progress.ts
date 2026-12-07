import { eq, and, gte, isNull, lte, sql } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { readingProgress, readingEvents, episodes } from '@/lib/db/schema';
import { GUEST_OFFLINE_PROFILE_KEY } from '@/lib/offline/profile';
import { resolveUserContext } from '@/modules/identity/application/resolve-user-context';
import type { UpdateProgressInput } from '../api/schemas';

const EVENT_DEDUPE_WINDOW_MS = 60_000;

export class EpisodeNotFoundError extends Error {
  constructor() {
    super('Episode not found');
    this.name = 'EpisodeNotFoundError';
  }
}

export class ProgressProfileMismatchError extends Error {
  constructor() {
    super('Active profile changed');
    this.name = 'ProgressProfileMismatchError';
  }
}

export async function dismissContinueReading(
  novelId: string,
  expectedProfileKey: string | null
): Promise<void> {
  const { userId, authStrategy } = await resolveUserContext();
  const profileKey = authStrategy === 'profile' ? userId : GUEST_OFFLINE_PROFILE_KEY;
  if (expectedProfileKey !== profileKey) throw new ProgressProfileMismatchError();

  await getDb()
    .update(readingProgress)
    .set({ continueHiddenAt: sql`clock_timestamp()` })
    .where(
      and(
        eq(readingProgress.userId, userId),
        eq(readingProgress.novelId, novelId),
        isNull(readingProgress.continueHiddenAt)
      )
    );
}

export async function updateReadingProgress(
  input: UpdateProgressInput,
  expectedProfileKey?: string | null
): Promise<void> {
  const { userId, authStrategy } = await resolveUserContext();
  const profileKey = authStrategy === 'profile' ? userId : GUEST_OFFLINE_PROFILE_KEY;
  if (expectedProfileKey != null && expectedProfileKey !== profileKey) {
    throw new ProgressProfileMismatchError();
  }
  const db = getDb();

  const [episode] = await db
    .select({ id: episodes.id, novelId: episodes.novelId })
    .from(episodes)
    .where(eq(episodes.id, input.episodeId))
    .limit(1);

  if (!episode) {
    throw new EpisodeNotFoundError();
  }

  const now = new Date();

  const clientTime = input.clientUpdatedAt ? new Date(input.clientUpdatedAt) : null;
  const effectiveReadAt = clientTime && clientTime < now ? clientTime : now;

  const persistedProgress = await db
    .insert(readingProgress)
    .values({
      userId,
      novelId: episode.novelId,
      currentEpisodeId: input.episodeId,
      currentLanguage: input.language,
      scrollAnchor: input.scrollAnchor ?? null,
      progressPercent: input.progressPercent ?? null,
      lastReadAt: effectiveReadAt,
    })
    .onConflictDoUpdate({
      target: [readingProgress.userId, readingProgress.novelId],
      set: {
        currentEpisodeId: input.episodeId,
        currentLanguage: input.language,
        scrollAnchor: input.scrollAnchor ?? null,
        progressPercent: input.progressPercent ?? null,
        lastReadAt: effectiveReadAt,
        continueHiddenAt: sql`case
          when ${readingProgress.continueHiddenAt} < excluded.last_read_at then null
          else ${readingProgress.continueHiddenAt} end`,
        updatedAt: now,
      },
      setWhere: clientTime ? lte(readingProgress.lastReadAt, effectiveReadAt) : undefined,
    })
    .returning({ id: readingProgress.id });

  if (persistedProgress.length === 0) return;
  await recordReadingEvent(userId, episode.novelId, input.episodeId, now);
}

async function recordReadingEvent(
  userId: string,
  novelId: string,
  episodeId: string,
  now: Date
): Promise<void> {
  const db = getDb();
  await db.transaction(async (tx) => {
    // A PostgreSQL unique index cannot enforce a moving time window.
    // Serialize the dedupe check and insert per user and episode.
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${userId}), hashtext(${episodeId}))`
    );

    const windowStart = new Date(now.getTime() - EVENT_DEDUPE_WINDOW_MS);
    const [recentEventInDedupeWindow] = await tx
      .select({ id: readingEvents.id })
      .from(readingEvents)
      .where(
        and(
          eq(readingEvents.userId, userId),
          eq(readingEvents.episodeId, episodeId),
          gte(readingEvents.createdAt, windowStart)
        )
      )
      .limit(1);

    if (recentEventInDedupeWindow) return;

    await tx
      .insert(readingEvents)
      .values({
        userId,
        novelId,
        episodeId,
        eventKind: 'opened',
        createdAt: now,
      })
      .onConflictDoNothing();
  });
}
