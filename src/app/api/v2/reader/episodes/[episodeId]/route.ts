import { isValidUuid } from '@/lib/validation';
import { getReaderEpisode } from '@/modules/v2/application/get-reader-episode';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ episodeId: string }> }
) {
  const { episodeId } = await params;
  if (!isValidUuid(episodeId)) {
    return Response.json({ error: 'Invalid episode ID' }, { status: 400 });
  }

  const primary = new URL(request.url).searchParams.get('primary') ?? undefined;
  const payload = await getReaderEpisode(episodeId.toLowerCase(), primary);
  if (!payload) return Response.json({ error: 'Episode not found' }, { status: 404 });
  return Response.json(payload, { headers: { 'Cache-Control': 'no-store' } });
}
