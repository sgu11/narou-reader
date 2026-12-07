import { GLOSSARY_NAME_CATEGORIES, isGlossaryName } from '../domain/glossary-entry';
import { EpisodeWorkChanged, selectEpisodeWork } from './episode-work-selection';
import type { EpisodeWorkSelection } from '../api/episode-work-schema';
import { activeTranslationWork } from './active-translation-sql';
import { listReadingWindow } from './reading-window';
import type { ReadingWindow } from '../domain/reading-preparation';
import { collectEpisode } from '@/modules/catalog/application/ingest-episodes';
import { hasMatchingWarning, selectedKoreanEditionId } from './quality-warning-sql';
import { listUntranslatedEpisodes } from './untranslated-episodes';
import { listParagraphShortfallEpisodeIds } from '@/modules/catalog/infra/episode-list-translations';
import { getServerModelSettings } from './server-model-settings';
import {
  withNovelWork,
  type JobAdmission,
} from '@/modules/jobs/application/novel-work-transaction';
import { randomUUID } from 'crypto';
import { and, asc, eq, gt, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { getDefaultUserId } from '@/lib/auth/default-user';
import { getDb } from '@/lib/db/client';
import {
  episodes,
  novelGlossaries,
  novelGlossaryEntries,
  translationSessions,
  translations,
} from '@/lib/db/schema';
import { env, resolveInstanceModel, resolveRuntimeWorkloadProfile } from '@/lib/env';
import { getLockedEpisodeTranslationModel } from './episode-model-policy';
import { logger } from '@/lib/logger';
import { publishNovelEvent } from '@/modules/events/application/publish-event';
import { resolveUserId } from '@/modules/identity/application/resolve-user-context';
import { getJobQueue, type JobExecutionGuard } from '@/modules/jobs/application/job-queue';
import { JobDeferredError } from '@/modules/jobs/domain/job-deferred-error';
import { JobLeaseLostError } from '@/modules/jobs/domain/job-lease-lost-error';
import type { ConfirmedTranslationTerm } from '../domain/glossary-entry';
import {
  resolveProviderKind,
  validateFrozenTranslationRuntimeProfile,
  validateFrozenWorkloadRuntimeProfile,
  type TranslationProviderKind,
} from '../infra/translation-provider-factory';
import {
  episodePipelinePromptVersion,
  isEpisodeWorkerModel,
  MUSE_EPISODE_WORKER,
} from '../domain/episode-pipeline';
import { isModelForTranslationProvider } from '../domain/provider-routing';
import { isSupportedTranslationModel } from '../infra/model-catalog';
import { callChatCompletion } from '../infra/chat-completion';
import { computePromptFingerprint } from './prompt-fingerprint';
import {
  canClaimTranslationForProcessing,
  captureWorkloadRuntimeProfile,
  captureReviewerRuntimeProfile,
  captureTranslationRuntimeProfile,
  getActiveTranslationLeaseRetryDelay,
  getTranslationLeaseRetryDelayFromState,
  isExpiredTranslationProcessingLease,
  processQueuedTranslation,
  RETRYABLE_FAILED_TRANSLATION_CODES,
} from './request-translation';
import { lockGlossaryMutation } from './glossary-session-guard';
import { renderGlossaryPrompt } from './render-glossary-prompt';
import {
  extractEpisodeAuthorAnnotations,
  loadNovelStoryRecap,
  loadRecentTranslationContext,
} from './load-translation-context';
import type { TranslationContextPackEpisode } from './translation-context-pack';
import {
  buildStoryRecapEvidence,
  decodeStoryRecap,
  parseStoryRecap,
  renderStoryRecap,
  shouldGenerateSummary,
  STORY_RECAP_SYSTEM_PROMPT,
  type StoryRecap,
} from './translation-story-recap';
import type { FrozenTranslationRuntimeProfile } from '../domain/provider';
import type { SessionAdvancePayload, SessionSummaryPayload } from './translation-sessions';

export const SESSION_LEASE_MS = 15 * 60 * 1000;
const SESSION_LEASE_HEARTBEAT_MS = 30_000;
const MAX_WAIT_RETRIES = 5;
const MAX_TRANSIENT_TRANSLATION_RETRIES = 4;
export const SESSION_GLOSSARY_REFRESH_BATCH_SIZE = 20;

type ClaimedSession = {
  skippedIndexes: number[];
  prepareReading: boolean;
  id: string;
  novelId: string;
  modelName: string;
  provider: string;
  promptFingerprint: string | null;
  glossarySnapshot: string | null;
  glossaryTermsSnapshot: ConfirmedTranslationTerm[] | null;
  runtimeProfileSnapshot: FrozenTranslationRuntimeProfile | null;
  globalPrompt: string;
  contextSummary: string | null;
  creatorUserId: string | null;
  leaseToken: string;
};

export class NoUntranslatedEpisodesError extends Error {}

export class InvalidEpisodeWorkModel extends Error {}

export async function resolveSessionWorkerModel(
  settings: Pick<
    Awaited<ReturnType<typeof getServerModelSettings>>,
    'modelName' | 'workloadOverrides'
  >,
  lockedModel?: string,
  explicitModel?: string
) {
  if (lockedModel) return lockedModel;
  if (!explicitModel) {
    return resolveInstanceModel(settings.workloadOverrides?.translate, settings.modelName);
  }
  const provider = env.TRANSLATION_PROVIDER;
  if (
    !isModelForTranslationProvider(explicitModel, provider) ||
    !isEpisodeWorkerModel(explicitModel, provider) ||
    !(await isSupportedTranslationModel(explicitModel, provider))
  ) {
    throw new InvalidEpisodeWorkModel(
      `Unknown translation model for provider ${provider}: ${explicitModel}`
    );
  }
  return explicitModel;
}

export class ActiveTranslationSessionError extends Error {
  constructor(
    readonly novelId: string,
    readonly sessionId: string,
    readonly modelName?: string
  ) {
    super('A translation session is already active for this novel');
    this.name = 'ActiveTranslationSessionError';
  }
}

type SessionGlossaryEntry = {
  id?: string;
  placeBaseId?: string | null;
  termJa: string;
  termKo: string;
  reading: string | null;
  category: string;
  notes: string | null;
  importance: number;
};

export function buildSessionPromptSnapshot(input: {
  provider: string;
  modelName: string;
  globalPrompt: string;
  glossaryVersion: number;
  styleGuide: string;
  entries: SessionGlossaryEntry[];
  runtimeProfile: FrozenTranslationRuntimeProfile;
}): {
  glossarySnapshot: string;
  glossaryTermsSnapshot: ConfirmedTranslationTerm[];
  promptFingerprint: string;
} {
  const names = input.entries.filter(isGlossaryName);
  const glossarySnapshot = renderGlossaryPrompt(names, input.styleGuide, {
    includeGlossaryTable: false,
  });
  return {
    glossarySnapshot,
    glossaryTermsSnapshot: names.map(
      ({ id, placeBaseId, termJa, termKo, category, importance, reading, notes }) => ({
        ...(id ? { id } : {}),
        ...(placeBaseId ? { placeBaseId } : {}),
        termJa,
        termKo,
        category,
        importance,
        ...(reading ? { reading } : {}),
        ...(notes ? { notes } : {}),
      })
    ),
    promptFingerprint: computePromptFingerprint({
      provider: input.provider,
      modelName: input.modelName,
      promptVersion: episodePipelinePromptVersion(input.runtimeProfile.episodePipeline) ?? 'v3',
      globalPrompt: input.globalPrompt,
      styleGuide: glossarySnapshot,
      glossaryVersion: input.glossaryVersion,
      sessionMode: true,
      runtimeProfile: input.runtimeProfile,
      confirmedTerms: names,
    }),
  };
}

export function resolveSessionGlossarySnapshot(
  glossarySnapshot: string | null,
  legacyRenderedGlossary: string
): string {
  return glossarySnapshot ?? legacyRenderedGlossary;
}

export function resolveSessionSummaryRuntime(input: {
  modelName: string;
  providerKind: TranslationProviderKind;
  runtimeProfileSnapshot?: FrozenTranslationRuntimeProfile | null;
}) {
  const frozen = input.runtimeProfileSnapshot?.sessionSummary;
  if (frozen) {
    return {
      modelName: frozen.modelName,
      providerKind: frozen.providerKind,
      profile: {
        reasoning: frozen.reasoning,
        maxTokens: frozen.maxTokens,
      },
    };
  }
  const profile = resolveRuntimeWorkloadProfile('summary', input.modelName, input.providerKind);
  return {
    modelName: input.modelName,
    providerKind: input.providerKind,
    profile: {
      reasoning: profile.reasoning,
      maxTokens: profile.maxTokens,
    },
  };
}

export function shouldAbortSessionTranslationBeforeProvider(input: {
  sessionStatus: string;
  leaseOwned: boolean;
}): boolean {
  return input.sessionStatus !== 'active';
}

export function ownsLiveTranslationSessionLease(
  input: {
    status: string;
    currentLeaseToken: string | null;
    leaseToken: string;
    leaseExpiresAt: Date | null;
  },
  now: Date = new Date()
): boolean {
  return (
    input.status === 'active' &&
    input.currentLeaseToken === input.leaseToken &&
    input.leaseExpiresAt != null &&
    input.leaseExpiresAt > now
  );
}

export type SessionRecoveryAction =
  | { kind: 'none' }
  | { kind: 'refresh' }
  | {
      kind: 'advance';
      currentIndex: number;
      leaseRecovery: boolean;
      delayMs: number;
    };

export function selectSessionRecoveryAction(input: {
  status: string;
  expectedNextIndex: number;
  currentIndex: number;
  totalEpisodes: number;
  leaseExpiresAt: Date | null;
  now?: Date;
}): SessionRecoveryAction {
  if (input.status === 'completed' && input.currentIndex >= input.totalEpisodes) {
    return { kind: 'refresh' };
  }
  if (input.status !== 'active') {
    return { kind: 'none' };
  }
  if (input.expectedNextIndex !== input.currentIndex) {
    return {
      kind: 'advance',
      currentIndex: input.expectedNextIndex,
      leaseRecovery: false,
      delayMs: 0,
    };
  }

  if (!input.leaseExpiresAt) {
    return {
      kind: 'advance',
      currentIndex: input.currentIndex,
      leaseRecovery: false,
      delayMs: 0,
    };
  }

  const now = input.now ?? new Date();
  const delayMs = Math.max(1_000, input.leaseExpiresAt.getTime() - now.getTime() + 100);
  return {
    kind: 'advance',
    currentIndex: input.currentIndex,
    leaseRecovery: true,
    delayMs,
  };
}

export function buildSessionRecoveryDeferral(
  action: SessionRecoveryAction,
  currentIndex: number
): JobDeferredError | null {
  if (action.kind !== 'advance' || !action.leaseRecovery) return null;
  return new JobDeferredError(
    'Session remains owned by another worker; waiting for its domain lease',
    action.delayMs,
    {
      stage: 'waiting-for-session-lease',
      currentIndex,
      nextIndex: action.currentIndex,
    }
  );
}

export async function createTranslationSession(
  novelId: string,
  selection:
    | string[]
    | { missingLimit: number | 'all' }
    | { shortfallOnly: true }
    | { qualityWarningCode: string }
    | { reading: ReadingWindow }
    | { episodeWork: EpisodeWorkSelection; expected: string },
  modelNameOverride?: string
): Promise<{ sessionId: string; modelName: string; provider: string; total: number }> {
  const userId = await resolveUserId();
  const [settings, lockedModel] = await Promise.all([
    getServerModelSettings(),
    getLockedEpisodeTranslationModel(novelId),
  ]);
  const workloadOverrides = asWorkloadOverrides(settings?.workloadOverrides);
  const episodeWork =
    !Array.isArray(selection) && 'episodeWork' in selection ? selection.episodeWork : undefined;
  const modelName = await resolveSessionWorkerModel(
    settings,
    lockedModel,
    episodeWork?.modelName ?? modelNameOverride
  );
  const globalPrompt = settings.globalPrompt;
  const providerPreference = env.TRANSLATION_PROVIDER;
  const provider = resolveProviderKind({
    modelName,
    deepSeekApiKey: env.DEEPSEEK_API_KEY,
    openRouterApiKey: env.OPENROUTER_API_KEY,
    cpaApiKey: env.CPA_KEY,
    openCodeGoApiKey: env.OPENCODE_API_KEY,
    providerPreference,
  });
  const summaryModelName = resolveInstanceModel(workloadOverrides?.summary, settings?.modelName);
  const summaryProvider = resolveProviderKind({
    modelName: summaryModelName,
    deepSeekApiKey: env.DEEPSEEK_API_KEY,
    openRouterApiKey: env.OPENROUTER_API_KEY,
    cpaApiKey: env.CPA_KEY,
    openCodeGoApiKey: env.OPENCODE_API_KEY,
    providerPreference,
  });
  const summaryProfile = captureWorkloadRuntimeProfile(
    'summary',
    summaryModelName,
    summaryProvider
  );
  const runtimeProfile: FrozenTranslationRuntimeProfile = {
    ...captureTranslationRuntimeProfile(modelName, provider),
    ...(episodeWork?.reasoning === 'low' && modelName !== MUSE_EPISODE_WORKER
      ? { reasoning: 'low' }
      : {}),
    sessionSummary: {
      ...summaryProfile,
      modelName: summaryModelName,
      providerKind: summaryProvider,
    },
  };
  const reviewerModelName = workloadOverrides?.compare ?? workloadOverrides?.bootstrap;
  if (reviewerModelName && !lockedModel) {
    runtimeProfile.reviewer = captureReviewerRuntimeProfile(reviewerModelName, providerPreference);
    await validateFrozenWorkloadRuntimeProfile({
      workload: 'compare',
      modelName: runtimeProfile.reviewer.modelName,
      runtimeProfile: runtimeProfile.reviewer,
      providerKind: runtimeProfile.reviewer.providerKind,
    });
  }
  await validateFrozenTranslationRuntimeProfile({
    modelName,
    runtimeProfile,
    providerKind: provider,
  });
  await validateFrozenWorkloadRuntimeProfile({
    workload: 'summary',
    modelName: summaryModelName,
    runtimeProfile: summaryProfile,
    providerKind: summaryProvider,
  });

  const session = await withNovelWork(novelId, async (admission) => {
    const tx = admission.db;
    await lockGlossaryMutation(tx, novelId);
    const [active] = await tx
      .select({ id: translationSessions.id, modelName: translationSessions.modelName })
      .from(translationSessions)
      .where(
        and(eq(translationSessions.novelId, novelId), eq(translationSessions.status, 'active'))
      )
      .limit(1);
    if (active) throw new ActiveTranslationSessionError(novelId, active.id, active.modelName);
    let members: string[];
    if (Array.isArray(selection)) {
      members = selection;
    } else if ('shortfallOnly' in selection) {
      members = await listParagraphShortfallEpisodeIds(tx, novelId, { excludeActive: true });
    } else if ('qualityWarningCode' in selection) {
      const rows = await tx
        .select({ id: episodes.id })
        .from(episodes)
        .innerJoin(translations, eq(translations.id, selectedKoreanEditionId(episodes.id)))
        .where(
          and(
            eq(episodes.novelId, novelId),
            eq(episodes.fetchStatus, 'fetched'),
            isNull(episodes.orphanedAt),
            hasMatchingWarning(translations.qualityWarnings, {
              code: selection.qualityWarningCode,
              actionable: true,
            }),
            sql`not exists (select 1 from translations t where t.episode_id = ${episodes.id}
            and t.target_language = 'ko' and ${activeTranslationWork})`
          )
        )
        .orderBy(asc(episodes.episodeNumber), asc(episodes.id));
      members = rows.map(({ id }) => id);
    } else if ('episodeWork' in selection) {
      const { targets, preview } = await selectEpisodeWork(tx, novelId, {
        ...selection.episodeWork,
        modelName,
      });
      if (preview.signature !== selection.expected) throw new EpisodeWorkChanged();
      members = targets.map(({ id }) => id);
    } else if ('reading' in selection) {
      const window = await listReadingWindow(tx, novelId, selection.reading);
      members = window
        .filter(
          (episode) => episode.fetchStatus !== 'fetched' || (!episode.available && !episode.pending)
        )
        .map(({ id }) => id);
    } else {
      const rows = await listUntranslatedEpisodes(
        tx,
        novelId,
        selection.missingLimit === 'all' ? undefined : selection.missingLimit
      );
      members = rows.map(({ id }) => id);
    }
    if (!members.length) return null;

    const [[glossary], entries] = await Promise.all([
      tx
        .select({
          glossary: novelGlossaries.glossary,
          glossaryVersion: novelGlossaries.glossaryVersion,
        })
        .from(novelGlossaries)
        .where(eq(novelGlossaries.novelId, novelId))
        .limit(1),
      tx
        .select({
          id: novelGlossaryEntries.id,
          placeBaseId: novelGlossaryEntries.placeBaseId,
          termJa: novelGlossaryEntries.termJa,
          termKo: novelGlossaryEntries.termKo,
          reading: novelGlossaryEntries.reading,
          category: novelGlossaryEntries.category,
          notes: novelGlossaryEntries.notes,
          importance: novelGlossaryEntries.importance,
        })
        .from(novelGlossaryEntries)
        .where(
          and(
            eq(novelGlossaryEntries.novelId, novelId),
            eq(novelGlossaryEntries.status, 'confirmed'),
            inArray(novelGlossaryEntries.category, GLOSSARY_NAME_CATEGORIES)
          )
        ),
    ]);
    const glossaryVersion = glossary?.glossaryVersion ?? 1;
    const snapshot = buildSessionPromptSnapshot({
      provider,
      modelName,
      globalPrompt,
      glossaryVersion,
      styleGuide: glossary?.glossary ?? '',
      entries,
      runtimeProfile,
    });
    const [created] = await tx
      .insert(translationSessions)
      .values({
        novelId,
        status: 'active',
        provider,
        modelName,
        glossaryVersion,
        glossarySnapshot: snapshot.glossarySnapshot,
        glossaryTermsSnapshot: snapshot.glossaryTermsSnapshot,
        runtimeProfileSnapshot: runtimeProfile,
        promptFingerprint: snapshot.promptFingerprint,
        creatorUserId: userId,
        expectedNextIndex: 0,
        episodePlan: members,
        prepareReading:
          !Array.isArray(selection) &&
          ('reading' in selection ||
            ('episodeWork' in selection && selection.episodeWork.action === 'prepare')),
        isCorrection:
          !Array.isArray(selection) &&
          ('shortfallOnly' in selection ||
            'qualityWarningCode' in selection ||
            ('episodeWork' in selection && selection.episodeWork.filter === 'paragraph-shortfall')),
        globalPrompt,
      })
      .returning({ id: translationSessions.id });
    if (!created) {
      throw new Error('Failed to create translation session');
    }
    await queueSessionAdvance(
      {
        sessionId: created.id,
        novelId,
        ownerUserId: userId,
        episodeIds: members,
        currentIndex: 0,
      },
      admission
    );
    return { id: created.id, total: members.length };
  });

  if (!session) throw new NoUntranslatedEpisodesError();
  return { sessionId: session.id, modelName, provider, total: session.total };
}

export async function advanceSession(
  payload: SessionAdvancePayload,
  jobGuard?: JobExecutionGuard
): Promise<void> {
  await jobGuard?.assertLease();
  let session = await claimSessionLease(payload.sessionId, payload.novelId, payload.currentIndex);
  if (!session) {
    const action = await getSessionRecoveryAction(payload);
    if (
      action.kind === 'advance' &&
      !action.leaseRecovery &&
      action.currentIndex === payload.currentIndex
    ) {
      session = await claimSessionLease(payload.sessionId, payload.novelId, payload.currentIndex);
    }
  }
  if (!session) {
    await jobGuard?.assertLease();
    await recoverSessionSchedule(payload, jobGuard);
    return;
  }

  const stopHeartbeat = createSessionLeaseHeartbeat(
    session.id,
    session.leaseToken,
    payload.currentIndex
  );
  try {
    await jobGuard?.assertLease();
    if (payload.currentIndex >= payload.episodeIds.length) {
      await jobGuard?.assertLease();
      const completed = await completeSession(session, payload, jobGuard);
      if (!completed) await recoverSessionSchedule(payload, jobGuard);
      return;
    }

    if (session.skippedIndexes.includes(payload.currentIndex)) {
      const skipped = new Set(session.skippedIndexes);
      let nextIndex = payload.currentIndex + 1;
      while (skipped.has(nextIndex)) nextIndex++;
      const advanced = await advanceSessionCursor(
        session,
        payload,
        null,
        jobGuard,
        undefined,
        nextIndex
      );
      if (!advanced) await recoverSessionSchedule(payload, jobGuard);
      return;
    }
    const episodeId = payload.episodeIds[payload.currentIndex];
    const findEpisode = () =>
      getDb()
        .select({
          id: episodes.id,
          episodeNumber: episodes.episodeNumber,
          fetchStatus: episodes.fetchStatus,
          orphanedAt: episodes.orphanedAt,
          rawHtmlChecksum: episodes.rawHtmlChecksum,
          rawTextJa: episodes.rawTextJa,
          normalizedTextJa: episodes.normalizedTextJa,
          prefaceJa: episodes.prefaceJa,
          afterwordJa: episodes.afterwordJa,
        })
        .from(episodes)
        .where(and(eq(episodes.id, episodeId), eq(episodes.novelId, payload.novelId)))
        .limit(1);
    let [episode] = await findEpisode();

    if (
      session.prepareReading &&
      episode &&
      !episode.orphanedAt &&
      episode.fetchStatus !== 'fetched'
    ) {
      try {
        const collected = await collectEpisode(payload.novelId, episodeId, jobGuard);
        if (collected === 'fetching' || collected === 'pending') {
          throw new JobDeferredError('Another worker is collecting this chapter', 10_000, {
            stage: 'waiting-for-source',
            currentIndex: payload.currentIndex,
          });
        }
        [episode] = await findEpisode();
      } catch (error) {
        if (error instanceof JobLeaseLostError || error instanceof JobDeferredError) throw error;
        logger.warn('Reading preparation could not collect a chapter', {
          novelId: payload.novelId,
          episodeId,
        });
        const advanced = await advanceSessionCursor(
          session,
          payload,
          episode.episodeNumber,
          jobGuard,
          undefined,
          undefined,
          true
        );
        if (!advanced) await recoverSessionSchedule(payload, jobGuard);
        return;
      }
    }

    if (
      !episode?.normalizedTextJa ||
      (session.prepareReading && (episode.orphanedAt || episode.fetchStatus !== 'fetched'))
    ) {
      await jobGuard?.assertLease();
      const advanced = await advanceSessionCursor(
        session,
        payload,
        episode?.episodeNumber ?? null,
        jobGuard,
        undefined,
        undefined,
        session.prepareReading
      );
      if (!advanced) await recoverSessionSchedule(payload, jobGuard);
      return;
    }

    const glossary = await loadSessionGlossary(session, payload.novelId);
    if (!(await sessionLeaseIsOwned(session.id, session.leaseToken, payload.currentIndex))) {
      await recoverSessionSchedule(payload, jobGuard);
      return;
    }
    const sourceChecksum = episode.rawHtmlChecksum ?? 'unknown';
    const provider = session.provider as TranslationProviderKind;
    const fingerprint = session.promptFingerprint ?? '';
    const promptVersion =
      episodePipelinePromptVersion(session.runtimeProfileSnapshot?.episodePipeline) ?? 'v3';
    await jobGuard?.assertLease();
    const { created, reuse } = await withNovelWork(
      payload.novelId,
      async ({ db }) => {
        if (
          !(await sessionLeaseIsOwned(session.id, session.leaseToken, payload.currentIndex, db))
        ) {
          return { created: undefined, reuse: null };
        }
        if (session.prepareReading) {
          const [existing] = await db.execute<{ ready: boolean; pending: boolean }>(sql`
            select bool_or(t.status='available') as ready, bool_or(${activeTranslationWork}) as pending
            from translations t where t.episode_id=${episodeId} and t.target_language='ko'
              and t.session_id is distinct from ${session.id}::uuid
          `);
          if (existing.ready || existing.pending) {
            return { created: undefined, reuse: existing.ready ? 'ready' : 'pending' };
          }
        }
        const [created] = await db
          .insert(translations)
          .values({
            episodeId,
            targetLanguage: 'ko',
            provider,
            modelName: session.modelName,
            promptVersion,
            sourceChecksum,
            promptFingerprint: fingerprint,
            sessionId: session.id,
            status: 'queued',
          })
          .onConflictDoNothing()
          .returning({ id: translations.id, status: translations.status });
        return { created, reuse: null };
      },
      jobGuard
    );
    if (reuse === 'pending') {
      throw new JobDeferredError('Another worker is translating this chapter', 10_000, {
        stage: 'waiting-for-translation',
        currentIndex: payload.currentIndex,
      });
    }
    if (reuse === 'ready') {
      const advanced = await advanceSessionCursor(
        session,
        payload,
        episode.episodeNumber,
        jobGuard
      );
      if (!advanced) await recoverSessionSchedule(payload, jobGuard);
      return;
    }

    let translationId = created?.id;
    let status = created?.status;
    let processingLeaseExpiresAt: Date | null = null;
    let processingStartedAt: Date | null = null;
    if (!translationId) {
      const [existing] = await getDb()
        .select({
          id: translations.id,
          status: translations.status,
          errorCode: translations.errorCode,
          processingLeaseExpiresAt: translations.processingLeaseExpiresAt,
          processingStartedAt: translations.processingStartedAt,
        })
        .from(translations)
        .where(
          and(
            eq(translations.episodeId, episodeId),
            eq(translations.targetLanguage, 'ko'),
            eq(translations.provider, provider),
            eq(translations.modelName, session.modelName),
            eq(translations.promptVersion, promptVersion),
            eq(translations.sourceChecksum, sourceChecksum),
            eq(translations.promptFingerprint, fingerprint),
            eq(translations.sessionId, session.id)
          )
        )
        .limit(1);
      translationId = existing?.id;
      status = existing?.status;
      processingLeaseExpiresAt = existing?.processingLeaseExpiresAt ?? null;
      processingStartedAt = existing?.processingStartedAt ?? null;
      if (
        existing?.status === 'failed' &&
        !canClaimTranslationForProcessing(existing.status, existing.errorCode)
      ) {
        logger.warn('Session encountered a terminal translation failure; accounting step', {
          sessionId: session.id,
          translationId: existing.id,
          errorCode: existing.errorCode,
        });
        if (await sessionLeaseIsOwned(session.id, session.leaseToken, payload.currentIndex)) {
          await jobGuard?.assertLease();
          const advanced = await advanceSessionCursor(
            session,
            payload,
            episode.episodeNumber,
            jobGuard
          );
          if (!advanced) await recoverSessionSchedule(payload, jobGuard);
        } else {
          await recoverSessionSchedule(payload, jobGuard);
        }
        return;
      }
    }

    if (!translationId || !status) {
      if (!(await sessionLeaseIsOwned(session.id, session.leaseToken, payload.currentIndex))) {
        await recoverSessionSchedule(payload, jobGuard);
        return;
      }
      throw new Error('Session translation identity could not be resolved');
    }

    const summaryPayload: SessionSummaryPayload = {
      sessionId: session.id,
      novelId: payload.novelId,
      ownerUserId: payload.ownerUserId,
      episodeId,
      translationId,
      episodeNumber: episode.episodeNumber,
      episodeIds: payload.episodeIds,
      currentIndex: payload.currentIndex,
    };
    if (status === 'available') {
      const scheduled = await enqueueSessionSummary(session, summaryPayload, jobGuard);
      if (!scheduled) await recoverSessionSchedule(payload, jobGuard);
      return;
    }

    if (status === 'processing') {
      const liveTranslationLease = !isExpiredTranslationProcessingLease({
        status,
        processingLeaseExpiresAt,
        processingStartedAt,
      });
      if (!liveTranslationLease) {
      } else if (
        !(await sessionLeaseIsOwned(session.id, session.leaseToken, payload.currentIndex))
      ) {
        await recoverSessionSchedule(payload, jobGuard);
        return;
      } else {
        const delayMs = getTranslationLeaseRetryDelayFromState({
          status,
          processingLeaseExpiresAt,
          processingStartedAt,
        });
        throw new JobDeferredError(
          'Session episode is held by another translation worker',
          delayMs ?? 1_000,
          {
            stage: 'waiting-for-translation-lease',
            currentIndex: payload.currentIndex,
          }
        );
      }
    }

    if (status === 'failed') {
      await jobGuard?.assertLease();
      const [reset] = await withNovelWork(
        payload.novelId,
        ({ db }) =>
          db
            .update(translations)
            .set({
              status: 'queued',
              errorCode: null,
              errorMessage: null,
              completedAt: null,
              processingStartedAt: null,
              processingToken: null,
              processingLeaseExpiresAt: null,
              durationMs: null,
              updatedAt: new Date(),
            })
            .where(
              and(
                eq(translations.id, translationId),
                eq(translations.status, 'failed'),
                inArray(translations.errorCode, [...RETRYABLE_FAILED_TRANSLATION_CODES]),
                activeSessionLeaseCondition(session, payload.currentIndex)
              )
            )
            .returning({ id: translations.id }),
        jobGuard
      );
      if (!reset) {
        await recoverSessionSchedule(payload, jobGuard);
        return;
      }
    }

    const leaseOwned = await renewSessionLease(
      session.id,
      session.leaseToken,
      payload.currentIndex
    );
    const active = leaseOwned || (await sessionIsActive(session.id));
    if (
      shouldAbortSessionTranslationBeforeProvider({
        sessionStatus: active ? 'active' : 'cancelled',
        leaseOwned,
      })
    ) {
      await jobGuard?.assertLease();
      await abortUnownedSessionTranslation(translationId);
      return;
    }
    if (!leaseOwned) {
      await recoverSessionSchedule(payload, jobGuard);
      return;
    }

    try {
      const outcome = await processQueuedTranslation(
        {
          translationId,
          episodeId,
          novelId: payload.novelId,
          ownerUserId: session.creatorUserId ?? getDefaultUserId(),
          providerUserId: session.creatorUserId ?? getDefaultUserId(),
          sourceText: episode.normalizedTextJa,
          ...extractEpisodeAuthorAnnotations(episode.rawTextJa, episode.normalizedTextJa),
          prefaceText: episode.prefaceJa ?? undefined,
          afterwordText: episode.afterwordJa ?? undefined,
          provider,
          modelName: session.modelName,
          globalPrompt: session.globalPrompt,
          glossary,
          confirmedTerms: session.glossaryTermsSnapshot ?? undefined,
          promptFingerprint: fingerprint,
          runtimeProfile: session.runtimeProfileSnapshot ?? undefined,
          sessionId: session.id,
          contextSummary: session.contextSummary ?? undefined,
        },
        jobGuard
      );
      if (outcome !== 'available') {
        if (await sessionLeaseIsOwned(session.id, session.leaseToken, payload.currentIndex)) {
          const delayMs = await getActiveTranslationLeaseRetryDelay(translationId);
          if (delayMs != null) {
            throw new JobDeferredError(
              'Session episode was reclaimed by another translation worker',
              delayMs,
              {
                stage: 'waiting-for-translation-lease',
                currentIndex: payload.currentIndex,
              }
            );
          }
          await deferBusyEpisode(payload, jobGuard);
        } else if (await sessionIsActive(session.id)) {
          await recoverSessionSchedule(payload, jobGuard);
        }
        return;
      }
    } catch (error) {
      if (error instanceof JobLeaseLostError) throw error;
      if (error instanceof JobDeferredError) throw error;
      await handleSessionTranslationFailure(session, payload, translationId, error, jobGuard);
      return;
    }

    const scheduled = await enqueueSessionSummary(session, summaryPayload, jobGuard);
    if (!scheduled) await recoverSessionSchedule(payload, jobGuard);
  } finally {
    stopHeartbeat();
    await releaseSessionLease(session.id, session.leaseToken);
  }
}

export async function generateSessionSummary(
  payload: SessionSummaryPayload,
  jobGuard?: JobExecutionGuard
): Promise<void> {
  await jobGuard?.assertLease();
  if (payload.episodeIds[payload.currentIndex] !== payload.episodeId) {
    throw new Error('Session summary episode does not match the ordered session payload');
  }
  const session = await claimSessionLease(payload.sessionId, payload.novelId, payload.currentIndex);
  if (!session) {
    await jobGuard?.assertLease();
    await recoverSessionSchedule(
      {
        sessionId: payload.sessionId,
        novelId: payload.novelId,
        ownerUserId: payload.ownerUserId,
        episodeIds: payload.episodeIds,
        currentIndex: payload.currentIndex,
      },
      jobGuard
    );
    return;
  }

  const stopHeartbeat = createSessionLeaseHeartbeat(
    session.id,
    session.leaseToken,
    payload.currentIndex
  );
  try {
    await jobGuard?.assertLease();
    const [[episode], [translation]] = await Promise.all([
      getDb()
        .select({
          sourceText: episodes.normalizedTextJa,
          titleJa: episodes.titleJa,
          episodeNumber: episodes.episodeNumber,
          sourceChecksum: episodes.rawHtmlChecksum,
        })
        .from(episodes)
        .where(and(eq(episodes.id, payload.episodeId), eq(episodes.novelId, payload.novelId)))
        .limit(1),
      getDb()
        .select({
          status: translations.status,
          translatedText: translations.translatedText,
          sourceChecksum: translations.sourceChecksum,
        })
        .from(translations)
        .where(
          and(
            eq(translations.id, payload.translationId),
            eq(translations.sessionId, payload.sessionId),
            eq(translations.episodeId, payload.episodeId)
          )
        )
        .limit(1),
    ]);

    if (!episode) {
      throw new Error('Session summary episode identity could not be resolved');
    }

    if (translation?.status !== 'available' || !translation.translatedText) {
      const advancePayload: SessionAdvancePayload = {
        sessionId: payload.sessionId,
        novelId: payload.novelId,
        ownerUserId: payload.ownerUserId,
        episodeIds: payload.episodeIds,
        currentIndex: payload.currentIndex,
      };
      if (await sessionLeaseIsOwned(session.id, session.leaseToken, payload.currentIndex)) {
        const delayMs = await getActiveTranslationLeaseRetryDelay(payload.translationId);
        if (delayMs != null) {
          throw new JobDeferredError(
            'Session summary is waiting for a live translation lease',
            delayMs,
            {
              stage: 'waiting-for-translation-lease',
              currentIndex: payload.currentIndex,
            }
          );
        }
        await deferBusyEpisode(advancePayload, jobGuard);
      } else if (await sessionIsActive(session.id)) {
        await recoverSessionSchedule(advancePayload, jobGuard);
      }
      return;
    }

    let contextSummary: string | undefined;
    if (
      hasLlmKey() &&
      episode.sourceText &&
      (episode.sourceChecksum ?? 'unknown') === translation.sourceChecksum
    ) {
      const ownedRecap = decodeStoryRecap(session.contextSummary);
      const novelStory = ownedRecap ? undefined : await loadNovelStoryRecap(payload);
      const previous = ownedRecap ?? novelStory?.recap ?? null;
      const intervening = await loadRecentTranslationContext({
        ...payload,
        provider: session.provider,
        modelName: session.modelName,
        afterEpisodeNumber: previous?.throughEpisode,
        limit: 5,
      });
      const evidence = [
        ...intervening,
        {
          episodeNumber: episode.episodeNumber,
          titleJa: episode.titleJa,
          sourceText: episode.sourceText,
          translatedText: translation.translatedText,
        },
      ];
      const isFinal = payload.currentIndex >= payload.episodeIds.length - 1;
      if (
        shouldGenerateSummary({
          previous,
          newEpisodes: evidence.length,
          currentIndex: payload.currentIndex,
          isFinal,
        })
      ) {
        if (!(await renewSessionLease(session.id, session.leaseToken, payload.currentIndex))) {
          await recoverSessionSchedule(
            {
              sessionId: payload.sessionId,
              novelId: payload.novelId,
              ownerUserId: payload.ownerUserId,
              episodeIds: payload.episodeIds,
              currentIndex: payload.currentIndex,
            },
            jobGuard
          );
          return;
        }
        const prior = renderStoryRecap(previous, novelStory?.synopsis);
        const generated = await generateSummaryViaLlm(
          {
            payload: { ...payload, episodeNumber: episode.episodeNumber },
            previousSummary: previous ? prior : (session.contextSummary ?? prior),
            creatorUserId: session.creatorUserId,
            modelName: session.modelName,
            providerKind: session.provider as TranslationProviderKind,
            runtimeProfileSnapshot: session.runtimeProfileSnapshot,
            evidence,
          },
          jobGuard
        );
        if (generated) contextSummary = JSON.stringify(generated);
      }
    }

    await jobGuard?.assertLease();
    const advanced = await advanceSessionCursor(
      session,
      payload,
      episode.episodeNumber,
      jobGuard,
      contextSummary
    );
    if (!advanced) {
      await recoverSessionSchedule(
        {
          sessionId: payload.sessionId,
          novelId: payload.novelId,
          ownerUserId: payload.ownerUserId,
          episodeIds: payload.episodeIds,
          currentIndex: payload.currentIndex,
        },
        jobGuard
      );
      return;
    }
  } finally {
    stopHeartbeat();
    await releaseSessionLease(session.id, session.leaseToken);
  }
}

async function claimSessionLease(
  sessionId: string,
  novelId: string,
  expectedNextIndex: number
): Promise<ClaimedSession | null> {
  const now = new Date();
  const leaseToken = randomUUID();
  const [session] = await getDb()
    .update(translationSessions)
    .set({
      leaseToken,
      leaseExpiresAt: new Date(now.getTime() + SESSION_LEASE_MS),
      updatedAt: now,
    })
    .where(
      and(
        eq(translationSessions.id, sessionId),
        eq(translationSessions.novelId, novelId),
        eq(translationSessions.status, 'active'),
        eq(translationSessions.expectedNextIndex, expectedNextIndex),
        or(isNull(translationSessions.leaseExpiresAt), lt(translationSessions.leaseExpiresAt, now))
      )
    )
    .returning({
      id: translationSessions.id,
      novelId: translationSessions.novelId,
      modelName: translationSessions.modelName,
      provider: translationSessions.provider,
      promptFingerprint: translationSessions.promptFingerprint,
      glossarySnapshot: translationSessions.glossarySnapshot,
      glossaryTermsSnapshot: translationSessions.glossaryTermsSnapshot,
      runtimeProfileSnapshot: translationSessions.runtimeProfileSnapshot,
      globalPrompt: translationSessions.globalPrompt,
      contextSummary: translationSessions.contextSummary,
      creatorUserId: translationSessions.creatorUserId,
      leaseToken: translationSessions.leaseToken,
      skippedIndexes: translationSessions.skippedIndexes,
      prepareReading: translationSessions.prepareReading,
    });
  if (!session?.leaseToken) return null;
  return { ...session, leaseToken: session.leaseToken };
}

async function renewSessionLease(
  sessionId: string,
  leaseToken: string,
  expectedNextIndex: number
): Promise<boolean> {
  const now = new Date();
  const [renewed] = await getDb()
    .update(translationSessions)
    .set({
      leaseExpiresAt: new Date(now.getTime() + SESSION_LEASE_MS),
      updatedAt: now,
    })
    .where(
      and(
        eq(translationSessions.id, sessionId),
        eq(translationSessions.status, 'active'),
        eq(translationSessions.expectedNextIndex, expectedNextIndex),
        eq(translationSessions.leaseToken, leaseToken),
        gt(translationSessions.leaseExpiresAt, now)
      )
    )
    .returning({ id: translationSessions.id });
  return !!renewed;
}

function createSessionLeaseHeartbeat(
  sessionId: string,
  leaseToken: string,
  expectedNextIndex: number
): () => void {
  const timer = setInterval(() => {
    void renewSessionLease(sessionId, leaseToken, expectedNextIndex).catch((error) => {
      logger.warn('Translation session lease heartbeat failed', {
        sessionId,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    });
  }, SESSION_LEASE_HEARTBEAT_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}

async function releaseSessionLease(sessionId: string, leaseToken: string): Promise<void> {
  const now = new Date();
  await getDb()
    .update(translationSessions)
    .set({ leaseToken: null, leaseExpiresAt: null, updatedAt: now })
    .where(
      and(
        eq(translationSessions.id, sessionId),
        eq(translationSessions.leaseToken, leaseToken),
        gt(translationSessions.leaseExpiresAt, now)
      )
    );
}

async function recoverSessionSchedule(
  payload: SessionAdvancePayload,
  jobGuard?: JobExecutionGuard
): Promise<void> {
  const action = await getSessionRecoveryAction(payload);
  if (action.kind === 'refresh') {
    await jobGuard?.assertLease();
    await enqueueSessionGlossaryRefresh(payload.sessionId, payload, jobGuard);
    return;
  }
  if (action.kind !== 'advance') return;

  const nextPayload = {
    ...payload,
    currentIndex: action.currentIndex,
    reorderAttempts: 0,
    translationAttempts: 0,
  };
  if (action.leaseRecovery) {
    throw buildSessionRecoveryDeferral(action, payload.currentIndex)!;
  }
  if (action.currentIndex === payload.currentIndex) {
    throw new JobDeferredError(
      'Session lease is immediately claimable; retrying the current delivery',
      1_000,
      {
        stage: 'retrying-claimable-session-lease',
        currentIndex: payload.currentIndex,
      }
    );
  }
  await jobGuard?.assertLease();
  await enqueueSessionAdvance(nextPayload, undefined, jobGuard);
}

async function getSessionRecoveryAction(
  payload: SessionAdvancePayload
): Promise<SessionRecoveryAction> {
  const [session] = await getDb()
    .select({
      status: translationSessions.status,
      expectedNextIndex: translationSessions.expectedNextIndex,
      leaseExpiresAt: translationSessions.leaseExpiresAt,
    })
    .from(translationSessions)
    .where(
      and(
        eq(translationSessions.id, payload.sessionId),
        eq(translationSessions.novelId, payload.novelId)
      )
    )
    .limit(1);
  if (!session) return { kind: 'none' };
  return selectSessionRecoveryAction({
    status: session.status,
    expectedNextIndex: session.expectedNextIndex,
    currentIndex: payload.currentIndex,
    totalEpisodes: payload.episodeIds.length,
    leaseExpiresAt: session.leaseExpiresAt,
  });
}

function notifySessionProgress(admission: JobAdmission, novelId: string) {
  admission.afterCommit(() =>
    publishNovelEvent(novelId, {
      type: 'novel.episodes.changed',
      novelId,
      reason: 'translation.progress',
      at: new Date().toISOString(),
    })
  );
}

async function completeSession(
  session: ClaimedSession,
  payload: SessionAdvancePayload,
  jobGuard?: JobExecutionGuard
): Promise<boolean> {
  return withNovelWork(
    payload.novelId,
    async (admission) => {
      const now = new Date();
      const [completed] = await admission.db
        .update(translationSessions)
        .set({
          status: 'completed',
          leaseToken: null,
          leaseExpiresAt: null,
          updatedAt: now,
        })
        .where(sessionCursorCondition(session, payload.currentIndex, now))
        .returning({ id: translationSessions.id });
      if (!completed) return false;
      notifySessionProgress(admission, payload.novelId);
      await queueSessionGlossaryRefresh(session.id, payload, admission);
      return true;
    },
    jobGuard
  );
}

function sessionCursorCondition(session: ClaimedSession, currentIndex: number, now: Date) {
  return and(
    eq(translationSessions.id, session.id),
    eq(translationSessions.status, 'active'),
    eq(translationSessions.expectedNextIndex, currentIndex),
    eq(translationSessions.leaseToken, session.leaseToken),
    gt(translationSessions.leaseExpiresAt, now)
  );
}

async function advanceSessionCursor(
  session: ClaimedSession,
  payload: SessionAdvancePayload | SessionSummaryPayload,
  episodeNumber: number | null,
  jobGuard?: JobExecutionGuard,
  contextSummary?: string,
  skipToIndex?: number,
  sourceFailed = false
): Promise<boolean> {
  return withNovelWork(
    payload.novelId,
    async (admission) => {
      const now = new Date();
      const [advanced] = await admission.db
        .update(translationSessions)
        .set({
          ...(contextSummary !== undefined && { contextSummary }),
          ...(episodeNumber != null && { lastEpisodeNumber: episodeNumber }),
          ...(sourceFailed && {
            sourceFailedIndexes: sql`array_append(${translationSessions.sourceFailedIndexes}, ${payload.currentIndex}::int)`,
          }),
          ...(!skipToIndex && { episodeCount: sql`${translationSessions.episodeCount} + 1` }),
          expectedNextIndex: skipToIndex ?? payload.currentIndex + 1,
          leaseToken: null,
          leaseExpiresAt: null,
          updatedAt: now,
        })
        .where(sessionCursorCondition(session, payload.currentIndex, now))
        .returning({ id: translationSessions.id });
      if (!advanced) return false;
      const next = nextAdvancePayload(payload);
      if (skipToIndex !== undefined) {
        next.currentIndex = skipToIndex;
      }
      if (skipToIndex !== undefined || session.prepareReading)
        notifySessionProgress(admission, payload.novelId);
      await queueSessionAdvance(next, admission);
      return true;
    },
    jobGuard
  );
}

async function deferBusyEpisode(
  payload: SessionAdvancePayload,
  jobGuard?: JobExecutionGuard
): Promise<void> {
  const attempts = (payload.reorderAttempts ?? 0) + 1;
  if (attempts > MAX_WAIT_RETRIES) {
    throw new Error(`Session translation remained busy after ${MAX_WAIT_RETRIES} checks`);
  }
  await jobGuard?.assertLease();
  await enqueueSessionAdvance(
    { ...payload, reorderAttempts: attempts },
    5_000 * attempts,
    jobGuard
  );
}

async function handleSessionTranslationFailure(
  session: ClaimedSession,
  payload: SessionAdvancePayload,
  translationId: string,
  error: unknown,
  jobGuard?: JobExecutionGuard
): Promise<void> {
  const message = error instanceof Error ? error.message : 'Unknown error';
  const attempts = (payload.translationAttempts ?? 0) + 1;
  if (isTransientTranslationError(error) && attempts <= MAX_TRANSIENT_TRANSLATION_RETRIES) {
    if (!(await sessionLeaseIsOwned(session.id, session.leaseToken, payload.currentIndex))) {
      await recoverSessionSchedule(payload, jobGuard);
      return;
    }
    await jobGuard?.assertLease();
    const reset = await withNovelWork(
      payload.novelId,
      async (admission) => {
        const [row] = await admission.db
          .update(translations)
          .set({
            status: 'queued',
            errorCode: null,
            errorMessage: null,
            processingStartedAt: null,
            processingToken: null,
            processingLeaseExpiresAt: null,
            durationMs: null,
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(translations.id, translationId),
              eq(translations.status, 'failed'),
              eq(translations.errorCode, 'TRANSLATION_ERROR'),
              activeSessionLeaseCondition(session, payload.currentIndex)
            )
          )
          .returning({ id: translations.id });
        if (!row) return false;
        await queueSessionAdvance(
          { ...payload, translationAttempts: attempts },
          admission,
          15_000 * 2 ** (attempts - 1)
        );
        return true;
      },
      jobGuard
    );
    if (!reset) await recoverSessionSchedule(payload, jobGuard);
    return;
  }

  logger.error('Session translation failed; accounting and advancing', {
    sessionId: session.id,
    translationId,
    error: message,
  });
  await jobGuard?.assertLease();
  const advanced = await advanceSessionCursor(session, payload, null, jobGuard);
  if (!advanced) await recoverSessionSchedule(payload, jobGuard);
}

async function loadSessionGlossary(
  session: Pick<ClaimedSession, 'id' | 'glossarySnapshot'>,
  novelId: string
): Promise<string> {
  if (session.glossarySnapshot != null) return session.glossarySnapshot;

  logger.warn('Legacy translation session has no frozen glossary snapshot', {
    sessionId: session.id,
    novelId,
  });
  const [entries, glossaryRows] = await Promise.all([
    getDb()
      .select({
        termJa: novelGlossaryEntries.termJa,
        termKo: novelGlossaryEntries.termKo,
        reading: novelGlossaryEntries.reading,
        category: novelGlossaryEntries.category,
        notes: novelGlossaryEntries.notes,
        importance: novelGlossaryEntries.importance,
      })
      .from(novelGlossaryEntries)
      .where(
        and(
          eq(novelGlossaryEntries.novelId, novelId),
          eq(novelGlossaryEntries.status, 'confirmed'),
          inArray(novelGlossaryEntries.category, GLOSSARY_NAME_CATEGORIES)
        )
      )
      .orderBy(asc(novelGlossaryEntries.category), asc(novelGlossaryEntries.termJa)),
    getDb()
      .select({ glossary: novelGlossaries.glossary })
      .from(novelGlossaries)
      .where(eq(novelGlossaries.novelId, novelId))
      .limit(1),
  ]);
  return resolveSessionGlossarySnapshot(
    session.glossarySnapshot,
    renderGlossaryPrompt(entries, glossaryRows[0]?.glossary ?? '')
  );
}

async function sessionIsActive(sessionId: string): Promise<boolean> {
  const [session] = await getDb()
    .select({ status: translationSessions.status })
    .from(translationSessions)
    .where(eq(translationSessions.id, sessionId))
    .limit(1);
  return session?.status === 'active';
}

async function sessionLeaseIsOwned(
  sessionId: string,
  leaseToken: string,
  expectedNextIndex: number,
  db = getDb() as Pick<ReturnType<typeof getDb>, 'select'>
): Promise<boolean> {
  const [session] = await db
    .select({ id: translationSessions.id })
    .from(translationSessions)
    .where(
      and(
        eq(translationSessions.id, sessionId),
        eq(translationSessions.status, 'active'),
        eq(translationSessions.expectedNextIndex, expectedNextIndex),
        eq(translationSessions.leaseToken, leaseToken),
        gt(translationSessions.leaseExpiresAt, new Date())
      )
    )
    .limit(1);
  return !!session;
}

function activeSessionLeaseCondition(session: ClaimedSession, expectedNextIndex: number) {
  return sql`exists (
    select 1
    from ${translationSessions}
    where ${translationSessions.id} = ${session.id}
      and ${translationSessions.status} = 'active'
      and ${translationSessions.expectedNextIndex} = ${expectedNextIndex}
      and ${translationSessions.leaseToken} = ${session.leaseToken}
      and ${translationSessions.leaseExpiresAt} > statement_timestamp()
  )`;
}

async function abortUnownedSessionTranslation(translationId: string): Promise<void> {
  await getDb()
    .update(translations)
    .set({
      status: 'failed',
      errorCode: 'SESSION_ABORTED',
      errorMessage: 'Translation session was cancelled before provider execution',
      completedAt: new Date(),
      processingToken: null,
      processingLeaseExpiresAt: null,
      updatedAt: new Date(),
    })
    .where(and(eq(translations.id, translationId), eq(translations.status, 'queued')));
}

function nextAdvancePayload(
  payload: SessionAdvancePayload | SessionSummaryPayload
): SessionAdvancePayload {
  return {
    sessionId: payload.sessionId,
    novelId: payload.novelId,
    ownerUserId: payload.ownerUserId,
    episodeIds: payload.episodeIds,
    currentIndex: payload.currentIndex + 1,
  };
}

async function queueSessionAdvance(
  payload: SessionAdvancePayload,
  admission: JobAdmission,
  delayMs?: number
) {
  return getJobQueue().enqueue('translation.session-advance', payload, {
    admission,
    entityType: 'novel',
    entityId: payload.novelId,
    delayMs,
    dedupeKey: [
      'translation-session',
      payload.sessionId,
      'advance',
      payload.currentIndex,
      `translation-${payload.translationAttempts ?? 0}`,
      `wait-${payload.reorderAttempts ?? 0}`,
    ].join(':'),
  });
}

async function enqueueSessionAdvance(
  payload: SessionAdvancePayload,
  delayMs?: number,
  jobGuard?: JobExecutionGuard
): Promise<void> {
  await withNovelWork(
    payload.novelId,
    (admission) => queueSessionAdvance(payload, admission, delayMs),
    jobGuard
  );
}

async function enqueueSessionSummary(
  session: ClaimedSession,
  payload: SessionSummaryPayload,
  jobGuard?: JobExecutionGuard
): Promise<boolean> {
  return withNovelWork(
    payload.novelId,
    async (admission) => {
      const now = new Date();
      const [released] = await admission.db
        .update(translationSessions)
        .set({ leaseToken: null, leaseExpiresAt: null, updatedAt: now })
        .where(sessionCursorCondition(session, payload.currentIndex, now))
        .returning({ id: translationSessions.id });
      if (!released) return false;
      await getJobQueue().enqueue('translation.session-summary', payload, {
        admission,
        entityType: 'novel',
        entityId: payload.novelId,
        dedupeKey: `translation-session:${payload.sessionId}:summary:${payload.currentIndex}`,
      });
      return true;
    },
    jobGuard
  );
}

async function enqueueSessionGlossaryRefresh(
  sessionId: string,
  payload: SessionAdvancePayload,
  jobGuard?: JobExecutionGuard
): Promise<void> {
  await withNovelWork(
    payload.novelId,
    (admission) => queueSessionGlossaryRefresh(sessionId, payload, admission),
    jobGuard
  );
}

async function queueSessionGlossaryRefresh(
  sessionId: string,
  payload: SessionAdvancePayload,
  admission: JobAdmission
): Promise<void> {
  const [row] = await admission.db
    .select({ skipped: translationSessions.skippedIndexes })
    .from(translationSessions)
    .where(eq(translationSessions.id, sessionId))
    .limit(1);
  const skipped = new Set(row?.skipped);
  const batches = splitSessionGlossaryRefreshBatches(
    payload.episodeIds.filter((_, index) => !skipped.has(index))
  );
  const queue = getJobQueue();
  for (const [batchIndex, episodeIds] of batches.entries()) {
    await queue.enqueue(
      'glossary.refresh',
      {
        novelId: payload.novelId,
        ownerUserId: payload.ownerUserId,
        episodeIds,
        sessionId,
        sampleSize: episodeIds.length,
        batchIndex,
        batchCount: batches.length,
      },
      {
        entityType: 'novel',
        entityId: payload.novelId,
        dedupeKey: `translation-session:${sessionId}:glossary-refresh:${batchIndex + 1}-of-${batches.length}`,
        admission,
      }
    );
  }
}

export function splitSessionGlossaryRefreshBatches<T>(
  episodeIds: T[],
  batchSize = SESSION_GLOSSARY_REFRESH_BATCH_SIZE
): T[][] {
  const unique = Array.from(new Set(episodeIds));
  const batches: T[][] = [];
  for (let index = 0; index < unique.length; index += batchSize) {
    batches.push(unique.slice(index, index + batchSize));
  }
  return batches;
}

async function generateSummaryViaLlm(
  input: {
    payload: SessionSummaryPayload;
    previousSummary: string | undefined;
    creatorUserId: string | null;
    modelName: string;
    providerKind: TranslationProviderKind;
    runtimeProfileSnapshot: FrozenTranslationRuntimeProfile | null;
    evidence: TranslationContextPackEpisode[];
  },
  jobGuard?: JobExecutionGuard
): Promise<StoryRecap | null> {
  const runtime = resolveSessionSummaryRuntime(input);
  const modelName = runtime.modelName;
  try {
    await jobGuard?.assertLease();
    const completion = await callChatCompletion({
      operation: 'translation.session-summary',
      workload: 'summary',
      providerKind: runtime.providerKind,
      modelName,
      messages: [
        {
          role: 'system',
          content: STORY_RECAP_SYSTEM_PROMPT,
        },
        {
          role: 'user',
          content: buildStoryRecapEvidence(input.previousSummary, input.evidence),
        },
      ],
      temperature: 0.2,
      reasoning: runtime.profile.reasoning,
      maxTokens: runtime.profile.maxTokens,
      userId: input.creatorUserId ?? undefined,
      sessionId: `translation-session:${input.payload.sessionId}`,
      timeoutMs: 120_000,
    });
    await jobGuard?.assertLease();
    if (completion.finishReason === 'length') return null;
    return parseStoryRecap(completion.content, input.payload.episodeNumber);
  } catch (error) {
    if (error instanceof JobLeaseLostError) throw error;
    logger.warn('Failed to generate session summary; retaining prior recap', {
      sessionId: input.payload.sessionId,
      error: error instanceof Error ? error.message : 'Unknown error',
    });
    return null;
  }
}

function hasLlmKey(): boolean {
  return Boolean(
    env.DEEPSEEK_API_KEY || env.OPENROUTER_API_KEY || env.CPA_KEY || env.OPENCODE_API_KEY
  );
}

function isTransientTranslationError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /\b(429|502|503|504)\b|rate[- ]?limit|No translation content|timed? out|timeout|ETIMEDOUT|ECONNRESET/i.test(
    message
  );
}

function asWorkloadOverrides(value: unknown): Partial<Record<string, string>> | undefined {
  return value && typeof value === 'object'
    ? (value as Partial<Record<string, string>>)
    : undefined;
}
