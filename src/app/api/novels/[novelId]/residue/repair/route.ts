import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { rateLimit } from '@/lib/rate-limit';
import {
  acquireRequestDeduplicationLock,
  releaseRequestDeduplicationLock,
} from '@/lib/request-dedupe';
import { isValidUuid } from '@/lib/validation';
import { resolveUserId } from '@/modules/identity/application/resolve-user-context';
import { queueNovelResidueRepairs } from '@/modules/translation/application/queue-novel-residue-repairs';

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ novelId: string }> }
) {
  const { novelId } = await params;
  if (!isValidUuid(novelId))
    return NextResponse.json({ error: 'Invalid novel ID' }, { status: 400 });
  const scope = request.nextUrl.searchParams.get('scope');
  if (scope !== null && scope !== 'flagged')
    return NextResponse.json({ error: 'Invalid residue repair scope' }, { status: 400 });
  const limited = await rateLimit(request, { limit: 6, windowSeconds: 60 }, 'novel-residue-repair');
  if (limited) return limited;

  const lock = await acquireRequestDeduplicationLock({
    scope: `novel-residue-repair:${novelId}`,
    ttlMs: 300_000,
  });
  if (!lock.acquired)
    return NextResponse.json({ error: 'Repair already in progress' }, { status: 409 });

  try {
    const userId = await resolveUserId();
    const summary =
      scope === 'flagged'
        ? await queueNovelResidueRepairs(novelId, userId, true)
        : await queueNovelResidueRepairs(novelId, userId);
    if (!summary) return NextResponse.json({ error: 'Novel not found' }, { status: 404 });
    return NextResponse.json(summary, { status: summary.queued > 0 ? 202 : 200 });
  } catch (error) {
    return apiError(error, 'Saved translation residue repair failed');
  } finally {
    await releaseRequestDeduplicationLock(lock);
  }
}
