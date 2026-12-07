import { createHash, randomUUID } from 'node:crypto';
import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { getDb } from '@/lib/db/client';
import { jobRuns, translations } from '@/lib/db/schema';
import { resolveUserId } from '@/modules/identity/application/resolve-user-context';
import { getJobQueue, type JobExecutionContext } from '@/modules/jobs/application/job-queue';
import { getJobRun } from '@/modules/jobs/application/job-runs';
import { withNovelWork } from '@/modules/jobs/application/novel-work-transaction';
import { readerQualityWarningSchema, type LineRepairResult } from '@/modules/reader/api/schemas';
import {
  expandConfirmedGlossaryTerms,
  formatGlossaryNameSpacing,
} from '../domain/glossary-matching';
import { lockGlossaryMutationAndAssertNoActiveSession } from './glossary-session-guard';
import { loadConfirmedGlossaryTerms } from './load-translation-context';
import { publishEditedEditions } from './publish-edited-editions';
import { validateTranslation } from './quality-validation';
import { resolveServerWorkloadRuntime } from './resolve-server-workload-runtime';
import {
  auditSemanticBatch,
  isCurrentAuditEdition,
  MAX_SEMANTIC_AUDIT_LINE,
  MAX_SEMANTIC_AUDIT_SUGGESTIONS,
  readSemanticAuditEdition,
  SEMANTIC_AUDIT_PROMPT_VERSION,
  semanticAuditBatches,
  SemanticAuditError,
  semanticAuditLines,
  verifiedSemanticAuditSuggestionSchema,
  verifySemanticAuditReplacement,
  type SemanticAuditRuntime,
  type SemanticAuditSuggestion,
} from './semantic-audit';

const kind = 'translation.semantic-audit';

interface AuditTarget {
  episodeId: string;
  novelId: string;
  editionId: string;
  sourceChecksum: string;
}

export interface SemanticAuditJobPayload extends AuditTarget {
  ownerUserId: string;
  promptVersion: string;
  digest: string;
  runtime: SemanticAuditRuntime;
}

export interface SemanticAuditSnapshot {
  jobId: string;
  status: typeof jobRuns.$inferSelect.status;
  stage: string;
  editionId: string;
  stale: boolean;
  modelName: string;
  checkedLines: number;
  totalLines: number;
  suggestions: SemanticAuditSuggestion[];
}

const auditResultSchema = z.object({
  stage: z.enum(['reviewing', 'completed', 'stale']),
  suggestions: z.array(verifiedSemanticAuditSuggestionSchema).max(MAX_SEMANTIC_AUDIT_SUGGESTIONS),
  checkedLines: z.number().int().nonnegative(),
  totalLines: z.number().int().nonnegative(),
  processed: z.number().int().nonnegative(),
});

export const applySemanticAuditSchema = z.strictObject({
  jobId: z.uuid().transform((id) => id.toLowerCase()),
  patches: z
    .array(
      z.strictObject({
        line: z.number().int().positive(),
        before: z.string().min(1).max(MAX_SEMANTIC_AUDIT_LINE),
        after: z.string().min(1).max(MAX_SEMANTIC_AUDIT_LINE),
      })
    )
    .min(1)
    .max(MAX_SEMANTIC_AUDIT_SUGGESTIONS),
});

function auditDigest({ episodeId, editionId, sourceChecksum }: AuditTarget) {
  return createHash('sha256')
    .update(JSON.stringify([episodeId, editionId, sourceChecksum, SEMANTIC_AUDIT_PROMPT_VERSION]))
    .digest('hex');
}

function matchesTarget(
  row: Awaited<ReturnType<typeof readSemanticAuditEdition>> | undefined,
  payload: SemanticAuditJobPayload
) {
  return (
    row?.novelId === payload.novelId &&
    payload.promptVersion === SEMANTIC_AUDIT_PROMPT_VERSION &&
    payload.digest === auditDigest(payload) &&
    isCurrentAuditEdition(row, payload.editionId, payload.sourceChecksum)
  );
}

function jobScope(episodeId: string, ownerUserId: string) {
  return and(
    eq(jobRuns.jobType, kind),
    eq(jobRuns.entityType, 'episode'),
    eq(jobRuns.entityId, episodeId),
    sql`${jobRuns.payloadJson}->>'ownerUserId' = ${ownerUserId}`
  );
}

async function findAuditJob(
  episodeId: string,
  ownerUserId: string,
  { editionId, jobId }: { editionId?: string; jobId?: string }
) {
  const [job] = await getDb()
    .select()
    .from(jobRuns)
    .where(
      and(
        jobScope(episodeId, ownerUserId),
        jobId ? eq(jobRuns.id, jobId) : undefined,
        editionId ? sql`${jobRuns.payloadJson}->>'editionId' = ${editionId}` : undefined
      )
    )
    .orderBy(desc(jobRuns.createdAt), desc(jobRuns.id))
    .limit(1);
  return job;
}

