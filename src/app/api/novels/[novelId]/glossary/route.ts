import { NextRequest, NextResponse } from 'next/server';
import { apiError } from '@/lib/api-error';
import { logger } from '@/lib/logger';
import { acquireRequestDeduplicationLock } from '@/lib/request-dedupe';
import { rateLimit } from '@/lib/rate-limit';
import {
  getGlossary,
  updateGlossary,
  estimateGlossaryInput,
} from '@/modules/translation/application/generate-glossary';
import {
  getActiveJobByKindAndEntity,
  getJobOwnerUserId,
} from '@/modules/jobs/application/job-runs';
import { getJobQueue } from '@/modules/jobs/application/job-queue';
import type { GlossaryGeneratePayload } from '@/modules/jobs/application/job-handlers';
import { isValidUuid } from '@/lib/validation';
import { resolveUserId } from '@/modules/identity/application/resolve-user-context';
import {
  assertNoActiveGlossarySession,
  GlossarySessionActiveError,
} from '@/modules/translation/application/glossary-session-guard';
import { MAX_NOVEL_NOTES_CHARS } from './limits';

interface RouteContext {
  params: Promise<{ novelId: string }>;
}

const GLOSSARY_GENERATE_LIMIT = { limit: 1, windowSeconds: 60 };
const GLOSSARY_WRITE_LIMIT = { limit: 10, windowSeconds: 60 };

export async function GET(req: NextRequest, context: RouteContext) {
  try {
    const { novelId } = await context.params;
    if (!isValidUuid(novelId)) {
      return NextResponse.json({ error: 'Invalid novel ID' }, { status: 400 });
    }
    const estimate = req.nextUrl.searchParams.get('estimate');

    if (estimate === 'true') {
      const est = await estimateGlossaryInput(novelId);
      return NextResponse.json({
        episodeCount: est.episodeCount,
        inputChars: est.inputChars,
      });
    }

    const userId = await resolveUserId();
    const [row, activeJob] = await Promise.all([
      getGlossary(novelId),
      getActiveJobByKindAndEntity({
        jobType: 'glossary.generate',
        entityType: 'novel',
        entityId: novelId,
      }),
    ]);

    return NextResponse.json({
      glossary: row?.glossary ?? '',
      modelName: row?.modelName ?? null,
      episodeCount: row?.episodeCount ?? null,
      generatedAt: row?.generatedAt ?? null,
      activeJob:
        activeJob && getJobOwnerUserId(activeJob.payloadJson) === userId
          ? {
              id: activeJob.id,
              status: activeJob.status,
            }
          : null,
    });
  } catch (err) {
    logger.error('Failed to fetch glossary', {
      error: err instanceof Error ? err.message : 'Unknown error',
    });
    return NextResponse.json({ error: 'Failed to fetch glossary' }, { status: 500 });
  }
}

export async function PUT(req: NextRequest, context: RouteContext) {
  const limited = await rateLimit(req, GLOSSARY_WRITE_LIMIT, 'glossary-write');
  if (limited) return limited;

  let body: { glossary?: unknown } | null;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  try {
    const { novelId } = await context.params;
    if (!isValidUuid(novelId)) {
      return NextResponse.json({ error: 'Invalid novel ID' }, { status: 400 });
    }
    const glossary = body?.glossary;
    if (typeof glossary !== 'string') {
      return NextResponse.json({ error: 'Translation notes must be a string' }, { status: 400 });
    }
    if (glossary.length > MAX_NOVEL_NOTES_CHARS) {
      return NextResponse.json(
        { error: `Translation notes must be at most ${MAX_NOVEL_NOTES_CHARS} characters` },
        { status: 400 }
      );
    }

    await updateGlossary(novelId, glossary);
    return NextResponse.json({ ok: true });
  } catch (err) {
    if (err instanceof GlossarySessionActiveError) {
      return NextResponse.json(
        { error: 'Glossary changes are unavailable while a translation session is active' },
        { status: 409, headers: { 'Retry-After': String(Math.ceil(err.delayMs / 1000)) } }
      );
    }
    logger.error('Failed to update glossary', {
      error: err instanceof Error ? err.message : 'Unknown error',
    });
    return NextResponse.json({ error: 'Failed to update glossary' }, { status: 500 });
  }
}

export async function POST(req: NextRequest, context: RouteContext) {
  const limited = await rateLimit(req, GLOSSARY_GENERATE_LIMIT, 'glossary-generate');
  if (limited) return limited;

  try {
    const { novelId } = await context.params;
    if (!isValidUuid(novelId)) {
      return NextResponse.json({ error: 'Invalid novel ID' }, { status: 400 });
    }

    const userId = await resolveUserId();
    await assertNoActiveGlossarySession(novelId);
    const existingJob = await getActiveJobByKindAndEntity({
      jobType: 'glossary.generate',
      entityType: 'novel',
      entityId: novelId,
    });
    if (existingJob) {
      const isOwnJob = getJobOwnerUserId(existingJob.payloadJson) === userId;
      return NextResponse.json(
        isOwnJob
          ? {
              jobId: existingJob.id,
              status: existingJob.status,
              message: 'Glossary generation already in progress',
            }
          : {
              status: existingJob.status,
              message: 'Glossary generation is already in progress',
            },
        { status: 202 }
      );
    }

    const dedupe = await acquireRequestDeduplicationLock({
      scope: `glossary.generate:${novelId}`,
      ttlMs: 10_000,
    });
    if (!dedupe.acquired) {
      return NextResponse.json(
        { error: 'Glossary generation was requested recently' },
        {
          status: 409,
          headers: {
            'Retry-After': String(dedupe.retryAfterSeconds ?? 1),
          },
        }
      );
    }

    let modelName: string | undefined;
    try {
      const body = await req.json();
      if (typeof body.model === 'string' && body.model.trim().length > 200) {
        return NextResponse.json(
          { error: 'Model name too long (max 200 characters)' },
          { status: 400 }
        );
      }
      modelName =
        typeof body.model === 'string' && body.model.trim() ? body.model.trim() : undefined;
    } catch {}

    const queue = getJobQueue();
    const job = await queue.enqueue(
      'glossary.generate',
      {
        novelId,
        ownerUserId: userId,
        modelName,
      } satisfies GlossaryGeneratePayload,
      {
        entityType: 'novel',
        entityId: novelId,
      }
    );

    return NextResponse.json(
      {
        jobId: job.id,
        status: 'queued',
        message: 'Glossary generation queued',
      },
      { status: 202 }
    );
  } catch (err) {
    if (err instanceof GlossarySessionActiveError) {
      return NextResponse.json(
        { error: 'Glossary generation is deferred until the active translation session finishes' },
        { status: 409, headers: { 'Retry-After': String(Math.ceil(err.delayMs / 1000)) } }
      );
    }
    logger.error('Failed to queue glossary generation', {
      error: err instanceof Error ? err.message : 'Unknown error',
    });
    return apiError(err, 'Failed to queue glossary generation');
  }
}
