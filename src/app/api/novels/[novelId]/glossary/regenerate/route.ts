import { NextRequest, NextResponse } from 'next/server';
import { and, eq, inArray } from 'drizzle-orm';
import {
  GLOSSARY_NAME_CATEGORIES,
  isGlossaryName,
} from '@/modules/translation/domain/glossary-entry';
import { z } from 'zod';
import { getDb } from '@/lib/db/client';
import { novelGlossaryEntries, novels } from '@/lib/db/schema';
import { rateLimit } from '@/lib/rate-limit';
import { isValidUuid } from '@/lib/validation';
import { resolveUserId } from '@/modules/identity/application/resolve-user-context';
import { getJobQueue } from '@/modules/jobs/application/job-queue';
import {
  getActiveJobByKindAndEntity,
  getJobOwnerUserId,
} from '@/modules/jobs/application/job-runs';
import { glossaryReviewAvailable } from '@/modules/translation/infra/glossary-review-client';

const schema = z
  .object({
    model: z.enum(['deepseek', 'muse']).default('deepseek'),
    entryId: z.uuid().optional(),
  })
  .strict();

interface RouteContext {
  params: Promise<{ novelId: string }>;
}
const jobKind = 'glossary.regenerate';

export async function GET(_request: NextRequest, context: RouteContext) {
  const { novelId } = await context.params;
  if (!isValidUuid(novelId))
    return NextResponse.json({ error: 'Invalid novel ID' }, { status: 400 });
  const userId = await resolveUserId();
  const active = await getActiveJobByKindAndEntity({
    jobType: jobKind,
    entityType: 'novel',
    entityId: novelId,
  });
  return NextResponse.json({
    jobId: active && getJobOwnerUserId(active.payloadJson) === userId ? active.id : null,
    models: {
      deepseek: glossaryReviewAvailable('deepseek'),
      muse: glossaryReviewAvailable('muse'),
    },
  });
}

export async function POST(request: NextRequest, context: RouteContext) {
  const limited = await rateLimit(request, { limit: 8, windowSeconds: 60 }, jobKind);
  if (limited) return limited;
  const { novelId } = await context.params;
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!isValidUuid(novelId) || !parsed.success) {
    return NextResponse.json({ error: 'Invalid glossary regeneration request' }, { status: 400 });
  }
  const { model, entryId } = parsed.data;
  if (!glossaryReviewAvailable(model)) {
    return NextResponse.json(
      { error: 'Selected glossary review model is unavailable' },
      { status: 503 }
    );
  }
  const db = getDb();
  const found = entryId
    ? (
        await db
          .select({ termJa: novelGlossaryEntries.termJa, category: novelGlossaryEntries.category })
          .from(novelGlossaryEntries)
          .where(
            and(
              eq(novelGlossaryEntries.id, entryId),
              eq(novelGlossaryEntries.novelId, novelId),
              inArray(novelGlossaryEntries.category, GLOSSARY_NAME_CATEGORIES)
            )
          )
          .limit(1)
      ).some(isGlossaryName)
    : (await db.select({ id: novels.id }).from(novels).where(eq(novels.id, novelId)).limit(1))
        .length > 0;
  if (!found) return NextResponse.json({ error: 'Glossary target not found' }, { status: 404 });
  const ownerUserId = await resolveUserId();
  const active = await getActiveJobByKindAndEntity({
    jobType: jobKind,
    entityType: 'novel',
    entityId: novelId,
  });
  if (active) {
    return NextResponse.json(
      { jobId: getJobOwnerUserId(active.payloadJson) === ownerUserId ? active.id : null },
      { status: 409 }
    );
  }
  const job = await getJobQueue().enqueue(
    jobKind,
    { novelId, entryId, model, ownerUserId },
    {
      entityType: 'novel',
      entityId: novelId,
      dedupeKey: `glossary.regenerate:${novelId}`,
    }
  );
  return NextResponse.json({ jobId: job.id }, { status: 202 });
}
