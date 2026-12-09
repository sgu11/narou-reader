import type { NextRequest } from 'next/server';
import { apiError } from '@/lib/api-error';
import { rateLimit } from '@/lib/rate-limit';
import { isValidUuid } from '@/lib/validation';
import { markEpisodesChecked } from '@/modules/library/application/subscribe';
import { v2EpisodeListCheckInputSchema } from '@/modules/v2/api/schemas';

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ novelId: string }> }
) {
  const limited = await rateLimit(request, { limit: 60, windowSeconds: 60 }, 'v2-episodes-checked');
  if (limited) return limited;
  const { novelId } = await params;
  if (!isValidUuid(novelId)) return Response.json({ error: 'Invalid novel ID' }, { status: 400 });
  if (
    request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !==
    'application/json'
  ) {
    return Response.json({ error: 'Expected JSON body' }, { status: 415 });
  }
  const input = v2EpisodeListCheckInputSchema.safeParse(await request.json().catch(() => null));
  if (!input.success) {
    return Response.json({ error: 'Invalid episode count' }, { status: 400 });
  }

  try {
    return Response.json({ changed: await markEpisodesChecked(novelId, input.data.totalEpisodes) });
  } catch (error) {
    return apiError(error, 'Could not mark the episode list checked');
  }
}
