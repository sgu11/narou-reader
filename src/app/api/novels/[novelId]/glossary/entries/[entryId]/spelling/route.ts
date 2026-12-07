import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logger } from '@/lib/logger';
import { rateLimit } from '@/lib/rate-limit';
import { isValidUuid } from '@/lib/validation';
import { resolveUserId } from '@/modules/identity/application/resolve-user-context';
import { GlossarySessionActiveError } from '@/modules/translation/application/glossary-session-guard';
import {
  adoptGlossarySpellingReview,
  applyGlossarySpelling,
  GlossarySpellingError,
  getGlossarySpellingShortName,
  isGlossarySpelling,
  previewGlossarySpelling,
  reviewGlossarySpelling,
} from '@/modules/translation/application/glossary-spelling';
import {
  applyReviewedGlossarySpelling,
  findGlossarySpellingReviewJob,
  getGlossarySpellingReview,
  startGlossarySpellingReview,
} from '@/modules/translation/application/glossary-spelling-jobs';

const spellingRequest = z
  .object({
    scope: z.enum(['entry', 'short-name']).optional(),
    previous: z.string().trim().min(1).max(128).refine(isGlossarySpelling),
    digest: z
      .string()
      .regex(/^[a-f0-9]{64}$/u)
      .optional(),
    review: z
      .object({
        episodeId: z.uuid(),
        section: z.enum(['body', 'preface', 'afterword']),
        line: z.number().int().positive(),
      })
      .strict()
      .optional(),
    candidate: z.string().min(1).max(4000).optional(),
    action: z.enum(['start-review', 'apply-reviewed']).optional(),
    retry: z.boolean().optional(),
    selection: z
      .object({
        jobId: z.uuid(),
        keys: z.array(z.string().max(80)).max(20000),
        includeVerified: z.boolean(),
      })
      .strict()
      .optional(),
    pages: z
      .object({
        changes: z.number().int().nonnegative(),
        review: z.number().int().nonnegative(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine(
    ({ digest, review, candidate, pages, action, retry, selection }) =>
      (!review || (!!digest && !action)) &&
      (!candidate || !!review) &&
      (!pages || !digest) &&
      (!action || !!digest) &&
      (retry === undefined || action === 'start-review') &&
      !!selection === (action === 'apply-reviewed')
  );

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ novelId: string; entryId: string }> }
) {
  const { novelId, entryId } = await context.params;
  const jobId = request.nextUrl.searchParams.get('jobId');
  const readShortName = !jobId && request.nextUrl.searchParams.get('scope') === 'short-name';
  if (
    !isValidUuid(novelId) ||
    !isValidUuid(entryId) ||
    (!readShortName && (!jobId || !isValidUuid(jobId)))
  )
    return NextResponse.json({ error: 'invalid' }, { status: 400 });
  try {
    if (readShortName) {
      const shortName = await getGlossarySpellingShortName(novelId, entryId);
      return NextResponse.json(
        { shortName },
        { headers: { 'Cache-Control': 'private, no-store' } }
      );
    }
    const ownerUserId = await resolveUserId();
    const result = await getGlossarySpellingReview(jobId!, { novelId, entryId, ownerUserId });
    return result
      ? NextResponse.json(result, { headers: { 'Cache-Control': 'private, no-store' } })
      : NextResponse.json({ error: 'not-found' }, { status: 404 });
  } catch (error) {
    logger.error('Failed to load glossary spelling review', {
      errorType: error instanceof Error ? error.name : 'unknown',
    });
    return NextResponse.json({ error: 'failed' }, { status: 500 });
  }
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ novelId: string; entryId: string }> }
) {
  const limited = await rateLimit(request, { limit: 20, windowSeconds: 60 }, 'glossary-spelling');
  if (limited) return limited;

  const { novelId, entryId } = await context.params;
  const parsed = spellingRequest.safeParse(await request.json().catch(() => null));
  if (!isValidUuid(novelId) || !isValidUuid(entryId) || !parsed.success)
    return NextResponse.json({ error: 'invalid' }, { status: 400 });

  try {
    const { previous, digest, review, candidate, pages, action, retry, selection, scope } =
      parsed.data;
    if (digest && action) {
      const ownerUserId = await resolveUserId();
      const input = { novelId, entryId, ownerUserId, previous, digest, scope };
      if (action === 'start-review') {
        const jobId = await startGlossarySpellingReview(input, retry ?? false);
        return NextResponse.json({ jobId }, { status: 202 });
      }
      if (selection)
        return NextResponse.json(await applyReviewedGlossarySpelling(input, selection));
    }
    if (digest && review) {
      if (candidate)
        return NextResponse.json(
          await adoptGlossarySpellingReview(
            novelId,
            entryId,
            previous,
            digest,
            review,
            candidate,
            scope
          )
        );
      return NextResponse.json(
        await reviewGlossarySpelling(novelId, entryId, previous, digest, review, scope)
      );
    }
    if (digest)
      return NextResponse.json(
        await applyGlossarySpelling(novelId, entryId, previous, digest, undefined, scope)
      );
    const [preview, ownerUserId] = await Promise.all([
      previewGlossarySpelling(novelId, entryId, previous, pages, scope),
      resolveUserId(),
    ]);
    const reviewJobId = preview.reviewable
      ? await findGlossarySpellingReviewJob({
          novelId,
          entryId,
          ownerUserId,
          previous,
          digest: preview.digest,
          scope,
        })
      : null;
    return NextResponse.json({ ...preview, reviewJobId });
  } catch (error) {
    if (error instanceof GlossarySessionActiveError)
      return NextResponse.json({ error: 'session-active' }, { status: 409 });
    if (error instanceof GlossarySpellingError)
      return NextResponse.json(
        { error: error.code },
        { status: error.code === 'unsupported' ? 422 : 409 }
      );
    logger.error('Glossary spelling update failed', {
      errorType: error instanceof Error ? error.name : 'unknown',
    });
    return NextResponse.json({ error: 'failed' }, { status: 500 });
  }
}
