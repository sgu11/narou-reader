import { NextRequest, NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { novels } from '@/lib/db/schema';
import { apiError } from '@/lib/api-error';
import { rateLimit } from '@/lib/rate-limit';
import {
  acquireRequestDeduplicationLock,
  releaseRequestDeduplicationLock,
} from '@/lib/request-dedupe';
import { isValidUuid } from '@/lib/validation';
import { cleanupNovelPunctuation } from '@/modules/translation/application/cleanup-novel-punctuation';
import { GlossarySessionActiveError } from '@/modules/translation/application/glossary-session-guard';

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ novelId: string }> }
) {
  const { novelId } = await params;
  if (!isValidUuid(novelId))
    return NextResponse.json({ error: 'Invalid novel ID' }, { status: 400 });
  const limited = await rateLimit(
    request,
    { limit: 6, windowSeconds: 60 },
    'novel-punctuation-cleanup'
  );
  if (limited) return limited;
  const lock = await acquireRequestDeduplicationLock({
    scope: `novel-residue-scan:${novelId}`,
    ttlMs: 300_000,
  });
  if (!lock.acquired) return NextResponse.json({ code: 'scan_active' }, { status: 409 });

  try {
    const [novel] = await getDb()
      .select({ id: novels.id })
      .from(novels)
      .where(eq(novels.id, novelId));
    if (!novel) return NextResponse.json({ error: 'Novel not found' }, { status: 404 });
    return NextResponse.json(await cleanupNovelPunctuation(novelId));
  } catch (error) {
    if (error instanceof GlossarySessionActiveError) {
      return NextResponse.json({ code: 'active_session' }, { status: 409 });
    }
    return apiError(error, 'Punctuation cleanup failed');
  } finally {
    await releaseRequestDeduplicationLock(lock);
  }
}
