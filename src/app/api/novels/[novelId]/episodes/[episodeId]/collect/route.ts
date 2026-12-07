import { NextRequest, NextResponse } from 'next/server';
import { rateLimit } from '@/lib/rate-limit';
import { isValidUuid } from '@/lib/validation';
import { apiError } from '@/lib/api-error';
import { collectEpisode } from '@/modules/catalog/application/ingest-episodes';

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ novelId: string; episodeId: string }> }
) {
  const limited = await rateLimit(request, { limit: 10, windowSeconds: 60 }, 'collect-episode');
  if (limited) return limited;
  const { novelId, episodeId } = await params;
  if (!isValidUuid(novelId) || !isValidUuid(episodeId))
    return NextResponse.json({ error: 'Invalid ID' }, { status: 400 });
  try {
    const status = await collectEpisode(novelId, episodeId);
    if (!status) return NextResponse.json({ error: 'Episode not found' }, { status: 404 });
    return NextResponse.json(
      { status },
      { status: status === 'fetching' ? 202 : status === 'fetched' ? 200 : 409 }
    );
  } catch (error) {
    return apiError(error, 'Could not collect episode');
  }
}
