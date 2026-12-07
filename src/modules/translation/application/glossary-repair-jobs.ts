import { createHash } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import { getDb } from '@/lib/db/client';
import { jobRuns, translations } from '@/lib/db/schema';
import { env } from '@/lib/env';
import { logger } from '@/lib/logger';
import { getJobQueue, type JobExecutionContext } from '@/modules/jobs/application/job-queue';
import { getJobRun } from '@/modules/jobs/application/job-runs';
import { withNovelWork } from '@/modules/jobs/application/novel-work-transaction';
import { JobDeferredError } from '@/modules/jobs/domain/job-deferred-error';
import { JobLeaseLostError } from '@/modules/jobs/domain/job-lease-lost-error';
import {
  expandConfirmedGlossaryTerms,
  formatGlossaryNameSpacing,
  type GlossaryCheckTerm,
} from '../domain/glossary-matching';
import { splitTranslationLines } from '../domain/line-structure';
import type { FrozenSessionSummaryRuntime, TranslationProvider } from '../domain/provider';
import {
  createTranslationProvider,
  resolveProviderKind,
  validateFrozenWorkloadRuntimeProfile,
} from '../infra/translation-provider-factory';
import {
  assertNoActiveGlossarySession,
  GlossarySessionActiveError,
  lockGlossaryMutationAndAssertNoActiveSession,
} from './glossary-session-guard';
import { loadConfirmedGlossaryTerms } from './load-translation-context';
import { EpisodeTranslationActiveError, publishEditedEditions } from './publish-edited-editions';
import {
  findMissedGlossaryTerms,
  GLOSSARY_MISMATCH_WARNING_CODE,
  validateEditedTranslation,
} from './quality-validation';
import { buildSurgicalGlossaryRepair, shouldAdoptGlossaryRepair } from './repair-translation';
import {
  captureWorkloadRuntimeProfile,
  resolveTranslationSettingsOwnerUserId,
} from './request-translation';
import { parseResidueCursor, readQualityEditionPage } from './scan-novel-residue';
import { isCurrentAuditEdition, readSemanticAuditEdition } from './semantic-audit';
import { getServerModelSettings } from './server-model-settings';
import { callTranslationProviderWithJobGuard } from './translation-provider-execution';

const kind = 'translation.glossary-repair';

interface RepairTarget {
  episodeId: string;
  editionId: string;
  sourceChecksum: string;
}

export interface NovelGlossaryRepairPayload {
  novelId: string;
  ownerUserId: string;
  episodes: RepairTarget[];
  glossaryDigest: string;
  worker: FrozenSessionSummaryRuntime;
  reviewer?: FrozenSessionSummaryRuntime;
}

export interface NovelGlossaryRepairReceipt {
  jobId: string | null;
  queued: number;
  skippedUnrepairable: number;
  alreadyQueued: number;
}

