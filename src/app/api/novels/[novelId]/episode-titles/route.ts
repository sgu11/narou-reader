import { NextRequest, NextResponse } from 'next/server';
import { eq, and } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { episodes, titleTranslationCache } from '@/lib/db/schema';
import { rateLimit } from '@/lib/rate-limit';
import { buildScopedTitleCacheKey } from '@/lib/translate-cache';
import { isValidUuid } from '@/lib/validation';

const RATE_LIMIT = { limit: 30, windowSeconds: 60 };

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ novelId: string }> }
) {
  const limited = await rateLimit(request, RATE_LIMIT, 'episode-title-override');
  if (limited) return limited;

  const { novelId } = await params;
  if (!isValidUuid(novelId)) {
    return NextResponse.json({ error: 'Invalid novel ID' }, { status: 400 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });
  }
  const { episodeId, titleKo } = body as { episodeId?: unknown; titleKo?: unknown };
  if (typeof episodeId !== 'string' || !isValidUuid(episodeId)) {
    return NextResponse.json({ error: 'Invalid episodeId' }, { status: 400 });
  }
  if (typeof titleKo !== 'string') {
    return NextResponse.json({ error: 'titleKo must be a string' }, { status: 400 });
  }
  const trimmed = titleKo.trim();
  if (!trimmed) {
    return NextResponse.json({ error: 'titleKo is empty' }, { status: 400 });
  }
  if (trimmed.length > 500) {
    return NextResponse.json({ error: 'titleKo exceeds 500 chars' }, { status: 400 });
  }

  const db = getDb();
  const [episode] = await db
    .select({ id: episodes.id, titleJa: episodes.titleJa })
    .from(episodes)
    .where(and(eq(episodes.id, episodeId), eq(episodes.novelId, novelId)))
    .limit(1);

  if (!episode) {
    return NextResponse.json({ error: 'Episode not found' }, { status: 404 });
  }
  if (!episode.titleJa) {
    return NextResponse.json({ error: 'Episode has no JA title' }, { status: 400 });
  }

  await db
    .insert(titleTranslationCache)
    .values({ titleJa: buildScopedTitleCacheKey(novelId, episode.titleJa), titleKo: trimmed })
    .onConflictDoUpdate({
      target: titleTranslationCache.titleJa,
      set: { titleKo: trimmed },
    });

  return NextResponse.json({ titleJa: episode.titleJa, titleKo: trimmed });
}
