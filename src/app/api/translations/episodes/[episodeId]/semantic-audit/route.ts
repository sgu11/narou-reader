import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { apiError } from '@/lib/api-error';
import { rateLimit } from '@/lib/rate-limit';
import { isValidUuid } from '@/lib/validation';
import {
  getLatestSemanticAudit,
  startSemanticAuditJob,
} from '@/modules/translation/application/semantic-audit-jobs';
import { SemanticAuditError } from '@/modules/translation/application/semantic-audit';
import { resolveUserId } from '@/modules/identity/application/resolve-user-context';

type Context = { params: Promise<{ episodeId: string }> };
const noStore = { 'Cache-Control': 'private, no-store' };
const startSchema = z.strictObject({
  editionId: z
    .uuid()
    .transform((id) => id.toLowerCase())
    .optional(),
  force: z.boolean().optional(),
});

export async function GET(request: NextRequest, { params }: Context) {
  const { episodeId } = await params;
  const editionId = request.nextUrl.searchParams.get('editionId');
  const jobId = request.nextUrl.searchParams.get('jobId');
  if (
    !isValidUuid(episodeId) ||
    (editionId === null && jobId === null) ||
    (editionId !== null && !isValidUuid(editionId)) ||
    (jobId !== null && !isValidUuid(jobId))
  )
    return NextResponse.json({ error: 'invalid_input' }, { status: 400 });
  try {
    const snapshot = await getLatestSemanticAudit(
      episodeId.toLowerCase(),
      editionId?.toLowerCase(),
      jobId?.toLowerCase()
    );
    return snapshot
      ? NextResponse.json(snapshot, { headers: noStore })
      : NextResponse.json({ error: 'not_found' }, { status: 404, headers: noStore });
  } catch (error) {
    return apiError(error, 'Semantic audit lookup failed');
  }
}

export async function POST(request: NextRequest, { params }: Context) {
  const { episodeId } = await params;
  if (!isValidUuid(episodeId))
    return NextResponse.json({ error: 'invalid_input' }, { status: 400 });
  const limited = await rateLimit(request, { limit: 6, windowSeconds: 60 }, 'semantic-audit');
  if (limited) return limited;
  const input = startSchema.safeParse(request.body ? await request.json().catch(() => null) : {});
  if (!input.success) return NextResponse.json({ error: 'invalid_input' }, { status: 400 });
  try {
    const jobId = await startSemanticAuditJob(
      episodeId.toLowerCase(),
      await resolveUserId(),
      input.data
    );
    return NextResponse.json({ jobId }, { status: 202 });
  } catch (error) {
    if (error instanceof SemanticAuditError)
      return NextResponse.json({ error: error.code }, { status: error.status });
    return apiError(error, 'Semantic audit request failed');
  }
}