export async function startSemanticAuditJob(
  episodeId: string,
  ownerUserId: string,
  { editionId, force }: { editionId?: string; force?: boolean } = {}
) {
  const observed = await readSemanticAuditEdition(episodeId);
  if (!observed) throw new SemanticAuditError('not_found', 404);

  return withNovelWork(observed.novelId, async (admission) => {
    const row = await readSemanticAuditEdition(episodeId, admission.db, true);
    if (
      !row ||
      row.novelId !== observed.novelId ||
      !isCurrentAuditEdition(row, editionId ?? observed.edition.id)
    )
      throw new SemanticAuditError('stale_edition', 409);
    const target = {
      episodeId,
      novelId: row.novelId,
      editionId: row.edition.id,
      sourceChecksum: row.sourceChecksum!,
    };
    const lines = semanticAuditLines(row.source.body, row.edition.translatedText);
    if (semanticAuditBatches(lines).length === 0) throw new SemanticAuditError('unsupported', 422);

    const digest = auditDigest(target);
    const dedupeKey = [kind, ownerUserId, digest].join(':');
    const [prior] = await admission.db
      .select({ id: jobRuns.id, status: jobRuns.status })
      .from(jobRuns)
      .where(
        and(jobScope(episodeId, ownerUserId), sql`${jobRuns.payloadJson}->>'digest' = ${digest}`)
      )
      .orderBy(desc(jobRuns.createdAt), desc(jobRuns.id))
      .limit(1);
    if (prior && !force && prior.status !== 'failed') return prior.id;

    const { providerKind, modelName, profile } = await resolveServerWorkloadRuntime({
      workload: 'compare',
    });
    const payload: SemanticAuditJobPayload = {
      ...target,
      ownerUserId,
      promptVersion: SEMANTIC_AUDIT_PROMPT_VERSION,
      digest,
      runtime: {
        providerKind,
        modelName,
        profile: { reasoning: profile.reasoning, maxTokens: profile.maxTokens },
      },
    };
    const job = await getJobQueue().enqueue(kind, payload, {
      entityType: 'episode',
      entityId: episodeId,
      dedupeKey: force || prior?.status === 'failed' ? `${dedupeKey}:${randomUUID()}` : dedupeKey,
      admission,
    });
    return job.id;
  });
}

export async function runSemanticAuditJob(
  payload: SemanticAuditJobPayload,
  context: JobExecutionContext<SemanticAuditJobPayload>
) {
  const modelName = payload.runtime.modelName;
  const stale = {
    stage: 'stale',
    modelName,
    checkedLines: 0,
    totalLines: 0,
    processed: 0,
    suggestions: [],
  };
  const row = await readSemanticAuditEdition(payload.episodeId);
  if (!row || !matchesTarget(row, payload)) return stale;

  const lines = semanticAuditLines(row.source.body, row.edition.translatedText);
  const batches = semanticAuditBatches(lines);
  const [terms, current] = await Promise.all([
    loadConfirmedGlossaryTerms(payload.novelId),
    getJobRun(context.job.id),
  ]);
  const confirmedTerms = expandConfirmedGlossaryTerms(terms);
  const prior = auditResultSchema.safeParse(current?.resultJson);
  const resume = prior.success && prior.data.stage === 'reviewing' ? prior.data : null;
  const suggestions = resume?.suggestions ?? [];
  let processed = resume?.processed ?? 0;
  let checkedLines = resume?.checkedLines ?? 0;
  const progress = () => ({
    modelName,
    processed,
    total: batches.length,
    checkedLines,
    totalLines: lines.length,
    suggestions,
  });

  await context.updateProgress({ stage: 'reviewing', ...progress() });
  for (const batch of batches.slice(processed)) {
    const limit = MAX_SEMANTIC_AUDIT_SUGGESTIONS - suggestions.length;
    if (limit === 0) break;
    if (processed > 0 && !matchesTarget(await readSemanticAuditEdition(payload.episodeId), payload))
      return stale;
    await context.guard.assertLease();
    const found = await auditSemanticBatch({
      batch,
      confirmedTerms,
      runtime: payload.runtime,
      ownerUserId: payload.ownerUserId,
      limit,
    });
    await context.guard.assertLease();
    suggestions.push(...found);
    processed++;
    checkedLines += batch.length;
    await context.updateProgress({ stage: 'reviewing', ...progress() });
  }
  if (!matchesTarget(await readSemanticAuditEdition(payload.episodeId), payload)) return stale;
  return { stage: 'completed', ...progress() };
}

