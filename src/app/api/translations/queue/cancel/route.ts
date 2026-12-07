import { NextRequest, NextResponse } from 'next/server';
import { rateLimit } from '@/lib/rate-limit';
import { cancelQueueSchema } from '@/modules/translation/api/queue-schemas';
import { cancelTranslationQueue } from '@/modules/translation/application/cancel-translation-queue';

export async function POST(request: NextRequest) {
  const limited = await rateLimit(
    request,
    { limit: 30, windowSeconds: 60 },
    'translation-queue-cancel'
  );
  if (limited) return limited;
  if (
    request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json'
  ) {
    return NextResponse.json({ error: 'Expected JSON' }, { status: 415 });
  }
  const parsed = cancelQueueSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success)
    return NextResponse.json({ error: 'Invalid cancellation selection' }, { status: 400 });
  return NextResponse.json(await cancelTranslationQueue(parsed.data));
}
