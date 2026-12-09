import { isValidUuid } from '@/lib/validation';
import { getNovelDetail } from '@/modules/v2/application/get-novel-detail';

export async function GET(_request: Request, { params }: { params: Promise<{ novelId: string }> }) {
  const { novelId } = await params;
  if (!isValidUuid(novelId)) {
    return Response.json({ error: 'Invalid novel ID' }, { status: 400 });
  }

  const payload = await getNovelDetail(novelId.toLowerCase());
  if (!payload) return Response.json({ error: 'Novel not found' }, { status: 404 });
  return Response.json(payload, { headers: { 'Cache-Control': 'no-store' } });
}
