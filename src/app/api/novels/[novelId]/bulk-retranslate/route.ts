import { NextRequest, NextResponse } from 'next/server';
import { eq, and, sql } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { acquireRequestDeduplicationLock } from '@/lib/request-dedupe';
import { episodes, translationSessions } from '@/lib/db/schema';
import { rateLimit } from '@/lib/rate-limit';
import { isValidUuid } from '@/lib/validation';
import {
  ActiveTranslationSessionError,
  NoUntranslatedEpisodesError,
  createTranslationSession,
} from '@/modules/translation/application/translation-sessions';

const RATE_LIMIT = { limit: 1, windowSeconds: 60 };

/** With scope=paragraph-shortfall, an active session returns 409 even if it claimed the last matching episode. */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ novelId: string }> }
) {
  const limited = await rateLimit(request, RATE_LIMIT, 'bulk-retranslate');
  if (limited) return limited;

  const { novelId } = await params;
  if (!isValidUuid(novelId)) {
    return NextResponse.json({ error: 'Invalid novel ID' }, { status: 400 });
  }
  const scope = request.nextUrl.searchParams.get('scope');
  if (scope !== null && scope !== 'paragraph-shortfall') {
    return NextResponse.json({ error: 'Invalid re-translation scope' }, { status: 400 });
  }
  const shortfallOnly = scope === 'paragraph-shortfall';

  const db = getDb();

  const [existingSession] = await db
    .select({ id: translationSessions.id, modelName: translationSessions.modelName })
    .from(translationSessions)
    .where(and(eq(translationSessions.novelId, novelId), eq(translationSessions.status, 'active')))
    .limit(1);

  if (existingSession) {
    if (shortfallOnly) return activeSessionConflict();
    return NextResponse.json(
      {
        novelId,
        queued: 0,
        total: 0,
        reused: true,
        targetModel: existingSession.modelName,
        sessionId: existingSession.id,
        message: 'Active session already exists — reusing it',
      },
      { status: 200 }
    );
  }

  const precheckedEpisodeIds = shortfallOnly
    ? []
    : (
        await db
          .select({ id: episodes.id, episodeNumber: episodes.episodeNumber })
          .from(episodes)
          .where(
            and(
              eq(episodes.novelId, novelId),
              eq(episodes.fetchStatus, 'fetched'),
              sql`EXISTS (
          SELECT 1 FROM translations t
          WHERE t.episode_id = ${episodes.id}
            AND t.target_language = 'ko'
            AND t.status = 'available'
        )`
            )
          )
          .orderBy(episodes.episodeNumber)
      ).map(({ id }) => id);
  const precheckTotal = precheckedEpisodeIds.length;

  if (!shortfallOnly && precheckTotal === 0) {
    return NextResponse.json({
      queued: 0,
      message: 'No translated episodes found to re-translate',
    });
  }

  const dedupe = await acquireRequestDeduplicationLock({
    scope: `bulk-retranslate:${novelId}`,
    ttlMs: 10_000,
  });
  if (!dedupe.acquired) {
    return NextResponse.json({ error: 'Re-translation was requested recently' }, { status: 409 });
  }

  let sessionId: string;
  let modelName: string;
  let total = precheckTotal;
  try {
    const created = await createTranslationSession(
      novelId,
      shortfallOnly ? { shortfallOnly: true } : precheckedEpisodeIds
    );
    sessionId = created.sessionId;
    modelName = created.modelName;
    if (typeof created.total === 'number') total = created.total;
  } catch (error) {
    if (error instanceof NoUntranslatedEpisodesError) {
      if (shortfallOnly) return NextResponse.json({ total: 0, queued: 0 });
      return NextResponse.json({
        queued: 0,
        message: 'No translated episodes found to re-translate',
      });
    }
    if (error instanceof ActiveTranslationSessionError) {
      if (shortfallOnly) return activeSessionConflict();
      let targetModel = error.modelName;
      if (!targetModel && error.sessionId) {
        const [active] = await db
          .select({ modelName: translationSessions.modelName })
          .from(translationSessions)
          .where(eq(translationSessions.id, error.sessionId))
          .limit(1);
        targetModel = active?.modelName;
      }
      return NextResponse.json(
        {
          novelId,
          queued: 0,
          total: 0,
          reused: true,
          targetModel: targetModel ?? '',
          sessionId: error.sessionId,
          message: 'Active session already exists — reusing it',
        },
        { status: 200 }
      );
    }
    throw error;
  }

  return NextResponse.json(
    {
      novelId,
      total,
      targetModel: modelName,
      sessionId,
      message: `Re-translating ${total} episodes with ${modelName}`,
    },
    { status: 202 }
  );
}

function activeSessionConflict() {
  return NextResponse.json(
    { code: 'active_session', error: 'This novel already has an active translation session.' },
    { status: 409 }
  );
}
