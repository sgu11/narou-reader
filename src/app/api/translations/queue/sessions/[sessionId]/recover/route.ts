import { NextRequest, NextResponse } from 'next/server';
import { rateLimit } from '@/lib/rate-limit';
import { isValidUuid } from '@/lib/validation';
import { recoverStalledSession } from '@/modules/translation/application/recover-stalled-session';

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ sessionId: string }> }
) {
  const limited = await rateLimit(
    request,
    { limit: 20, windowSeconds: 60 },
    'translation-queue-recover'
  );
  if (limited) return limited;

  const { sessionId } = await params;
  if (!isValidUuid(sessionId)) {
    return NextResponse.json({ error: 'Invalid session ID' }, { status: 400 });
  }

  const result = await recoverStalledSession(sessionId);
  if (result.status === 'not_found') {
    return NextResponse.json({ error: 'Session not found' }, { status: 404 });
  }
  return NextResponse.json(result, { status: result.status === 'resumed' ? 202 : 200 });
}