export async function getLatestSemanticAudit(
  episodeId: string,
  editionId?: string,
  jobId?: string,
  ownerUserId?: string
): Promise<SemanticAuditSnapshot | null> {
  if (!editionId && !jobId) return null;
  const job = await findAuditJob(episodeId, ownerUserId ?? (await resolveUserId()), {
    editionId,
    jobId,
  });
  const payload = job?.payloadJson as SemanticAuditJobPayload | undefined;
  if (!job || !payload || payload.episodeId !== episodeId) return null;
  const result = auditResultSchema.safeParse(job.resultJson).data;
  const stale =
    result?.stage === 'stale' || !matchesTarget(await readSemanticAuditEdition(episodeId), payload);
  return {
    jobId: job.id,
    status: job.status,
    stage: result?.stage ?? job.status,
    editionId: payload.editionId,
    stale,
    modelName: payload.runtime.modelName,
    checkedLines: result?.checkedLines ?? 0,
    totalLines: result?.totalLines ?? 0,
    suggestions:
      job.status === 'completed' && result?.stage === 'completed' ? result.suggestions : [],
  };
}

export async function applySemanticAuditSuggestions(
  episodeId: string,
  input: z.infer<typeof applySemanticAuditSchema>,
  ownerUserId?: string
): Promise<LineRepairResult> {
  const parsed = applySemanticAuditSchema.safeParse(input);
  if (!parsed.success) throw new SemanticAuditError('invalid_replacement', 422);
  const { jobId, patches } = parsed.data;
  const owner = ownerUserId ?? (await resolveUserId());
  const job = await findAuditJob(episodeId, owner, { jobId });
  const payload = job?.payloadJson as SemanticAuditJobPayload | undefined;
  if (!job || !payload || payload.episodeId !== episodeId)
    throw new SemanticAuditError('not_found', 404);
  const result = auditResultSchema.safeParse(job.resultJson).data;
  if (job.status !== 'completed' || result?.stage !== 'completed')
    throw new SemanticAuditError('invalid_audit', 409);

  return withNovelWork(payload.novelId, async ({ db: tx }) => {
    await lockGlossaryMutationAndAssertNoActiveSession(tx, payload.novelId);
    const row = await readSemanticAuditEdition(episodeId, tx, true);
    if (!row || !matchesTarget(row, payload)) throw new SemanticAuditError('stale_edition', 409);
    const { edition, source } = row;
    const lines = new Map(
      semanticAuditLines(source.body, edition.translatedText).map((line) => [line.line, line])
    );
    const suggestions = new Map(
      result.suggestions.map((suggestion) => [suggestion.line, suggestion])
    );
    const confirmedTerms = (await loadConfirmedGlossaryTerms(payload.novelId, tx)).map(
      formatGlossaryNameSpacing
    );
    const expanded = expandConfirmedGlossaryTerms(confirmedTerms);
    const revised = new Map<number, string>();
    for (const patch of patches) {
      const line = lines.get(patch.line);
      const suggestion = suggestions.get(patch.line);
      if (!line || !suggestion || revised.has(patch.line))
        throw new SemanticAuditError('invalid_replacement', 422);
      if (
        line.before !== patch.before ||
        suggestion.before !== patch.before ||
        suggestion.source !== line.source
      )
        throw new SemanticAuditError('stale_line', 409);
      const replacement = verifySemanticAuditReplacement(line, patch.after, expanded);
      if (replacement === null) throw new SemanticAuditError('invalid_replacement', 422);
      revised.set(patch.line, replacement);
    }

    const changed = {
      body: edition
        .translatedText!.split(/(\r\n|\r|\n)/u)
        .map((part, index) => (index % 2 === 0 ? (revised.get(index / 2 + 1) ?? part) : part))
        .join(''),
      preface: edition.translatedPreface,
      afterword: edition.translatedAfterword,
    };
    const qualityWarnings = validateTranslation({
      sourceText: source.body!,
      translatedText: changed.body,
      prefaceText: source.preface,
      translatedPreface: changed.preface,
      afterwordText: source.afterword,
      translatedAfterword: changed.afterword,
      chunkCount: edition.chunkCount,
      confirmedTerms,
    });
    if (Array.isArray(edition.qualityWarnings)) {
      for (const value of edition.qualityWarnings) {
        const warning = readerQualityWarningSchema.safeParse(value);
        if (warning.success && warning.data.code === 'API_TRUNCATION')
          qualityWarnings.push(warning.data);
      }
    }

    const [receipt] = await publishEditedEditions(tx, [{ edition, source, changed }], {
      fingerprint: 'semantic-audit:' + payload.digest,
      confirmedTerms,
      review: () => ({
        qualityWarnings: qualityWarnings.length ? qualityWarnings : null,
        qualityRepair: {
          semanticAudit: { jobId, lines: [...revised.keys()].sort((a, b) => a - b) },
        },
      }),
    });
    const [published] = await tx
      .select({ completedAt: translations.completedAt })
      .from(translations)
      .where(eq(translations.id, receipt.editionId));
    return {
      editionId: receipt.editionId,
      translatedText: changed.body,
      translatedPreface: changed.preface,
      translatedAfterword: changed.afterword,
      qualityWarnings,
      origin: 'reviewed-repair',
      completedAt: published.completedAt!.toISOString(),
    };
  });
}
