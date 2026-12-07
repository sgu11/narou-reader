import { and, desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '@/lib/db/client';
import { jobRuns } from '@/lib/db/schema';
import { getJobQueue, type JobExecutionContext } from '@/modules/jobs/application/job-queue';
import { getJobRun } from '@/modules/jobs/application/job-runs';
import { withNovelWork } from '@/modules/jobs/application/novel-work-transaction';
import {
  applyGlossarySpelling,
  GLOSSARY_SPELLING_REVIEW_PROMPT_VERSION,
  GlossarySpellingError,
  glossaryReviewKey,
  previewGlossarySpelling,
  reviewGlossarySpellingBatch,
  type GlossarySpellingReviewRuntime,
  type GlossarySpellingScope,
} from './glossary-spelling';
import { resolveServerWorkloadRuntime } from './resolve-server-workload-runtime';

const kind = 'glossary.spelling-review';

export interface GlossarySpellingJobScope {
  novelId: string;
  entryId: string;
  ownerUserId: string;
}
export interface GlossarySpellingJobPayload extends GlossarySpellingJobScope {
  previous: string;
  digest: string;
  scope?: GlossarySpellingScope;
  retryJobId?: string;
  review?: { promptVersion: string; runtime: GlossarySpellingReviewRuntime };
}

const rowsSchema = z.array(
  z.object({
    location: z.object({
      episodeId: z.uuid(),
      section: z.enum(['body', 'preface', 'afterword']),
      line: z.number().int().positive(),
    }),
    status: z.enum(['ready', 'no-change', 'failed']),
    candidate: z.string().max(4000).nullable(),
  })
);

function decodeRows(result: unknown) {
  const parsed = rowsSchema.safeParse((result as { rows?: unknown } | null)?.rows);
  return parsed.success ? parsed.data : [];
}

function legacyDedupeKey(input: GlossarySpellingJobPayload) {
  return [kind, input.novelId, input.entryId, input.ownerUserId, input.digest].join(':');
}

function dedupeKey(input: GlossarySpellingJobPayload) {
  return legacyDedupeKey(input) + ':' + GLOSSARY_SPELLING_REVIEW_PROMPT_VERSION;
}

async function findReviewJob(
  input: GlossarySpellingJobPayload,
  db: Pick<ReturnType<typeof getDb>, 'select'> = getDb()
) {
  const [job] = await db
    .select({ id: jobRuns.id, status: jobRuns.status, payload: jobRuns.payloadJson })
    .from(jobRuns)
    .where(
      and(
        eq(jobRuns.entityType, 'novel'),
        eq(jobRuns.entityId, input.novelId),
        eq(jobRuns.jobType, kind),
        inArray(jobRuns.dedupeKey, [dedupeKey(input), legacyDedupeKey(input)])
      )
    )
    .orderBy(desc(jobRuns.createdAt), desc(jobRuns.id))
    .limit(1);
  return job;
}

export async function findGlossarySpellingReviewJob(input: GlossarySpellingJobPayload) {
  return (await findReviewJob(input))?.id ?? null;
}

async function ownedJob(jobId: string, scope: GlossarySpellingJobScope) {
  const job = await getJobRun(jobId);
  if (!job || job.jobType !== kind || job.entityType !== 'novel' || job.entityId !== scope.novelId)
    return null;
  const payload = job.payloadJson as GlossarySpellingJobPayload | null;
  return payload?.novelId === scope.novelId &&
    payload.ownerUserId === scope.ownerUserId &&
    payload.entryId === scope.entryId
    ? { job, payload }
    : null;
}

export async function getGlossarySpellingReview(jobId: string, scope: GlossarySpellingJobScope) {
  const owned = await ownedJob(jobId, scope);
  if (!owned) return null;
  const { job, payload } = owned;
  const stage = (job.resultJson as { stage?: string } | null)?.stage;
  return {
    digest: payload.digest,
    status: job.status,
    stage,
    scope: payload.scope ?? 'entry',
    rows: job.status === 'completed' ? decodeRows(job.resultJson) : [],
  };
}

export async function startGlossarySpellingReview(
  input: GlossarySpellingJobPayload,
  retry: boolean
) {
  const preview = await previewGlossarySpelling(
    input.novelId,
    input.entryId,
    input.previous,
    undefined,
    input.scope
  );
  if (preview.digest !== input.digest) throw new GlossarySpellingError('stale');
  if (!preview.reviewable) throw new GlossarySpellingError('invalid-review');
  return withNovelWork(input.novelId, async (admission) => {
    const prior = await findReviewJob(input, admission.db);
    if (prior && (!retry || prior.status === 'running' || prior.status === 'queued')) {
      return prior.id;
    }
    const frozen = (prior?.payload as GlossarySpellingJobPayload | undefined)?.review;
    const { providerKind, modelName, profile } =
      frozen?.promptVersion === GLOSSARY_SPELLING_REVIEW_PROMPT_VERSION
        ? frozen.runtime
        : await resolveServerWorkloadRuntime({ workload: 'compare' });
    const job = await getJobQueue().enqueue(
      kind,
      {
        ...input,
        retryJobId: prior?.id,
        review: {
          promptVersion: GLOSSARY_SPELLING_REVIEW_PROMPT_VERSION,
          runtime: {
            providerKind,
            modelName,
            profile: { reasoning: profile.reasoning, maxTokens: profile.maxTokens },
          },
        },
      },
      { entityType: 'novel', entityId: input.novelId, dedupeKey: dedupeKey(input), admission }
    );
    return job.id;
  });
}

export async function runGlossarySpellingReviewJob(
  payload: GlossarySpellingJobPayload,
  context: JobExecutionContext<GlossarySpellingJobPayload>
) {
  const [current, previous] = await Promise.all([
    getJobRun(context.job.id),
    payload.retryJobId ? ownedJob(payload.retryJobId, payload) : null,
  ]);
  const prior = [
    ...decodeRows(previous?.payload.digest === payload.digest ? previous.job.resultJson : null),
    ...decodeRows(current?.resultJson),
  ];
  if (payload.review && payload.review.promptVersion !== GLOSSARY_SPELLING_REVIEW_PROMPT_VERSION)
    return { stage: 'stale', rows: [] };
  try {
    const result = await reviewGlossarySpellingBatch(payload, {
      prior,
      guard: context.guard,
      update: (progress) => context.updateProgress({ stage: 'reviewing', ...progress }),
      runtime:
        payload.review?.runtime ?? (await resolveServerWorkloadRuntime({ workload: 'compare' })),
    });
    return { stage: 'completed', ...result };
  } catch (error) {
    if (
      error instanceof GlossarySpellingError &&
      (error.code === 'stale' || error.code === 'unsupported')
    )
      return { stage: 'stale', rows: [] };
    throw error;
  }
}

export async function applyReviewedGlossarySpelling(
  input: GlossarySpellingJobPayload,
  selection: { jobId: string; keys: readonly string[]; includeVerified: boolean }
) {
  const review = await getGlossarySpellingReview(selection.jobId, input);
  if (
    !review ||
    review.digest !== input.digest ||
    review.scope !== (input.scope ?? 'entry') ||
    review.status !== 'completed' ||
    review.stage !== 'completed'
  )
    throw new GlossarySpellingError('invalid-review');
  const byKey = new Map(review.rows.map((row) => [glossaryReviewKey(row.location), row]));
  const approved = selection.keys.map((key) => {
    const row = byKey.get(key);
    if (row?.status !== 'ready' || !row.candidate)
      throw new GlossarySpellingError('invalid-review');
    return { location: row.location, candidate: row.candidate };
  });
  return applyGlossarySpelling(
    input.novelId,
    input.entryId,
    input.previous,
    input.digest,
    {
      includeVerified: selection.includeVerified,
      approved,
    },
    input.scope
  );
}