function hash(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function digestGlossary(terms: Awaited<ReturnType<typeof loadConfirmedGlossaryTerms>>) {
  return hash(terms.toSorted((left, right) => left.id.localeCompare(right.id)));
}

function hasGlossaryWarning(warnings: unknown) {
  return (
    Array.isArray(warnings) &&
    warnings.some((warning) => warning?.code === GLOSSARY_MISMATCH_WARNING_CODE)
  );
}

function planRepair(source: string, draft: string, confirmed: readonly GlossaryCheckTerm[]) {
  const missed = findMissedGlossaryTerms(source, draft, confirmed);
  return { missed, plan: buildSurgicalGlossaryRepair(source, draft, missed, confirmed) };
}

async function freezeRepairRuntime(modelName: string, workload: 'translate' | 'compare') {
  const providerKind = resolveProviderKind({
    modelName,
    providerPreference: env.TRANSLATION_PROVIDER,
    deepSeekApiKey: env.DEEPSEEK_API_KEY,
    openRouterApiKey: env.OPENROUTER_API_KEY,
    cpaApiKey: env.CPA_KEY,
    openCodeGoApiKey: env.OPENCODE_API_KEY,
  });
  const runtimeProfile = captureWorkloadRuntimeProfile(workload, modelName, providerKind);
  const validation = await validateFrozenWorkloadRuntimeProfile({
    workload,
    modelName,
    providerKind,
    runtimeProfile,
  });
  if (validation.status === 'unknown-model')
    throw new Error(`Unknown translation model: ${modelName}`);
  return { modelName, providerKind, ...runtimeProfile };
}

export async function startNovelGlossaryRepairJob(
  novelId: string,
  ownerUserId: string
): Promise<NovelGlossaryRepairReceipt> {
  return withNovelWork(novelId, async (admission) => {
    const { db } = admission;
    await assertNoActiveGlossarySession(novelId, db);
    const dedupeKey = `${kind}:${novelId}`;
    const [active] = await db
      .select({ id: jobRuns.id, payload: jobRuns.payloadJson })
      .from(jobRuns)
      .where(and(eq(jobRuns.dedupeKey, dedupeKey), inArray(jobRuns.status, ['queued', 'running'])))
      .limit(1);
    if (active) {
      const payload = active.payload as NovelGlossaryRepairPayload;
      return {
        jobId: active.id,
        queued: 0,
        skippedUnrepairable: 0,
        alreadyQueued: payload.episodes.length,
      };
    }

    const confirmed = await loadConfirmedGlossaryTerms(novelId, db);
    const expanded = expandConfirmedGlossaryTerms(confirmed);
    const episodes: RepairTarget[] = [];
    let skippedUnrepairable = 0;
    let after: ReturnType<typeof parseResidueCursor> = null;
    do {
      const page = await readQualityEditionPage(db, novelId, after, { canonicalOnly: true });
      for (const row of page.items) {
        if (!hasGlossaryWarning(row.qualityWarnings)) continue;
        const { sourceChecksum, editionChecksum, source, draft } = row;
        if (
          !sourceChecksum?.trim() ||
          sourceChecksum === 'unknown' ||
          sourceChecksum !== editionChecksum ||
          !source.body?.trim() ||
          !draft.body?.trim() ||
          !planRepair(source.body, draft.body, expanded).plan
        ) {
          skippedUnrepairable++;
          continue;
        }
        episodes.push({ episodeId: row.episodeId, editionId: row.translationId, sourceChecksum });
      }
      after = page.next ? parseResidueCursor(page.next) : null;
    } while (after);

    if (!episodes.length) return { jobId: null, queued: 0, skippedUnrepairable, alreadyQueued: 0 };
    const settings = await getServerModelSettings();
    const reviewerModel =
      settings.workloadOverrides.compare ?? settings.workloadOverrides.bootstrap;
    const [worker, reviewer] = await Promise.all([
      freezeRepairRuntime(settings.workloadOverrides.translate ?? settings.modelName, 'translate'),
      reviewerModel ? freezeRepairRuntime(reviewerModel, 'compare') : undefined,
    ]);
    const payload: NovelGlossaryRepairPayload = {
      novelId,
      ownerUserId,
      episodes,
      glossaryDigest: digestGlossary(confirmed),
      worker,
      reviewer,
    };
    const job = await getJobQueue().enqueue(kind, payload, {
      entityType: 'novel',
      entityId: novelId,
      dedupeKey,
      admission,
    });
    return { jobId: job.id, queued: episodes.length, skippedUnrepairable, alreadyQueued: 0 };
  });
}

function matchesTarget(
  row: Awaited<ReturnType<typeof readSemanticAuditEdition>>,
  novelId: string,
  target: RepairTarget
): row is NonNullable<typeof row> {
  return (
    !!row &&
    row.novelId === novelId &&
    isCurrentAuditEdition(row, target.editionId, target.sourceChecksum) &&
    hasGlossaryWarning(row.edition.qualityWarnings)
  );
}

async function repairEpisode(
  payload: NovelGlossaryRepairPayload,
  target: RepairTarget,
  context: JobExecutionContext<NovelGlossaryRepairPayload>,
  providerFor: (runtime: FrozenSessionSummaryRuntime) => TranslationProvider
): Promise<'updated' | 'skipped' | 'failed'> {
  const { novelId } = payload;
  const row = await readSemanticAuditEdition(target.episodeId);
  const fingerprint = 'glossary-repair:' + hash([context.job.id, target]);
  if (!matchesTarget(row, novelId, target)) {
    const [published] = await readPublishedRepair(target.editionId, fingerprint);
    return published ? 'updated' : 'skipped';
  }

  const confirmed = await loadConfirmedGlossaryTerms(novelId);
  if (digestGlossary(confirmed) !== payload.glossaryDigest) return 'skipped';
  const expanded = expandConfirmedGlossaryTerms(confirmed);
  const { source, edition } = row;
  const draft = {
    body: edition.translatedText,
    preface: edition.translatedPreface,
    afterword: edition.translatedAfterword,
  };
  const sourceBody = source.body;
  if (!sourceBody || !draft.body) return 'skipped';
  const warningFor = (body: string) =>
    validateEditedTranslation(
      source,
      { ...draft, body },
      edition.chunkCount,
      expanded,
      edition.qualityWarnings
    );

  let body = draft.body;
  let warnings = warningFor(body);
  let providerFailed = false;
  const runtimes = payload.reviewer ? [payload.worker, payload.reviewer] : [payload.worker];
  for (const runtime of runtimes) {
    const { missed, plan } = planRepair(sourceBody, body, expanded);
    if (!plan) break;
    await assertNoActiveGlossarySession(novelId);
    try {
      const reply = await callTranslationProviderWithJobGuard(
        providerFor(runtime),
        plan.request,
        undefined,
        context.guard
      );
      const candidate = plan.apply(reply.translatedText, reply.finishReason);
      if (candidate === null) continue;
      const repairedWarnings = warningFor(candidate);
      if (
        !shouldAdoptGlossaryRepair({
          missedBefore: missed.length,
          missedAfter: findMissedGlossaryTerms(sourceBody, candidate, expanded).length,
          originalWarnings: warnings,
          repairedWarnings,
          retryHadApiTruncation: reply.finishReason === 'length',
        })
      )
        continue;

      body = candidate;
      warnings = repairedWarnings;
    } catch (error) {
      if (error instanceof JobLeaseLostError) throw error;
      providerFailed = true;
      logger.warn('Surgical glossary repair request failed', {
        jobId: context.job.id,
        episodeId: target.episodeId,
        errorType: error instanceof Error ? error.name : 'unknown',
      });
    }
  }
  if (body === draft.body) return providerFailed ? 'failed' : 'skipped';

  const originalLines = splitTranslationLines(draft.body);
  const lines = splitTranslationLines(body).flatMap(({ text, index }) =>
    text !== originalLines[index].text ? [index + 1] : []
  );

  return withNovelWork(
    novelId,
    async ({ db }) => {
      await lockGlossaryMutationAndAssertNoActiveSession(db, novelId);
      const current = await readSemanticAuditEdition(target.episodeId, db, true);
      if (!matchesTarget(current, novelId, target)) return 'skipped';
      const currentTerms = await loadConfirmedGlossaryTerms(novelId, db);
      if (digestGlossary(currentTerms) !== payload.glossaryDigest) return 'skipped';

      const changed = { ...draft, body };
      const currentWarnings = validateEditedTranslation(
        current.source,
        changed,
        current.edition.chunkCount,
        currentTerms,
        current.edition.qualityWarnings
      );
      await publishEditedEditions(
        db,
        [{ edition: current.edition, source: current.source, changed }],
        {
          fingerprint,
          confirmedTerms: currentTerms.map(formatGlossaryNameSpacing),
          review: () => ({
            qualityWarnings: currentWarnings.length ? currentWarnings : null,
            qualityRepair: {
              glossaryRepair: { attempted: true, adopted: true, jobId: context.job.id, lines },
            },
          }),
        }
      );
      return 'updated';
    },
    context.guard
  );
}

async function readPublishedRepair(editionId: string, fingerprint: string) {
  return getDb()
    .select({ id: translations.id })
    .from(translations)
    .where(
      and(
        eq(translations.replacesTranslationId, editionId),
        eq(translations.promptFingerprint, fingerprint)
      )
    )
    .limit(1);
}

export async function runNovelGlossaryRepairJob(
  payload: NovelGlossaryRepairPayload,
  context: JobExecutionContext<NovelGlossaryRepairPayload>
) {
  const current = await getJobRun(context.job.id);
  const previous = current?.resultJson as Partial<{
    processed: number;
    updated: number;
    skipped: number;
    failed: number;
  }> | null;
  const progress = {
    stage: 'repairing',
    processed: previous?.processed ?? 0,
    total: payload.episodes.length,
    updated: previous?.updated ?? 0,
    skipped: previous?.skipped ?? 0,
    failed: previous?.failed ?? 0,
  };
  const providers = new Map<FrozenSessionSummaryRuntime, TranslationProvider>();
  function providerFor(runtime: FrozenSessionSummaryRuntime) {
    const existing = providers.get(runtime);
    if (existing) return existing;
    const provider = createTranslationProvider(runtime.modelName, undefined, undefined, {
      providerKind: runtime.providerKind,
      runtimeProfile: runtime,
      userId: resolveTranslationSettingsOwnerUserId(payload.ownerUserId),
    });
    providers.set(runtime, provider);
    return provider;
  }

  await context.updateProgress(progress);
  for (const target of payload.episodes.slice(progress.processed)) {
    let outcome: 'updated' | 'skipped' | 'failed';
    try {
      outcome = await repairEpisode(payload, target, context, providerFor);
    } catch (error) {
      if (error instanceof GlossarySessionActiveError)
        throw new JobDeferredError('Translation session active', error.delayMs);
      if (!(error instanceof EpisodeTranslationActiveError)) throw error;
      outcome = 'skipped';
    }
    progress[outcome]++;
    progress.processed++;
    await context.updateProgress(progress);
  }
  return { ...progress, stage: 'completed' };
}
