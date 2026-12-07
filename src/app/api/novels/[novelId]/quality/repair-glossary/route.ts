import { NextRequest, NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { novels } from '@/lib/db/schema';
import { apiError } from '@/lib/api-error';
import { rateLimit } from '@/lib/rate-limit';
import { isValidUuid } from '@/lib/validation';
import { resolveUserId } from '@/modules/identity/application/resolve-user-context';
import { startNovelGlossaryRepairJob } from '@/modules/translation/application/glossary-repair-jobs';
import { GlossarySessionActiveError } from '@/modules/translation/application/glossary-session-guard';

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ novelId: string }> }
) {
  const { novelId } = await params;
  if (!isValidUuid(novelId)) {
    return NextResponse.json({ error: 'Invalid novel ID' }, { status: 400 });
  }
  const limited = await rateLimit(
    request,
    { limit: 6, windowSeconds: 60 },
    'quality-repair-glossary'
  );
  if (limited) return limited;

  try {
    const [novel] = await getDb()
      .select({ id: novels.id })
      .from(novels)
      .where(eq(novels.id, novelId));
    if (!novel) return NextResponse.json({ error: 'Novel not found' }, { status: 404 });
    const receipt = await startNovelGlossaryRepairJob(novelId, await resolveUserId());
    return NextResponse.json(receipt, { status: receipt.jobId ? 202 : 200 });
  } catch (error) {
    if (error instanceof GlossarySessionActiveError)
      return NextResponse.json({ code: 'active_session' }, { status: 409 });
    return apiError(error, 'Surgical glossary repair request failed');
  }
}
