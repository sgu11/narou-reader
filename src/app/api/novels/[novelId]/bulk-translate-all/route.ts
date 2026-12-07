import { listUntranslatedEpisodes } from '@/modules/translation/application/untranslated-episodes';
import { NextRequest, NextResponse } from 'next/server';
import { eq, and } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { acquireRequestDeduplicationLock } from '@/lib/request-dedupe';
import { translationSessions } from '@/lib/db/schema';
import { rateLimit } from '@/lib/rate-limit';
import { isValidUuid } from '@/lib/validation';
import {
  ActiveTranslationSessionError,
  NoUntranslatedEpisodesError,
  createTranslationSession,
} from '@/modules/translation/application/translation-sessions';

const RATE_LIMIT = { limit: 1, windowSeconds: 60 };

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ novelId: string }> }
) {
  const limited = await rateLimit(request, RATE_LIMIT, 'bulk-translate-all');
  if (limited) return limited;

  const { novelId } = await params;
  if (!isValidUuid(novelId)) {
    return NextResponse.json({ error: 'Invalid novel ID' }, { status: 400 });
  }

  const db = getDb();

  const untranslated = await listUntranslatedEpisodes(db, novelId, 1);

  if (untranslated.length === 0) {
    return NextResponse.json({ queued: 0, message: 'No untranslated episodes found' });
  }

  const dedupe = await acquireRequestDeduplicationLock({
    scope: `bulk-translate-all:${novelId}`,
    ttlMs: 10_000,
  });
  if (!dedupe.acquired) {
    return NextResponse.json({ error: 'Bulk translation was requested recently' }, { status: 409 });
  }

  const [existingSession] = await db
    .select({ id: translationSessions.id })
    .from(translationSessions)
    .where(and(eq(translationSessions.novelId, novelId), eq(translationSessions.status, 'active')))
    .limit(1);

  if (existingSession) {
    return NextResponse.json(
      {
        novelId,
        queued: 0,
        total: 0,
        reused: true,
        sessionId: existingSession.id,
        message: 'Active session already exists — reusing it',
      },
      { status: 200 }
    );
  }

  let total: number;

  let sessionId: string;
  try {
    ({ sessionId, total } = await createTranslationSession(novelId, { missingLimit: 'all' }));
  } catch (error) {
    if (error instanceof ActiveTranslationSessionError) {
      return NextResponse.json(
        {
          novelId,
          queued: 0,
          total: 0,
          reused: true,
          sessionId: error.sessionId,
          message: 'Active session already exists — reusing it',
        },
        { status: 200 }
      );
    }
    if (error instanceof NoUntranslatedEpisodesError) {
      return NextResponse.json({ queued: 0, total: 0, message: 'No untranslated episodes found' });
    }
    throw error;
  }

  return NextResponse.json(
    {
      novelId,
      total,
      sessionId,
      message:
        'Translation session created — episodes will be translated sequentially with context chaining',
    },
    { status: 202 }
  );
}
