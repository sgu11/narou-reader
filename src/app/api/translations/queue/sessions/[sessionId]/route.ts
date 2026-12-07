import { NextRequest, NextResponse } from 'next/server';
import { isValidUuid } from '@/lib/validation';
import { queuePageSchema } from '@/modules/translation/api/queue-schemas';
import { getTranslationQueueChildren } from '@/modules/translation/application/translation-queue';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ sessionId: string }> }
) {
  const { sessionId } = await params;
  const query = queuePageSchema.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!isValidUuid(sessionId) || !query.success)
    return NextResponse.json({ error: 'Invalid session page' }, { status: 400 });
  const data = await getTranslationQueueChildren(
    sessionId,
    query.data.limit ?? 50,
    query.data.offset ?? null
  );
  if (!data) return NextResponse.json({ error: 'Session is no longer active' }, { status: 404 });
  return NextResponse.json(data, { headers: { 'Cache-Control': 'private, no-store' } });
}
