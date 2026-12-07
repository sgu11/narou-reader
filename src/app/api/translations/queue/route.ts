import { NextRequest, NextResponse } from 'next/server';
import { queuePageSchema } from '@/modules/translation/api/queue-schemas';
import { getTranslationQueue } from '@/modules/translation/application/translation-queue';

export async function GET(request: NextRequest) {
  const query = queuePageSchema.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!query.success) return NextResponse.json({ error: 'Invalid queue page' }, { status: 400 });
  const data = await getTranslationQueue(query.data.limit ?? 50, query.data.offset ?? 0);
  return NextResponse.json(data, { headers: { 'Cache-Control': 'private, no-store' } });
}
