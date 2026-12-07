import { NextRequest, NextResponse } from 'next/server';
import { getNovelById } from '@/modules/catalog/application/get-novel';
import { getJobQueue } from '@/modules/jobs/application/job-queue';
import {
  getActiveJobByKindAndEntity,
  getJobOwnerUserId,
} from '@/modules/jobs/application/job-runs';
import type { GlossaryBootstrapPayload } from '@/modules/jobs/application/job-handlers';
import { rateLimit } from '@/lib/rate-limit';
import { isValidUuid } from '@/lib/validation';
import { resolveUserId } from '@/modules/identity/application/resolve-user-context';
import {
  assertNoActiveGlossarySession,
  GlossarySessionActiveError,
} from '@/modules/translation/application/glossary-session-guard';

const RATE_LIMIT = { limit: 1, windowSeconds: 60 };
const MAX_SAMPLE_SIZE = 30;

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ novelId: string }> }
) {
  const limited = await rateLimit(request, RATE_LIMIT, 'glossary-bootstrap');
  if (limited) return limited;

  const { novelId } = await params;
  if (!isValidUuid(novelId)) {
    return NextResponse.json({ error: 'Invalid novel ID' }, { status: 400 });
  }

  const novel = await getNovelById(novelId);
  if (!novel) {
    return NextResponse.json({ error: 'Novel not found' }, { status: 404 });
  }

  const userId = await resolveUserId();
  try {
    await assertNoActiveGlossarySession(novelId);
  } catch (error) {
    if (error instanceof GlossarySessionActiveError) {
      return NextResponse.json(
        { error: 'Glossary bootstrap is deferred until the active translation session finishes' },
        { status: 409, headers: { 'Retry-After': String(Math.ceil(error.delayMs / 1000)) } }
      );
    }
    throw error;
  }

  for (const kind of [
    'glossary.bootstrap',
    'glossary.refresh',
    'glossary.generate',
    'glossary.extract',
    'glossary.regenerate',
  ] as const) {
    const existing = await getActiveJobByKindAndEntity({
      jobType: kind,
      entityType: 'novel',
      entityId: novelId,
    });
    if (existing) {
      const isOwnJob = getJobOwnerUserId(existing.payloadJson) === userId;
      return NextResponse.json(
        isOwnJob
          ? {
              error: `Another glossary job is already running (${kind})`,
              jobId: existing.id,
            }
          : { error: 'Another glossary job is already running' },
        { status: 409 }
      );
    }
  }

  let body: { sampleSize?: number; modelName?: string } = {};
  try {
    body = (await request.json()) as typeof body;
  } catch {}

  const sampleSize = Math.min(
    Math.max(typeof body.sampleSize === 'number' ? Math.floor(body.sampleSize) : 20, 3),
    MAX_SAMPLE_SIZE
  );
  if (typeof body.modelName === 'string' && body.modelName.trim().length > 200) {
    return NextResponse.json(
      { error: 'Model name too long (max 200 characters)' },
      { status: 400 }
    );
  }

  const payload: GlossaryBootstrapPayload = {
    novelId,
    ownerUserId: userId,
    sampleSize,
    modelName:
      typeof body.modelName === 'string' && body.modelName.trim()
        ? body.modelName.trim()
        : undefined,
  };

  const job = await getJobQueue().enqueue('glossary.bootstrap', payload, {
    entityType: 'novel',
    entityId: novelId,
  });

  return NextResponse.json(
    { novelId, jobId: job.id, runner: job.runner, sampleSize },
    { status: 202 }
  );
}
