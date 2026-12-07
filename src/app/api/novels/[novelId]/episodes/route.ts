import { NextRequest, NextResponse } from 'next/server';
import { getNovelById, getEpisodesByNovelId } from '@/modules/catalog/application/get-novel';
import { isValidUuid } from '@/lib/validation';
import { rateLimit } from '@/lib/rate-limit';
import { logger } from '@/lib/logger';
import { discoverEpisodes } from '@/modules/catalog/application/ingest-episodes';

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ novelId: string }> }
) {
  const { novelId } = await params;
  if (!isValidUuid(novelId)) {
    return NextResponse.json({ error: 'Invalid novel ID' }, { status: 400 });
  }

  const novel = await getNovelById(novelId);
  if (!novel) {
    return NextResponse.json({ error: 'Novel not found' }, { status: 404 });
  }

  const result = await getEpisodesByNovelId(novelId);
  return NextResponse.json({
    novelId,
    episodes: result.episodes,
    totalCount: result.totalCount,
  });
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ novelId: string }> }
) {
  const limited = await rateLimit(
    request,
    { limit: 12, windowSeconds: 60 },
    'discover-episode-list'
  );
  if (limited) return limited;
  const { novelId } = await params;
  if (!isValidUuid(novelId))
    return NextResponse.json({ error: 'Invalid novel ID' }, { status: 400 });
  try {
    if (!(await getNovelById(novelId))) {
      return NextResponse.json({ error: 'Novel not found' }, { status: 404 });
    }
    const known = await getEpisodesByNovelId(novelId);
    if (known.totalCount > 0 && request.nextUrl.searchParams.get('refresh') !== '1')
      return NextResponse.json(known);
    await discoverEpisodes(novelId);
    return NextResponse.json(await getEpisodesByNovelId(novelId));
  } catch (error) {
    logger.warn('Could not discover novel episode list', {
      novelId,
      error: error instanceof Error ? error.message : 'Unknown error',
    });
    return NextResponse.json({ error: 'Could not load episode list' }, { status: 502 });
  }
}
