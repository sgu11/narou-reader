import { listUntranslatedEpisodes } from '@/modules/translation/application/untranslated-episodes';
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/db/client';
import { acquireRequestDeduplicationLock } from '@/lib/request-dedupe';
import {
  requestMissingTranslation,
  EpisodeAlreadyScheduledError,
} from '@/modules/translation/application/request-translation';
import {
  ActiveTranslationSessionError,
  NoUntranslatedEpisodesError,
  createTranslationSession,
} from '@/modules/translation/application/translation-sessions';
import { rateLimit } from '@/lib/rate-limit';
import { isValidUuid } from '@/lib/validation';

const RATE_LIMIT = { limit: 2, windowSeconds: 60 };

/** Multi-episode batches share rolling context in a session. A single episode runs as a standalone job. */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ novelId: string }> }
) {
  const limited = await rateLimit(request, RATE_LIMIT, 'bulk-translate');
  if (limited) return limited;

  const { novelId } = await params;
  if (!isValidUuid(novelId)) {
    return NextResponse.json({ error: 'Invalid novel ID' }, { status: 400 });
  }

  const limitParam = request.nextUrl.searchParams.get('limit');
  const limit = limitParam === null ? 10 : Number(limitParam);
  if (
    (limitParam !== null && !/^\d+$/.test(limitParam)) ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 50
  ) {
    return NextResponse.json({ error: 'Limit must be an integer from 1 to 50' }, { status: 400 });
  }

  const dedupe = await acquireRequestDeduplicationLock({
    scope: `bulk-translate-all:${novelId}`,
    ttlMs: 10_000,
  });
  if (!dedupe.acquired) {
    return NextResponse.json({ error: 'Bulk translation was requested recently' }, { status: 409 });
  }

  const db = getDb();

  const fetched = await listUntranslatedEpisodes(db, novelId, Math.min(2, limit));

  if (fetched.length === 0) {
    return NextResponse.json({ queued: 0, message: 'No untranslated episodes found' });
  }

  if (fetched.length === 1) {
    try {
      const receipt = await requestMissingTranslation(fetched[0].id);
      if (receipt.reused) return NextResponse.json({ queued: 0, total: 0, reused: true });
      return NextResponse.json({ queued: 1, failed: 0, total: 1 }, { status: 202 });
    } catch (error) {
      if (error instanceof EpisodeAlreadyScheduledError)
        return NextResponse.json({ queued: 0, code: 'active_session' }, { status: 409 });
      throw error;
    }
  }

  try {
    const { sessionId, total } = await createTranslationSession(novelId, { missingLimit: limit });
    return NextResponse.json(
      {
        novelId,
        queued: total,
        failed: 0,
        total,
        sessionId,
      },
      { status: 202 }
    );
  } catch (error) {
    if (error instanceof ActiveTranslationSessionError) {
      return NextResponse.json(
        {
          novelId,
          queued: 0,
          failed: 0,
          total: 0,
          sessionId: error.sessionId,
          code: 'active_session',
          error: 'An active translation session already exists for this novel',
        },
        { status: 409 }
      );
    }
    if (error instanceof NoUntranslatedEpisodesError) {
      return NextResponse.json({ queued: 0, total: 0, message: 'No untranslated episodes found' });
    }
    throw error;
  }
}
