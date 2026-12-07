import { NextRequest, NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { novels } from '@/lib/db/schema';
import { apiError } from '@/lib/api-error';
import { rateLimit } from '@/lib/rate-limit';
import { isValidUuid } from '@/lib/validation';
import {
  ActiveTranslationSessionError,
  NoUntranslatedEpisodesError,
  createTranslationSession,
} from '@/modules/translation/application/translation-sessions';

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ novelId: string }> }
) {
  const { novelId } = await params;
  const code = request.nextUrl.searchParams.get('code');
  if (!isValidUuid(novelId) || !code || !/^[A-Z][A-Z0-9_]{0,79}$/.test(code)) {
    return NextResponse.json({ error: 'Invalid novel ID or warning code' }, { status: 400 });
  }
  const limited = await rateLimit(request, { limit: 6, windowSeconds: 60 }, 'quality-retranslate');
  if (limited) return limited;

  try {
    const [novel] = await getDb()
      .select({ id: novels.id })
      .from(novels)
      .where(eq(novels.id, novelId));
    if (!novel) return NextResponse.json({ error: 'Novel not found' }, { status: 404 });
    const { sessionId, total } = await createTranslationSession(novelId, {
      qualityWarningCode: code,
    });
    return NextResponse.json({ sessionId, queued: total }, { status: 202 });
  } catch (error) {
    if (error instanceof ActiveTranslationSessionError) {
      return NextResponse.json({ code: 'active_session' }, { status: 409 });
    }
    if (error instanceof NoUntranslatedEpisodesError) return NextResponse.json({ queued: 0 });
    return apiError(error, 'Quality re-translation request failed');
  }
}
