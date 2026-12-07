import { GLOSSARY_NAME_CATEGORIES, isGlossaryName } from '../domain/glossary-entry';
import { getPlannedEpisodeIds } from './planned-episodes';
import { getServerModelSettings } from './server-model-settings';
import {
  inspectResidue,
  introducesMixedResidue,
  RESIDUE_POLICY,
  residueFragments,
  type EditionText,
} from '../domain/script-residue';
import { formatGlossaryNameSpacing } from '../domain/glossary-matching';
import {
  collectGlossaryOccurrenceLinks,
  type GlossaryOccurrenceLink,
} from '../domain/glossary-usage';
import { repairScriptResidue } from './repair-script-residue';
import { requireResidueEdition, ResidueConflict, type ResidueReference } from './residue-edition';
import { selectedKoreanEditionId } from './quality-warning-sql';
import { createHash, randomUUID } from 'crypto';
import { eq, and, asc, gt, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { getDefaultUserId } from '@/lib/auth/default-user';
import { getDb } from '@/lib/db/client';
import { episodes, translations, novelGlossaries, novelGlossaryEntries } from '@/lib/db/schema';
import {
  env,
  providerHintFor,
  resolveInstanceModel,
  resolveWorkloadProfile,
  type ModelWorkload,
} from '@/lib/env';
import { getLockedEpisodeTranslationModel } from './episode-model-policy';
import { logger } from '@/lib/logger';
import { resolveUserId } from '@/modules/identity/application/resolve-user-context';
import { getJobQueue, type JobExecutionGuard } from '@/modules/jobs/application/job-queue';
import {
  withNovelWork,
  type JobAdmission,
} from '@/modules/jobs/application/novel-work-transaction';
import { JobLeaseLostError } from '@/modules/jobs/domain/job-lease-lost-error';
import { TerminalJobError } from '@/modules/jobs/domain/terminal-job-error';
import {
  createTranslationProvider,
  resolveProviderKind,
  validateFrozenTranslationRuntimeProfile,
  validateFrozenWorkloadRuntimeProfile,
  type FrozenTranslationRuntimeProfileValidationResult,
  type TranslationProviderKind,
} from '../infra/translation-provider-factory';
import {
  DEEPSEEK_EPISODE_WORKER,
  episodePipelineFor,
  episodePipelinePromptVersion,
  isEpisodeWorkerModel,
} from '../domain/episode-pipeline';
import { isSupportedTranslationModel } from '../infra/model-catalog';
import type {
  FrozenTranslationRuntimeProfile,
  FrozenSessionSummaryRuntime,
} from '../domain/provider';
import type { RubyReading } from '@/modules/source/domain/ruby-normalizer';
import type { ConfirmedTranslationTerm } from '../domain/glossary-entry';
import { hasMatchingLineStructure, splitTranslationLines } from '../domain/line-structure';
import { sliceTranslationTail } from '../domain/translation-text-boundary';
import { splitIntoChunks, reassembleChunks, shouldChunk } from './chunk-episode';
import { buildFoldedSource, parseFoldedTranslation } from './fold-author-notes';
import { computePromptFingerprint } from './prompt-fingerprint';
import {
  renderChunkActiveReference,
  renderTranslationContextPack,
} from './translation-context-pack';
import {
  loadConfirmedGlossaryTerms,
  extractEpisodeAuthorAnnotations,
  loadEpisodeAuthorAnnotations,
  loadNovelStoryRecap,
  loadRecentTranslationContext,
} from './load-translation-context';
import { decodeStoryRecap, renderStoryRecap } from './translation-story-recap';
import {
  countRetryableIssues,
  findMissedGlossaryTerms,
  findSeverelyOmittedLines,
  shouldRetryTranslation,
  type QualityWarning,
  validateTranslation,
} from './quality-validation';
import {
  buildStructuralRetryDiagnostics,
  buildSurgicalGlossaryRepair,
  buildSurgicalMissingLineRepair,
  countChunkRepairableIssues,
  isTerminalRepairFinishReason,
  selectGlossaryRepairEscalationModel,
  shouldAdoptGlossaryRepair,
  type ChunkRepairMetadata,
  type GlossaryEscalationMetadata,
  type GlossaryRepairMetadata,
  type SurgicalGlossaryRepairPlan,
} from './repair-translation';
import { renderGlossaryPrompt } from './render-glossary-prompt';
import { publishNovelEvent } from '@/modules/events/application/publish-event';
import type { ExtractGlossaryPayload } from './extract-glossary';
import { SYSTEM_OWNER_USER_ID } from '../domain/constants';
import {
  callTranslationProviderWithJobGuard,
  combineCompleteTranslationUsage,
  hasUnresolvedTruncation,
  translateWithTruncationRecovery,
} from './translation-provider-execution';
import type {
  TranslationProvider,
  TranslationRequest,
  TranslationResult,
} from '../domain/provider';
import {
  DEFAULT_TRANSLATION_PROVIDER_PREFERENCE,
  isTranslationProviderPreference,
  type TranslationProviderPreference,
} from '../domain/provider-routing';

export {
  callTranslationProviderWithJobGuard,
  combineCompleteTranslationUsage,
  splitSourceForTruncation,
  translateWithTruncationRecovery,
} from './translation-provider-execution';

const PROMPT_VERSION = 'v2';
export const TRANSLATION_LEASE_MS = 10 * 60 * 1000;
const TRANSLATION_LEASE_HEARTBEAT_MS = 30_000;
const RETRYABLE_FAILED_TRANSLATION_CODES = ['TRANSLATION_ERROR', 'STALE_RECOVERY'] as const;

export { RETRYABLE_FAILED_TRANSLATION_CODES };

export interface TranslationIdentity {
  episodeId: string;
  targetLanguage: 'ko';
  provider: string;
  modelName: string;
  promptVersion: string;
  sourceChecksum: string;
  promptFingerprint: string;
}

export function buildTranslationIdentity(input: TranslationIdentity): TranslationIdentity {
  return input;
}

export function isStaleActiveTranslation(
  input: {
    status: string;
    processingStartedAt: Date | null;
    processingLeaseExpiresAt?: Date | null;
    updatedAt: Date;
  },
  staleCutoff: Date
): boolean {
  if (input.status === 'processing') {
    if (input.processingLeaseExpiresAt) {
      return input.processingLeaseExpiresAt < new Date();
    }
    return input.processingStartedAt != null && input.processingStartedAt < staleCutoff;
  }
  if (input.status === 'queued') {
    return input.updatedAt < staleCutoff;
  }
  return false;
}

export function isExpiredTranslationProcessingLease(
  input: {
    status: string;
    processingLeaseExpiresAt: Date | null;
    processingStartedAt: Date | null;
  },
  now: Date = new Date()
): boolean {
  if (input.status !== 'processing') return false;
  if (input.processingLeaseExpiresAt) {
    return input.processingLeaseExpiresAt <= now;
  }
  return (
    input.processingStartedAt == null ||
    input.processingStartedAt <= new Date(now.getTime() - TRANSLATION_LEASE_MS)
  );
}

export function inspectFoldedTranslationResult(
  result: { translatedText: string; finishReason?: string; truncationRecovered?: boolean },
  expected: { hasPreface: boolean; hasAfterword: boolean }
) {
  return {
    parsed: hasUnresolvedTruncation(result)
      ? null
      : parseFoldedTranslation(result.translatedText, expected),
    hadTruncation: result.finishReason === 'length',
  };
}

export function retainObservedTruncation(alreadyObserved: boolean, finishReason?: string): boolean {
  return alreadyObserved || finishReason === 'length';
}

export function ownsLiveTranslationProcessingLease(
  input: {
    status: string;
    processingToken: string | null;
    leaseToken: string;
    processingLeaseExpiresAt: Date | null;
  },
  now: Date = new Date()
): boolean {
  return (
    input.status === 'processing' &&
    input.processingToken === input.leaseToken &&
    input.processingLeaseExpiresAt != null &&
    input.processingLeaseExpiresAt > now
  );
}

export function getTranslationLeaseRetryDelayFromState(
  input: {
    status: string;
    processingLeaseExpiresAt: Date | null;
    processingStartedAt: Date | null;
  },
  now: Date = new Date()
): number | null {
  if (input.status !== 'processing') return null;
  const fallbackExpiry = input.processingStartedAt
    ? new Date(input.processingStartedAt.getTime() + TRANSLATION_LEASE_MS)
    : now;
  const retryAt = input.processingLeaseExpiresAt ?? fallbackExpiry;
  return Math.max(1_000, retryAt.getTime() - now.getTime() + 100);
}

export function canClaimTranslationForProcessing(
  status: string,
  errorCode: string | null
): boolean {
  return (
    status === 'queued' ||
    (status === 'failed' && RETRYABLE_FAILED_TRANSLATION_CODES.some((code) => code === errorCode))
  );
}

export interface TranslationJobPayload {
  translationId: string;
  episodeId: string;
  novelId: string;
  /** Job visibility/authorization owner; may be the non-UUID system sentinel. */
  ownerUserId: string;
  /** UUID identity used only for provider attribution/settings-derived work. */
  providerUserId?: string;
  sourceText: string;
  provider: string;
  modelName: string;
  globalPrompt: string;
  glossary: string;
  confirmedTerms?: ConfirmedTranslationTerm[];
  promptFingerprint: string;
  runtimeProfile?: FrozenTranslationRuntimeProfile;
  sessionId?: string;
  contextSummary?: string;
  prefaceText?: string;
  afterwordText?: string;
  residueRepair?: ResidueReference;
  correction?: boolean;
  authorReadings?: RubyReading[];
  authorEmphasis?: string[];
}

class ResidueOutputRejected extends Error {}

export function captureTranslationRuntimeProfile(
  modelName: string,
  providerKind: TranslationProviderKind
): FrozenTranslationRuntimeProfile {
  const profile = captureWorkloadRuntimeProfile('translate', modelName, providerKind);
  const episodePipeline = episodePipelineFor(providerKind, modelName);
  if (episodePipeline === 'opencode-go-deepseek-v2') {
    return { ...profile, episodePipeline };
  }
  if (episodePipeline === 'opencode-go-muse-v2') {
    return { ...profile, episodePipeline, maxTokens: Math.max(32_768, profile.maxTokens) };
  }
  return profile;
}

export function captureWorkloadRuntimeProfile(
  workload: ModelWorkload,
  modelName: string,
  providerKind: TranslationProviderKind
): FrozenTranslationRuntimeProfile {
  const profile = resolveWorkloadProfile(workload);
  return {
    reasoning: profile.reasoning,
    maxTokens: profile.maxTokens,
    openRouterProviderHint:
      providerKind === 'openrouter' ? (providerHintFor(modelName) ?? null) : null,
  };
}

export function captureReviewerRuntimeProfile(
  modelName: string,
  preference: TranslationProviderPreference
): FrozenSessionSummaryRuntime {
  const providerKind = resolveProviderKind({
    modelName,
    deepSeekApiKey: env.DEEPSEEK_API_KEY,
    openRouterApiKey: env.OPENROUTER_API_KEY,
    cpaApiKey: env.CPA_KEY,
    openCodeGoApiKey: env.OPENCODE_API_KEY,
    providerPreference: preference,
  });
  return {
    ...captureWorkloadRuntimeProfile('compare', modelName, providerKind),
    modelName,
    providerKind,
  };
}

export function resolveTranslationSettingsOwnerUserId(ownerUserId?: string): string | undefined {
  if (ownerUserId === SYSTEM_OWNER_USER_ID) return getDefaultUserId();
  return ownerUserId;
}

export interface DurableGlossaryExtractionJob {
  payload: ExtractGlossaryPayload;
  dedupeKey: string;
}

export function buildDurableGlossaryExtractionJob(input: {
  sessionId?: string;
  novelId: string;
  episodeId: string;
  episodeNumber: number | null;
  translationId: string;
  ownerUserId?: string;
}): DurableGlossaryExtractionJob | null {
  if (input.sessionId || input.episodeNumber == null) return null;
  return {
    payload: {
      novelId: input.novelId,
      episodeId: input.episodeId,
      episodeNumber: input.episodeNumber,
      translationId: input.translationId,
      ...(input.ownerUserId ? { ownerUserId: input.ownerUserId } : {}),
    },
    dedupeKey: `glossary-extract:${input.translationId}`,
  };
}

interface TranslationQualityRepairMetadata {
  scriptResidue?: Awaited<ReturnType<typeof repairScriptResidue>>['metadata'];
  canonicalPromotionHeld?: 'new_mixed_residue';
  attempted?: true;
  adopted?: boolean;
  originalWarnings?: QualityWarning[];
  retryWarnings?: QualityWarning[] | null;
  originalHadApiTruncation?: boolean;
  retryHadApiTruncation?: boolean | null;
  originalRetryableIssueCount?: number;
  retryRetryableIssueCount?: number | null;
  retryFinishReason?: string | null;
  durationMs?: number;
  ownerUserId?: string;
  error?: string | null;
  glossaryRepair?: GlossaryRepairMetadata;
  glossaryEscalation?: GlossaryEscalationMetadata;
  chunkRepairs?: ChunkRepairMetadata[];
}

async function buildTranslationContextResourcesSafely(
  payload: TranslationJobPayload,
  sourceChecksum: string
): Promise<{
  contextPack: string | undefined;
  storyReference: string | undefined;
  authorReadings: RubyReading[];
  authorEmphasis: string[];
}> {
  const ownedRecap = decodeStoryRecap(payload.contextSummary);
  const [recentEpisodes, loadedAnnotations, novelStory] = await Promise.all([
    loadRecentTranslationContext(payload).catch((error: unknown) => {
      logger.warn('Failed to load recent translation context', {
        translationId: payload.translationId,
        episodeId: payload.episodeId,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
      return [];
    }),
    payload.authorReadings === undefined || payload.authorEmphasis === undefined
      ? loadEpisodeAuthorAnnotations(payload.episodeId, payload.sourceText, sourceChecksum).catch(
          (error: unknown) => {
            logger.warn('Failed to load episode ruby annotations', {
              translationId: payload.translationId,
              episodeId: payload.episodeId,
              error: error instanceof Error ? error.message : 'Unknown error',
            });
          }
        )
      : undefined,
    ownedRecap
      ? undefined
      : loadNovelStoryRecap(payload).catch((error: unknown) => {
          logger.warn('Failed to load novel story recap', {
            translationId: payload.translationId,
            error: error instanceof Error ? error.message : 'Unknown error',
          });
        }),
  ]);
  const recap = ownedRecap ?? novelStory?.recap ?? null;
  const storyReference =
    payload.contextSummary && !ownedRecap
      ? payload.contextSummary
      : renderStoryRecap(recap, novelStory?.synopsis);
  const contextPack = renderTranslationContextPack({
    rollingSummary: storyReference,
    recentEpisodes,
  });
  return {
    contextPack,
    storyReference,
    authorReadings: payload.authorReadings ?? loadedAnnotations?.authorReadings ?? [],
    authorEmphasis: payload.authorEmphasis ?? loadedAnnotations?.authorEmphasis ?? [],
  };
}

async function repairIndexedLinesIfNeeded(input: {
  provider: ReturnType<typeof createTranslationProvider>;
  sourceText: string;
  result: TranslationResult;
  activeReference?: string;
  jobGuard?: JobExecutionGuard;
  providerResults: TranslationResult[];
  translationId: string;
  inspectAlignedDraft?: boolean;
  contextPack?: string;
}): Promise<TranslationResult> {
  if (hasUnresolvedTruncation(input.result)) return input.result;
  let repairIds = input.result.missingIndexedLineIds ?? [];
  if (
    input.inspectAlignedDraft &&
    (repairIds.length > 0 ||
      hasMatchingLineStructure(input.sourceText, input.result.translatedText))
  ) {
    const omittedLines = new Set(
      findSeverelyOmittedLines(input.sourceText, input.result.translatedText)
    );
    const draftLines = splitTranslationLines(input.result.translatedText);
    const suspectIds = splitTranslationLines(input.sourceText)
      .filter((line) => !line.isBlank)
      .flatMap((line, index) => {
        const draft = draftLines[line.index]?.text ?? '';
        const untranslated =
          !/\p{Script=Hangul}/u.test(draft) && residueFragments(draft, line.text).length > 0;
        return omittedLines.has(line.index + 1) || untranslated ? [index + 1] : [];
      });
    repairIds = [...new Set([...repairIds, ...suspectIds])];
  }
  const plan = buildSurgicalMissingLineRepair(
    input.sourceText,
    input.result.translatedText,
    repairIds,
    input.activeReference
  );
  if (!plan) return input.result;
  try {
    const patchRes = await callTranslationProviderWithJobGuard(
      input.provider,
      plan.request,
      input.contextPack,
      input.jobGuard
    );
    input.providerResults.push(patchRes);
    const patched = plan.apply(patchRes.translatedText, patchRes.finishReason);
    if (
      patched &&
      hasMatchingLineStructure(input.sourceText, patched) &&
      (!input.inspectAlignedDraft ||
        findSeverelyOmittedLines(input.sourceText, patched).length === 0)
    ) {
      logger.info('Surgical line repair adopted', {
        translationId: input.translationId,
        repairedIds: plan.missingIds,
      });
      return {
        ...input.result,
        translatedText: patched,
        missingIndexedLineIds: undefined,
      };
    }
  } catch (err) {
    if (err instanceof JobLeaseLostError) throw err;
    logger.warn('Surgical line repair failed; falling back to validation path', {
      translationId: input.translationId,
      missingIds: plan.missingIds,
      error: err instanceof Error ? err.message : 'Unknown error',
    });
  }
  return input.result;
}

async function executeTargetedGlossaryRepair(input: {
  provider: ReturnType<typeof createTranslationProvider>;
  draftText: string;
  plan: SurgicalGlossaryRepairPlan;
  jobGuard?: JobExecutionGuard;
  providerResults: TranslationResult[];
}): Promise<{ translatedText: string; finishReason?: string }> {
  const result = await callTranslationProviderWithJobGuard(
    input.provider,
    input.plan.request,
    undefined,
    input.jobGuard
  );
  input.providerResults.push(result);
  return {
    translatedText: input.plan.apply(result.translatedText, result.finishReason) ?? input.draftText,
    finishReason: result.finishReason,
  };
}

async function loadTranslationContext(novelId: string, ownerUserId?: string) {
  const db = getDb();
  const settingsOwnerUserId = resolveTranslationSettingsOwnerUserId(ownerUserId);
  const userId = settingsOwnerUserId ?? (await resolveUserId());

  const [settings, glossarySnapshot] = await Promise.all([
    getServerModelSettings(),
    db.transaction(
      async (tx) => {
        const glossaryRows = await tx
          .select({
            glossary: novelGlossaries.glossary,
            glossaryVersion: novelGlossaries.glossaryVersion,
          })
          .from(novelGlossaries)
          .where(eq(novelGlossaries.novelId, novelId))
          .limit(1);
        const confirmedEntries = await tx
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
          )
          .orderBy(asc(novelGlossaryEntries.category), asc(novelGlossaryEntries.termJa));
        return { glossaryRows, confirmedEntries };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' }
    ),
  ]);
  const [glossaryRow] = glossarySnapshot.glossaryRows;
  const confirmedEntries = glossarySnapshot.confirmedEntries;

  const styleGuide = glossaryRow?.glossary ?? '';
  const glossaryPrompt = renderGlossaryPrompt(confirmedEntries, styleGuide, {
    includeGlossaryTable: false,
  });

  return {
    settingsUserId: userId,
    jobOwnerUserId: ownerUserId ?? userId,
    providerPreference: env.TRANSLATION_PROVIDER,
    modelName:
      readWorkloadModelOverride(settings?.workloadOverrides, 'translate') ??
      settings?.modelName ??
      resolveInstanceModel(),
    reviewerModelName:
      readWorkloadModelOverride(settings?.workloadOverrides, 'compare') ??
      readWorkloadModelOverride(settings?.workloadOverrides, 'bootstrap'),
    globalPrompt: settings.globalPrompt,
    glossary: glossaryPrompt,
    confirmedTerms: confirmedEntries
      .filter(isGlossaryName)
      .map(({ id, placeBaseId, termJa, termKo, category, importance, reading, notes }) => ({
        id,
        ...(placeBaseId ? { placeBaseId } : {}),
        termJa,
        termKo,
        category,
        importance,
        ...(reading ? { reading } : {}),
        ...(notes ? { notes } : {}),
      })),
    glossaryVersion: glossaryRow?.glossaryVersion ?? 1,
  };
}

function readWorkloadModelOverride(value: unknown, workload: string): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const candidate = (value as Record<string, unknown>)[workload];
  return typeof candidate === 'string' && candidate.trim() ? candidate.trim() : undefined;
}

/**
 * Reuses the same request identity. A manual replacement binds its identity to the exact saved
 * edition being replaced.
 */
export async function requestTranslation(
  episodeId: string,
  modelOverride?: string,
  ownerUserId?: string,
  replacesTranslationId?: string,
  jobGuard?: JobExecutionGuard,
  onlyIfMissing = false,
  residueRepair?: ResidueReference,
  correction = false
): Promise<{ translationId: string; status: string; reused?: boolean }> {
  const db = getDb();

  const [episode] = await db.select().from(episodes).where(eq(episodes.id, episodeId)).limit(1);

  if (!episode) {
    throw new TranslationEpisodeNotFoundError();
  }

  if (!episode.normalizedTextJa) {
    throw new Error('Episode has no source text to translate');
  }

  if (replacesTranslationId) {
    const [previous] = await db
      .select({ id: translations.id })
      .from(translations)
      .where(
        and(
          eq(translations.id, replacesTranslationId),
          eq(translations.episodeId, episodeId),
          eq(translations.targetLanguage, 'ko'),
          eq(translations.status, 'available')
        )
      )
      .limit(1);
    if (!previous) throw new TranslationToReplaceNotFoundError();
  }

  const sourceChecksum = episode.rawHtmlChecksum ?? 'unknown';

  const [ctx, lockedModel] = await Promise.all([
    loadTranslationContext(episode.novelId, ownerUserId),
    getLockedEpisodeTranslationModel(episode.novelId),
  ]);

  const effectiveModel =
    lockedModel ??
    modelOverride ??
    (residueRepair ? ctx.reviewerModelName : undefined) ??
    ctx.modelName;
  if (
    !lockedModel &&
    modelOverride &&
    (!isEpisodeWorkerModel(effectiveModel, ctx.providerPreference) ||
      !(await isSupportedTranslationModel(effectiveModel, ctx.providerPreference)))
  ) {
    throw new Error(
      `Unknown translation model for provider ${ctx.providerPreference}: ${effectiveModel}`
    );
  }
  const providerKind = resolveProviderKind({
    modelName: effectiveModel,
    deepSeekApiKey: env.DEEPSEEK_API_KEY,
    openRouterApiKey: env.OPENROUTER_API_KEY,
    cpaApiKey: env.CPA_KEY,
    openCodeGoApiKey: env.OPENCODE_API_KEY,
    providerPreference: ctx.providerPreference,
  });
  const runtimeProfile =
    !lockedModel && residueRepair && effectiveModel === ctx.reviewerModelName
      ? captureWorkloadRuntimeProfile('compare', effectiveModel, providerKind)
      : captureTranslationRuntimeProfile(effectiveModel, providerKind);
  if (!lockedModel && ctx.reviewerModelName && !residueRepair) {
    runtimeProfile.reviewer = captureReviewerRuntimeProfile(
      ctx.reviewerModelName,
      ctx.providerPreference
    );
    await validateFrozenWorkloadRuntimeProfile({
      workload: 'compare',
      modelName: runtimeProfile.reviewer.modelName,
      runtimeProfile: runtimeProfile.reviewer,
      providerKind: runtimeProfile.reviewer.providerKind,
    });
  }

  const provider = createTranslationProvider(effectiveModel, ctx.globalPrompt, ctx.glossary, {
    userId: ctx.settingsUserId,
    providerKind,
    runtimeProfile,
  });
  assertKnownTranslationModel(
    await validateFrozenTranslationRuntimeProfile({
      modelName: provider.modelName,
      runtimeProfile,
      providerKind: provider.provider as TranslationProviderKind,
    }),
    provider.modelName
  );

  const promptVersion =
    episodePipelinePromptVersion(runtimeProfile.episodePipeline) ?? PROMPT_VERSION;
  const promptFingerprint = computePromptFingerprint({
    provider: provider.provider,
    modelName: provider.modelName,
    promptVersion,
    globalPrompt: ctx.globalPrompt,
    styleGuide: ctx.glossary,
    glossaryVersion: ctx.glossaryVersion,
    sessionMode: false,
    runtimeProfile,
    confirmedTerms: ctx.confirmedTerms,
  });
  const fingerprint = residueRepair
    ? createHash('sha256')
        .update([promptFingerprint, RESIDUE_POLICY, residueRepair.digest].join('\0'))
        .digest('hex')
        .slice(0, 16)
    : promptFingerprint;
  const identity = buildTranslationIdentity({
    episodeId,
    targetLanguage: 'ko',
    provider: provider.provider,
    modelName: provider.modelName,
    promptVersion,
    sourceChecksum,
    promptFingerprint: fingerprint,
  });
  const identityFilter = and(
    eq(translations.episodeId, identity.episodeId),
    eq(translations.targetLanguage, identity.targetLanguage),
    eq(translations.provider, identity.provider),
    eq(translations.modelName, identity.modelName),
    eq(translations.promptVersion, identity.promptVersion),
    eq(translations.sourceChecksum, identity.sourceChecksum),
    eq(translations.promptFingerprint, identity.promptFingerprint),
    isNull(translations.sessionId),
    replacesTranslationId
      ? eq(translations.replacesTranslationId, replacesTranslationId)
      : isNull(translations.replacesTranslationId)
  );
  const sourceText = episode.normalizedTextJa;
  const authorAnnotations = extractEpisodeAuthorAnnotations(episode.rawTextJa, sourceText);
  return withNovelWork(
    episode.novelId,
    async (admission) => {
      const { db } = admission;
      if (residueRepair) await requireResidueEdition(episodeId, residueRepair, db);
      if (
        residueRepair?.requireSelected &&
        (await getPlannedEpisodeIds(db, episode.novelId)).has(episodeId)
      ) {
        throw new EpisodeAlreadyScheduledError();
      }
      if (onlyIfMissing) {
        const [existing] = await db
          .select({ id: translations.id, status: translations.status })
          .from(translations)
          .where(
            and(
              eq(translations.episodeId, episodeId),
              eq(translations.targetLanguage, 'ko'),
              inArray(translations.status, ['available', 'processing', 'queued'])
            )
          )
          .limit(1);
        if (existing) return { translationId: existing.id, status: existing.status, reused: true };
        if ((await getPlannedEpisodeIds(db, episode.novelId)).has(episodeId))
          throw new EpisodeAlreadyScheduledError();
      }
      const findExisting = () =>
        db
          .select({
            id: translations.id,
            status: translations.status,
            errorCode: translations.errorCode,
          })
          .from(translations)
          .where(identityFilter)
          .limit(1);

      const reuseReceipt = residueRepair?.requireSelected ? { reused: true as const } : {};

      const STALE_ACTIVE_CUTOFF_MS = 5 * 60 * 1000;
      const staleCutoff = new Date(Date.now() - STALE_ACTIVE_CUTOFF_MS);
      const [activeAny] = await db
        .select({
          id: translations.id,
          status: translations.status,
          processingStartedAt: translations.processingStartedAt,
          processingLeaseExpiresAt: translations.processingLeaseExpiresAt,
          updatedAt: translations.updatedAt,
        })
        .from(translations)
        .where(and(identityFilter, inArray(translations.status, ['queued', 'processing'])))
        .limit(1);

      if (
        residueRepair?.requireSelected &&
        (!activeAny || isStaleActiveTranslation(activeAny, staleCutoff))
      ) {
        const replacements = await db
          .select({
            id: translations.id,
            status: translations.status,
            processingStartedAt: translations.processingStartedAt,
            processingLeaseExpiresAt: translations.processingLeaseExpiresAt,
            updatedAt: translations.updatedAt,
          })
          .from(translations)
          .where(
            and(
              eq(translations.episodeId, episodeId),
              eq(translations.targetLanguage, 'ko'),
              inArray(translations.status, ['queued', 'processing'])
            )
          );
        const pending = replacements.find((row) => !isStaleActiveTranslation(row, staleCutoff));
        if (pending) return { translationId: pending.id, status: pending.status, reused: true };
      }

      if (activeAny) {
        if (!isStaleActiveTranslation(activeAny, staleCutoff)) {
          return { translationId: activeAny.id, status: activeAny.status, ...reuseReceipt };
        }
        const reclaimed = await db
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
            activeAny.status === 'processing'
              ? and(
                  eq(translations.id, activeAny.id),
                  eq(translations.status, 'processing'),
                  or(
                    lt(translations.processingLeaseExpiresAt, new Date()),
                    and(
                      isNull(translations.processingLeaseExpiresAt),
                      lt(translations.processingStartedAt, staleCutoff)
                    )
                  )
                )
              : and(
                  eq(translations.id, activeAny.id),
                  eq(translations.status, 'queued'),
                  lt(translations.updatedAt, staleCutoff)
                )
          )
          .returning({ id: translations.id });

        if (reclaimed.length === 0) {
          const [current] = await db
            .select({ status: translations.status })
            .from(translations)
            .where(eq(translations.id, activeAny.id))
            .limit(1);
          return {
            translationId: activeAny.id,
            status: current?.status ?? activeAny.status,
            ...reuseReceipt,
          };
        }

        await enqueueTranslationJob(
          {
            translationId: activeAny.id,
            episodeId,
            novelId: episode.novelId,
            ownerUserId: ctx.jobOwnerUserId,
            providerUserId: ctx.settingsUserId,
            sourceText,
            provider: provider.provider,
            modelName: provider.modelName,
            globalPrompt: ctx.globalPrompt,
            glossary: ctx.glossary,
            confirmedTerms: ctx.confirmedTerms,
            ...(residueRepair ? { residueRepair } : {}),
            ...(correction ? { correction } : {}),
            promptFingerprint: fingerprint,
            runtimeProfile,
            prefaceText: episode.prefaceJa ?? undefined,
            afterwordText: episode.afterwordJa ?? undefined,
            ...authorAnnotations,
          },
          `reclaim:${activeAny.id}`,
          admission
        );

        return { translationId: activeAny.id, status: 'queued' };
      }

      const [existing] = await findExisting();

      if (existing) {
        if (residueRepair && existing.errorCode === 'RESIDUE_REPAIR_REJECTED')
          return { translationId: existing.id, status: existing.status };
        if (existing.status === 'failed') {
          const [requeued] = await db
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
            .where(and(eq(translations.id, existing.id), eq(translations.status, 'failed')))
            .returning({ id: translations.id });
          if (!requeued) {
            const [current] = await findExisting();
            return {
              translationId: current?.id ?? existing.id,
              status: current?.status ?? 'failed',
            };
          }

          await enqueueTranslationJob(
            {
              translationId: existing.id,
              episodeId,
              novelId: episode.novelId,
              ownerUserId: ctx.jobOwnerUserId,
              providerUserId: ctx.settingsUserId,
              sourceText,
              provider: provider.provider,
              modelName: provider.modelName,
              globalPrompt: ctx.globalPrompt,
              glossary: ctx.glossary,
              confirmedTerms: ctx.confirmedTerms,
              ...(residueRepair ? { residueRepair } : {}),
              ...(correction ? { correction } : {}),
              promptFingerprint: fingerprint,
              runtimeProfile,
              prefaceText: episode.prefaceJa ?? undefined,
              afterwordText: episode.afterwordJa ?? undefined,
              ...authorAnnotations,
            },
            undefined,
            admission
          );

          return { translationId: existing.id, status: 'queued' };
        }
        return { translationId: existing.id, status: existing.status, ...reuseReceipt };
      }

      const [row] = await db
        .insert(translations)
        .values({
          ...identity,
          replacesTranslationId,
          status: 'queued',
        })
        .onConflictDoNothing()
        .returning({ id: translations.id });

      if (!row) {
        const [conflict] = await findExisting();
        if (!conflict) throw new Error('Translation request no longer exists');
        return { translationId: conflict.id, status: conflict.status, ...reuseReceipt };
      }

      await enqueueTranslationJob(
        {
          translationId: row.id,
          episodeId,
          novelId: episode.novelId,
          ownerUserId: ctx.jobOwnerUserId,
          providerUserId: ctx.settingsUserId,
          sourceText,
          provider: provider.provider,
          modelName: provider.modelName,
          globalPrompt: ctx.globalPrompt,
          glossary: ctx.glossary,
          confirmedTerms: ctx.confirmedTerms,
          ...(residueRepair ? { residueRepair } : {}),
          ...(correction ? { correction } : {}),
          promptFingerprint: fingerprint,
          runtimeProfile,
          prefaceText: episode.prefaceJa ?? undefined,
          afterwordText: episode.afterwordJa ?? undefined,
          ...authorAnnotations,
        },
        undefined,
        admission
      );

      return { translationId: row.id, status: 'queued' };
    },
    jobGuard
  );
}

async function enqueueTranslationJob(
  payload: TranslationJobPayload,
  deliveryGeneration?: string,
  admission?: JobAdmission
) {
  const jobQueue = getJobQueue();

  await jobQueue.enqueue('translation.episode', payload, {
    entityType: 'episode',
    entityId: payload.episodeId,
    dedupeKey: buildTranslationJobDedupeKey(payload.translationId, deliveryGeneration),
    admission,
  });
}

export function buildTranslationJobDedupeKey(
  translationId: string,
  deliveryGeneration?: string
): string {
  return ['translation', translationId, deliveryGeneration].filter(Boolean).join(':');
}

export async function processQueuedTranslation(
  payload: TranslationJobPayload,
  jobGuard?: JobExecutionGuard
): Promise<'available' | 'not-owned' | 'retry'> {
  await jobGuard?.assertLease();
  const db = getDb();
  const leaseToken = randomUUID();
  const now = new Date();

  const [claimed] = await withNovelWork(
    payload.novelId,
    ({ db }) =>
      db
        .update(translations)
        .set({
          status: 'processing',
          processingStartedAt: now,
          processingToken: leaseToken,
          processingLeaseExpiresAt: new Date(now.getTime() + TRANSLATION_LEASE_MS),
          durationMs: null,
          qualityRepair: null,
          errorCode: null,
          errorMessage: null,
          completedAt: null,
          updatedAt: now,
        })
        .where(
          and(
            eq(translations.id, payload.translationId),
            or(
              eq(translations.status, 'queued'),
              and(
                eq(translations.status, 'failed'),
                inArray(translations.errorCode, [...RETRYABLE_FAILED_TRANSLATION_CODES])
              ),
              and(
                eq(translations.status, 'processing'),
                or(
                  lt(translations.processingLeaseExpiresAt, now),
                  and(
                    isNull(translations.processingLeaseExpiresAt),
                    or(
                      isNull(translations.processingStartedAt),
                      lt(
                        translations.processingStartedAt,
                        new Date(now.getTime() - TRANSLATION_LEASE_MS)
                      )
                    )
                  )
                )
              )
            )
          )
        )
        .returning({ id: translations.id, sourceChecksum: translations.sourceChecksum }),
    jobGuard
  );

  if (!claimed) return getCurrentTranslationOutcome(payload.translationId);

  const providerStartTime = Date.now();
  const stopLeaseHeartbeat = createTranslationLeaseHeartbeat(payload.translationId, leaseToken);
  let residueMetadata: TranslationQualityRepairMetadata['scriptResidue'];

  try {
    await jobGuard?.assertLease();
    const lockedModel = await getLockedEpisodeTranslationModel(payload.novelId);
    if (lockedModel && payload.modelName !== lockedModel) {
      throw new Error(
        `Nocturne translation uses ${lockedModel}. Submit a new translation request.`
      );
    }
    const queuedProfile =
      payload.runtimeProfile ??
      captureTranslationRuntimeProfile(
        payload.modelName,
        payload.provider as TranslationProviderKind
      );
    const runtimeProfile = lockedModel ? { ...queuedProfile, reviewer: undefined } : queuedProfile;
    assertKnownTranslationModel(
      await validateFrozenTranslationRuntimeProfile({
        modelName: payload.modelName,
        runtimeProfile,
        providerKind: payload.provider as TranslationProviderKind,
      }),
      payload.modelName
    );
    await jobGuard?.assertLease();
    const provider = createTranslationProvider(
      payload.modelName,
      payload.globalPrompt,
      payload.glossary,
      {
        userId:
          payload.providerUserId ?? resolveTranslationSettingsOwnerUserId(payload.ownerUserId),
        providerKind: payload.provider as TranslationProviderKind,
        sessionId: payload.sessionId ? `translation-session:${payload.sessionId}` : undefined,
        runtimeProfile,
      }
    );
    const confirmedEntries = (
      payload.confirmedTerms ?? (await loadConfirmedGlossaryTerms(payload.novelId))
    )
      .filter(isGlossaryName)
      .map(formatGlossaryNameSpacing);
    const manual = payload.residueRepair
      ? await requireResidueEdition(payload.episodeId, payload.residueRepair)
      : null;
    if (
      manual &&
      (manual.source.body !== payload.sourceText ||
        (manual.source.preface ?? '') !== (payload.prefaceText ?? '') ||
        (manual.source.afterword ?? '') !== (payload.afterwordText ?? ''))
    ) {
      throw new ResidueConflict('Queued source text changed.');
    }
    const { contextPack, storyReference, authorReadings, authorEmphasis } = manual
      ? {
          contextPack: undefined,
          storyReference: undefined,
          authorReadings: [],
          authorEmphasis: [],
        }
      : await buildTranslationContextResourcesSafely(payload, claimed.sourceChecksum);
    const activeReferenceFor = (text: string) =>
      renderChunkActiveReference({
        sourceText: text,
        confirmedTerms: confirmedEntries,
        authorReadings,
        authorEmphasis,
      });

    await jobGuard?.assertLease();
    if (!(await renewTranslationLease(payload.translationId, leaseToken))) {
      return getCurrentTranslationOutcome(payload.translationId);
    }

    const contextRecordedAt = new Date();
    await db
      .update(translations)
      .set({
        contextSummaryUsed: storyReference ?? null,
        contextPackUsed: contextPack ?? null,
        updatedAt: contextRecordedAt,
      })
      .where(
        and(
          eq(translations.id, payload.translationId),
          eq(translations.status, 'processing'),
          eq(translations.processingToken, leaseToken),
          gt(translations.processingLeaseExpiresAt, contextRecordedAt)
        )
      );
    const chunks = splitIntoChunks(payload.sourceText);
    const isChunked = chunks.length > 1;
    const providerResults: TranslationResult[] = [];

    let finalTranslatedText: string | null = manual?.draft.body ?? null;
    let hadTruncation = false;
    let bodyIncomplete = false;
    let notesIncomplete = false;
    let chunkRepairMetadata: ChunkRepairMetadata[] | null = null;
    let translatedPreface: string | null = manual?.draft.preface ?? null;
    let translatedAfterword: string | null = manual?.draft.afterword ?? null;
    const hasPreface = !!payload.prefaceText?.trim();
    const hasAfterword = !!payload.afterwordText?.trim();
    const notesPending = !manual && (hasPreface || hasAfterword);

    const foldedSource =
      !isChunked && notesPending
        ? buildFoldedSource({
            mainText: payload.sourceText,
            prefaceText: payload.prefaceText,
            afterwordText: payload.afterwordText,
          })
        : null;

    if (foldedSource && !shouldChunk(foldedSource)) {
      const foldedActiveRef = activeReferenceFor(foldedSource);
      let foldedResult = await translateWithTruncationRecovery(
        provider,
        {
          sourceText: foldedSource,
          sourceLanguage: 'ja',
          targetLanguage: 'ko',
          sectionMarkers: true,
          activeReference: foldedActiveRef,
        },
        contextPack,
        jobGuard
      );
      providerResults.push(foldedResult);
      foldedResult = await repairIndexedLinesIfNeeded({
        provider,
        sourceText: foldedSource,
        result: foldedResult,
        activeReference: foldedActiveRef,
        jobGuard,
        providerResults,
        translationId: payload.translationId,
        inspectAlignedDraft: true,
        contextPack,
      });

      const foldedInspection = inspectFoldedTranslationResult(foldedResult, {
        hasPreface,
        hasAfterword,
      });
      hadTruncation = hadTruncation || foldedInspection.hadTruncation;
      const parsed = foldedResult.missingIndexedLineIds?.length ? null : foldedInspection.parsed;
      if (parsed) {
        finalTranslatedText = parsed.main;
        if (
          payload.prefaceText &&
          parsed.preface &&
          hasMatchingLineStructure(payload.prefaceText, parsed.preface)
        ) {
          translatedPreface = parsed.preface;
        }
        if (
          payload.afterwordText &&
          parsed.afterword &&
          hasMatchingLineStructure(payload.afterwordText, parsed.afterword)
        ) {
          translatedAfterword = parsed.afterword;
        }
      } else {
        logger.warn(
          'Folded translation lost its section markers — falling back to separate calls',
          {
            translationId: payload.translationId,
            modelName: provider.modelName,
          }
        );
      }
    }

    if (finalTranslatedText == null && !isChunked) {
      const bodyActiveRef = activeReferenceFor(payload.sourceText);
      let result = await translateWithTruncationRecovery(
        provider,
        {
          sourceText: payload.sourceText,
          sourceLanguage: 'ja',
          targetLanguage: 'ko',
          activeReference: bodyActiveRef,
        },
        contextPack,
        jobGuard
      );
      providerResults.push(result);
      result = await repairIndexedLinesIfNeeded({
        provider,
        sourceText: payload.sourceText,
        result,
        activeReference: bodyActiveRef,
        jobGuard,
        providerResults,
        translationId: payload.translationId,
        inspectAlignedDraft: true,
        contextPack,
      });

      finalTranslatedText = result.translatedText;
      bodyIncomplete =
        hasUnresolvedTruncation(result) || Boolean(result.missingIndexedLineIds?.length);
      if (result.finishReason === 'length') hadTruncation = true;
    } else if (isChunked && !manual) {
      const translatedChunks: string[] = [];
      const chunkRepairs: ChunkRepairMetadata[] = [];
      let previousTail: string | undefined;

      for (const chunk of chunks) {
        const chunkLabel = `${chunk.index + 1}/${chunk.total}`;
        const chunkActiveRef = activeReferenceFor(chunk.text);
        let result = await translateWithTruncationRecovery(
          provider,
          {
            sourceText: chunk.text,
            sourceLanguage: 'ja',
            targetLanguage: 'ko',
            previousChunkSourceTail: chunk.overlapSourceTail,
            previousChunkTranslation: previousTail,
            chunkLabel,
            activeReference: chunkActiveRef,
          },
          contextPack,
          jobGuard
        );
        providerResults.push(result);
        result = await repairIndexedLinesIfNeeded({
          provider,
          sourceText: chunk.text,
          result,
          activeReference: chunkActiveRef,
          jobGuard,
          providerResults,
          translationId: payload.translationId,
          inspectAlignedDraft: true,
          contextPack,
        });

        hadTruncation = retainObservedTruncation(hadTruncation, result.finishReason);

        const chunkInitialWarnings = validateTranslation({
          sourceText: chunk.text,
          translatedText: result.translatedText,
          chunkCount: null,
          confirmedTerms: confirmedEntries.length > 0 ? confirmedEntries : undefined,
        });
        const issuesBefore =
          countChunkRepairableIssues(chunk.text, result.translatedText) +
          (result.missingIndexedLineIds?.length ? 1 : 0);
        let chunkRepair: ChunkRepairMetadata | null = null;
        if (issuesBefore > 0) {
          try {
            const retryDiagnostics = buildStructuralRetryDiagnostics(
              chunk.text,
              result.translatedText,
              chunkInitialWarnings
            );
            let retryResult = await translateWithTruncationRecovery(
              provider,
              {
                sourceText: chunk.text,
                sourceLanguage: 'ja',
                targetLanguage: 'ko',
                previousChunkSourceTail: chunk.overlapSourceTail,
                previousChunkTranslation: previousTail,
                chunkLabel,
                activeReference: chunkActiveRef,
                retryDiagnostics: retryDiagnostics || undefined,
                temperatureOverride: 0.5,
              },
              contextPack,
              jobGuard
            );
            providerResults.push(retryResult);
            retryResult = await repairIndexedLinesIfNeeded({
              provider,
              sourceText: chunk.text,
              result: retryResult,
              activeReference: chunkActiveRef,
              jobGuard,
              providerResults,
              translationId: payload.translationId,
            });
            const issuesAfter =
              countChunkRepairableIssues(chunk.text, retryResult.translatedText) +
              (retryResult.missingIndexedLineIds?.length ? 1 : 0);
            const adopted =
              !!retryResult.translatedText.trim() &&
              !hasUnresolvedTruncation(retryResult) &&
              !retryResult.missingIndexedLineIds?.length &&
              hasMatchingLineStructure(chunk.text, retryResult.translatedText) &&
              (hasUnresolvedTruncation(result) ||
                Boolean(result.missingIndexedLineIds?.length) ||
                !hasMatchingLineStructure(chunk.text, result.translatedText) ||
                issuesAfter < issuesBefore);
            chunkRepair = {
              chunkIndex: chunk.index,
              adopted,
              issuesBefore,
              issuesAfter,
              error: null,
            };
            hadTruncation = retainObservedTruncation(hadTruncation, retryResult.finishReason);
            if (adopted) {
              result = retryResult;
              logger.info('Chunk structural auto-repair adopted', {
                translationId: payload.translationId,
                chunkIndex: chunk.index,
                issuesBefore,
                issuesAfter,
              });
            }
          } catch (err) {
            if (err instanceof JobLeaseLostError) throw err;
            logger.warn('Chunk structural auto-repair failed; keeping original chunk', {
              translationId: payload.translationId,
              chunkIndex: chunk.index,
              error: err instanceof Error ? err.message : 'Unknown error',
            });
            chunkRepair = {
              chunkIndex: chunk.index,
              adopted: false,
              issuesBefore,
              issuesAfter: null,
              error: err instanceof Error ? err.message : 'Unknown error',
            };
          }
        }
        if (chunkRepair) chunkRepairs.push(chunkRepair);
        if (!hasMatchingLineStructure(chunk.text, result.translatedText)) {
          throw new Error(
            `Translation line structure does not match source in chunk ${chunkLabel}`
          );
        }

        if (!hasUnresolvedTruncation(result) && confirmedEntries.length > 0) {
          const chunkMissedBefore = findMissedGlossaryTerms(
            chunk.text,
            result.translatedText,
            confirmedEntries
          );
          const chunkPlan = buildSurgicalGlossaryRepair(
            chunk.text,
            result.translatedText,
            chunkMissedBefore,
            confirmedEntries
          );
          if (chunkPlan) {
            try {
              const chunkOriginalWarnings = validateTranslation({
                sourceText: chunk.text,
                translatedText: result.translatedText,
                chunkCount: null,
                confirmedTerms: confirmedEntries,
              });
              const chunkGlossaryRepair = await executeTargetedGlossaryRepair({
                provider,
                draftText: result.translatedText,
                plan: chunkPlan,
                jobGuard,
                providerResults,
              });
              const chunkRepairedWarnings = validateTranslation({
                sourceText: chunk.text,
                translatedText: chunkGlossaryRepair.translatedText,
                chunkCount: null,
                confirmedTerms: confirmedEntries,
              });
              const chunkMissedAfter = findMissedGlossaryTerms(
                chunk.text,
                chunkGlossaryRepair.translatedText,
                confirmedEntries
              );
              if (
                shouldAdoptGlossaryRepair({
                  missedBefore: chunkMissedBefore.length,
                  missedAfter: chunkMissedAfter.length,
                  originalWarnings: chunkOriginalWarnings,
                  repairedWarnings: chunkRepairedWarnings,
                  retryHadApiTruncation: !isTerminalRepairFinishReason(
                    chunkGlossaryRepair.finishReason
                  ),
                })
              ) {
                result = { ...result, translatedText: chunkGlossaryRepair.translatedText };
                logger.info('Chunk glossary auto-repair adopted', {
                  translationId: payload.translationId,
                  chunkIndex: chunk.index,
                  missedBefore: chunkMissedBefore.length,
                  missedAfter: chunkMissedAfter.length,
                });
              }
            } catch (err) {
              if (err instanceof JobLeaseLostError) throw err;
              logger.warn('Chunk glossary auto-repair failed; keeping chunk draft', {
                translationId: payload.translationId,
                chunkIndex: chunk.index,
                error: err instanceof Error ? err.message : 'Unknown error',
              });
            }
          }
        }

        translatedChunks.push(result.translatedText);
        bodyIncomplete ||=
          hasUnresolvedTruncation(result) || Boolean(result.missingIndexedLineIds?.length);

        previousTail = sliceTranslationTail(result.translatedText);
      }

      if (chunkRepairs.length > 0) {
        chunkRepairMetadata = chunkRepairs;
      }

      finalTranslatedText = reassembleChunks(translatedChunks, chunks);
    }

    const translateAuthorNote = async (sourceText: string): Promise<string | null> => {
      const request: TranslationRequest = {
        sourceText,
        sourceLanguage: 'ja',
        targetLanguage: 'ko',
        isAuthorNote: true,
        activeReference: activeReferenceFor(sourceText),
      };
      for (let attempt = 0; attempt < 2; attempt++) {
        let result = await translateWithTruncationRecovery(provider, request, undefined, jobGuard);
        providerResults.push(result);
        hadTruncation = retainObservedTruncation(hadTruncation, result.finishReason);
        result = await repairIndexedLinesIfNeeded({
          provider,
          sourceText,
          result,
          activeReference: request.activeReference,
          jobGuard,
          providerResults,
          translationId: payload.translationId,
          inspectAlignedDraft: true,
        });
        if (
          !hasUnresolvedTruncation(result) &&
          !result.missingIndexedLineIds?.length &&
          result.translatedText.trim() &&
          hasMatchingLineStructure(sourceText, result.translatedText)
        ) {
          return result.translatedText;
        }
        request.retryDiagnostics = buildStructuralRetryDiagnostics(
          sourceText,
          result.translatedText,
          []
        );
      }
      notesIncomplete = true;
      return null;
    };
    if (notesPending && payload.prefaceText?.trim() && translatedPreface === null) {
      translatedPreface = await translateAuthorNote(payload.prefaceText);
    }
    if (notesPending && payload.afterwordText?.trim() && translatedAfterword === null) {
      translatedAfterword = await translateAuthorNote(payload.afterwordText);
    }

    if (finalTranslatedText === null) {
      throw new Error('Translation produced no output text');
    }

    let qualityWarnings = validateTranslation({
      sourceText: payload.sourceText,
      translatedText: finalTranslatedText,
      chunkCount: isChunked ? chunks.length : null,
      confirmedTerms: confirmedEntries.length > 0 ? confirmedEntries : undefined,
    });
    let qualityRepair: TranslationQualityRepairMetadata | null = null;
    if (chunkRepairMetadata) {
      qualityRepair = { ...(qualityRepair ?? {}), chunkRepairs: chunkRepairMetadata };
    }

    if (
      !manual &&
      shouldRetryTranslation({
        warnings: qualityWarnings,
        hadApiTruncation: bodyIncomplete,
        isChunked,
        attempt: 0,
      })
    ) {
      logger.info('Quality auto-retry triggered', {
        translationId: payload.translationId,
        warnings: qualityWarnings.map((w) => w.code),
        hadTruncation,
      });
      const originalWarnings = [...qualityWarnings];
      const originalHadApiTruncation = bodyIncomplete;
      const originalRetryableIssueCount = countRetryableIssues(
        originalWarnings,
        originalHadApiTruncation
      );
      const retryStartedAt = Date.now();
      try {
        const retryDiagnostics = buildStructuralRetryDiagnostics(
          payload.sourceText,
          finalTranslatedText,
          originalWarnings
        );
        const retryActiveRef = activeReferenceFor(payload.sourceText);
        let retryResult = await translateWithTruncationRecovery(
          provider,
          {
            sourceText: payload.sourceText,
            sourceLanguage: 'ja',
            targetLanguage: 'ko',
            activeReference: retryActiveRef,
            retryDiagnostics: retryDiagnostics || undefined,
            temperatureOverride: 0.5,
          },
          contextPack,
          jobGuard
        );
        providerResults.push(retryResult);
        retryResult = await repairIndexedLinesIfNeeded({
          provider,
          sourceText: payload.sourceText,
          result: retryResult,
          activeReference: retryActiveRef,
          jobGuard,
          providerResults,
          translationId: payload.translationId,
        });

        hadTruncation = retainObservedTruncation(hadTruncation, retryResult.finishReason);
        const retryIncomplete =
          hasUnresolvedTruncation(retryResult) ||
          Boolean(retryResult.missingIndexedLineIds?.length);
        const retryWarnings = validateTranslation({
          sourceText: payload.sourceText,
          translatedText: retryResult.translatedText,
          chunkCount: null,
          confirmedTerms: confirmedEntries.length > 0 ? confirmedEntries : undefined,
        });
        const retryRetryableIssueCount = countRetryableIssues(retryWarnings, retryIncomplete);
        const adopted =
          !!retryResult.translatedText.trim() &&
          !retryIncomplete &&
          hasMatchingLineStructure(payload.sourceText, retryResult.translatedText) &&
          (bodyIncomplete ||
            !hasMatchingLineStructure(payload.sourceText, finalTranslatedText) ||
            retryRetryableIssueCount < originalRetryableIssueCount);
        qualityRepair = {
          attempted: true,
          adopted,
          originalWarnings,
          retryWarnings,
          originalHadApiTruncation,
          retryHadApiTruncation: retryIncomplete,
          originalRetryableIssueCount,
          retryRetryableIssueCount,
          retryFinishReason: retryResult.finishReason ?? null,
          durationMs: Date.now() - retryStartedAt,
          error: null,
        };

        if (adopted) {
          finalTranslatedText = retryResult.translatedText;
          qualityWarnings = retryWarnings;
          bodyIncomplete = false;
          logger.info('Quality auto-retry adopted', {
            translationId: payload.translationId,
            remainingWarnings: retryWarnings.map((w) => w.code),
          });
        } else {
          logger.info('Quality auto-retry did not improve output — keeping original', {
            translationId: payload.translationId,
          });
        }
      } catch (err) {
        if (err instanceof JobLeaseLostError) throw err;
        logger.warn('Quality auto-retry failed; keeping original output', {
          translationId: payload.translationId,
          error: err instanceof Error ? err.message : 'Unknown error',
        });
        qualityRepair = {
          attempted: true,
          adopted: false,
          originalWarnings,
          retryWarnings: null,
          originalHadApiTruncation,
          retryHadApiTruncation: null,
          originalRetryableIssueCount,
          retryRetryableIssueCount: null,
          retryFinishReason: null,
          durationMs: Date.now() - retryStartedAt,
          error: err instanceof Error ? err.message : 'Unknown error',
        };
      }
    }

    if (!finalTranslatedText.trim()) throw new Error('Translation produced no output text');
    if (!manual && !hasMatchingLineStructure(payload.sourceText, finalTranslatedText)) {
      throw new Error('Translation line structure does not match source after automatic retry');
    }

    if (!manual && !isChunked && !bodyIncomplete && confirmedEntries.length > 0) {
      const missedBefore = findMissedGlossaryTerms(
        payload.sourceText,
        finalTranslatedText,
        confirmedEntries
      );
      const glossaryPlan = buildSurgicalGlossaryRepair(
        payload.sourceText,
        finalTranslatedText,
        missedBefore,
        confirmedEntries
      );
      if (glossaryPlan) {
        const repairStartedAt = Date.now();
        const warningsAtRepairTime = [...qualityWarnings];
        try {
          const repairResult = await executeTargetedGlossaryRepair({
            provider,
            draftText: finalTranslatedText,
            plan: glossaryPlan,
            jobGuard,
            providerResults,
          });

          const repairedWarnings = validateTranslation({
            sourceText: payload.sourceText,
            translatedText: repairResult.translatedText,
            chunkCount: null,
            confirmedTerms: confirmedEntries.length > 0 ? confirmedEntries : undefined,
          });
          const missedAfter = findMissedGlossaryTerms(
            payload.sourceText,
            repairResult.translatedText,
            confirmedEntries
          );
          const repairIncomplete = !isTerminalRepairFinishReason(repairResult.finishReason);
          const adopted = shouldAdoptGlossaryRepair({
            missedBefore: missedBefore.length,
            missedAfter: missedAfter.length,
            originalWarnings: warningsAtRepairTime,
            repairedWarnings,
            retryHadApiTruncation: repairIncomplete,
          });
          qualityRepair = {
            ...(qualityRepair ?? {}),
            glossaryRepair: {
              attempted: true,
              adopted,
              missedBefore: missedBefore.map((m) => m.termJa),
              missedAfter: missedAfter.map((m) => m.termJa),
              retryFinishReason: repairResult.finishReason ?? null,
              durationMs: Date.now() - repairStartedAt,
              error: null,
            },
          };

          if (adopted) {
            finalTranslatedText = repairResult.translatedText;
            qualityWarnings = repairedWarnings;
            logger.info('Glossary auto-repair adopted', {
              translationId: payload.translationId,
              missedBefore: missedBefore.length,
              missedAfter: missedAfter.length,
            });
          } else {
            logger.info('Glossary auto-repair did not improve output — keeping original', {
              translationId: payload.translationId,
              missedBefore: missedBefore.length,
              missedAfter: missedAfter.length,
            });
          }
        } catch (err) {
          if (err instanceof JobLeaseLostError) throw err;
          logger.warn('Glossary auto-repair failed; keeping original output', {
            translationId: payload.translationId,
            error: err instanceof Error ? err.message : 'Unknown error',
          });
          qualityRepair = {
            ...(qualityRepair ?? {}),
            glossaryRepair: {
              attempted: true,
              adopted: false,
              missedBefore: missedBefore.map((m) => m.termJa),
              missedAfter: null,
              retryFinishReason: null,
              durationMs: Date.now() - repairStartedAt,
              error: err instanceof Error ? err.message : 'Unknown error',
            },
          };
        }
      }
    }

    if (!lockedModel && !manual && !isChunked && !bodyIncomplete && confirmedEntries.length > 0) {
      const stillMissing = findMissedGlossaryTerms(
        payload.sourceText,
        finalTranslatedText,
        confirmedEntries
      );
      const escalationPlan = buildSurgicalGlossaryRepair(
        payload.sourceText,
        finalTranslatedText,
        stillMissing,
        confirmedEntries
      );
      if (escalationPlan) {
        const escalationProviderPreference = isTranslationProviderPreference(provider.provider)
          ? provider.provider
          : DEFAULT_TRANSLATION_PROVIDER_PREFERENCE;
        const frozenReviewer = runtimeProfile.reviewer;
        const escalationModel = frozenReviewer
          ? frozenReviewer.modelName === provider.modelName
            ? null
            : frozenReviewer.modelName
          : selectGlossaryRepairEscalationModel(
              provider.modelName,
              {
                providerPreference: escalationProviderPreference,
                deepSeekApiKey: env.DEEPSEEK_API_KEY,
                openRouterApiKey: env.OPENROUTER_API_KEY,
                cpaApiKey: env.CPA_KEY,
                openCodeGoApiKey: env.OPENCODE_API_KEY,
              },
              env.OPENROUTER_REPAIR_ESCALATION_MODEL
            );
        if (escalationModel) {
          const escalationStartedAt = Date.now();
          try {
            const escalationProviderKind =
              frozenReviewer?.providerKind ??
              resolveProviderKind({
                modelName: escalationModel,
                deepSeekApiKey: env.DEEPSEEK_API_KEY,
                openRouterApiKey: env.OPENROUTER_API_KEY,
                cpaApiKey: env.CPA_KEY,
                openCodeGoApiKey: env.OPENCODE_API_KEY,
                providerPreference: escalationProviderPreference,
              });
            const escalationRuntimeProfile =
              frozenReviewer ??
              captureWorkloadRuntimeProfile('compare', escalationModel, escalationProviderKind);
            const escalationProvider = createTranslationProvider(
              escalationModel,
              payload.globalPrompt,
              payload.glossary,
              {
                userId:
                  payload.providerUserId ??
                  resolveTranslationSettingsOwnerUserId(payload.ownerUserId),
                providerKind: escalationProviderKind,
                runtimeProfile: escalationRuntimeProfile,
              }
            );
            assertKnownTranslationModel(
              await validateFrozenWorkloadRuntimeProfile({
                workload: 'compare',
                modelName: escalationProvider.modelName,
                runtimeProfile: escalationRuntimeProfile,
                providerKind: escalationProvider.provider as TranslationProviderKind,
              }),
              escalationProvider.modelName
            );

            const escalationResult = await executeTargetedGlossaryRepair({
              provider: escalationProvider,
              draftText: finalTranslatedText,
              plan: escalationPlan,
              jobGuard,
              providerResults,
            });
            const escalatedWarnings = validateTranslation({
              sourceText: payload.sourceText,
              translatedText: escalationResult.translatedText,
              chunkCount: null,
              confirmedTerms: confirmedEntries.length > 0 ? confirmedEntries : undefined,
            });
            const escalatedMissed = findMissedGlossaryTerms(
              payload.sourceText,
              escalationResult.translatedText,
              confirmedEntries
            );
            const escalationIncomplete = !isTerminalRepairFinishReason(
              escalationResult.finishReason
            );
            const escalationAdopted = shouldAdoptGlossaryRepair({
              missedBefore: stillMissing.length,
              missedAfter: escalatedMissed.length,
              originalWarnings: qualityWarnings,
              repairedWarnings: escalatedWarnings,
              retryHadApiTruncation: escalationIncomplete,
            });
            qualityRepair = {
              ...(qualityRepair ?? {}),
              glossaryEscalation: {
                attempted: true,
                adopted: escalationAdopted,
                escalationModel,
                missedBefore: stillMissing.map((m) => m.termJa),
                missedAfter: escalatedMissed.map((m) => m.termJa),
                retryFinishReason: escalationResult.finishReason ?? null,
                durationMs: Date.now() - escalationStartedAt,
                error: null,
              },
            };

            if (escalationAdopted) {
              finalTranslatedText = escalationResult.translatedText;
              qualityWarnings = escalatedWarnings;
              logger.info('Glossary escalation repair adopted', {
                translationId: payload.translationId,
                escalationModel,
                missedBefore: stillMissing.length,
                missedAfter: escalatedMissed.length,
              });
            } else {
              logger.info('Glossary escalation repair did not improve output — keeping current', {
                translationId: payload.translationId,
                escalationModel,
              });
            }
          } catch (err) {
            if (err instanceof JobLeaseLostError) throw err;
            logger.warn('Glossary escalation repair failed; keeping current output', {
              translationId: payload.translationId,
              escalationModel,
              error: err instanceof Error ? err.message : 'Unknown error',
            });
            qualityRepair = {
              ...(qualityRepair ?? {}),
              glossaryEscalation: {
                attempted: true,
                adopted: false,
                escalationModel,
                missedBefore: stillMissing.map((m) => m.termJa),
                missedAfter: null,
                retryFinishReason: null,
                durationMs: Date.now() - escalationStartedAt,
                error: err instanceof Error ? err.message : 'Unknown error',
              },
            };
          }
        }
      }
    }

    const sourceSections = {
      body: payload.sourceText,
      preface: payload.prefaceText ?? null,
      afterword: payload.afterwordText ?? null,
    };
    const draftSections = {
      body: finalTranslatedText,
      preface: translatedPreface,
      afterword: translatedAfterword,
    };
    if (!bodyIncomplete && !notesIncomplete) {
      const guarded = Boolean(runtimeProfile.episodePipeline);
      let providerFailed = false;
      const runRepair = async (target: () => TranslationProvider, request: TranslationRequest) => {
        try {
          const result = await callTranslationProviderWithJobGuard(
            target(),
            request,
            undefined,
            jobGuard
          );
          providerResults.push(result);
          return result;
        } catch (error) {
          if (error instanceof JobLeaseLostError) throw error;
          logger.warn('Targeted residue repair request failed', {
            translationId: payload.translationId,
            errorType: error instanceof Error ? error.name : 'unknown',
          });
          providerFailed = true;
          return null;
        }
      };
      const reviewer = manual ? undefined : runtimeProfile.reviewer;
      const runCorrection = (request: TranslationRequest) =>
        runRepair(
          () =>
            createTranslationProvider(
              DEEPSEEK_EPISODE_WORKER,
              payload.globalPrompt,
              payload.glossary,
              {
                providerKind: 'opencode-go',
                runtimeProfile: {
                  reasoning: 'low',
                  maxTokens: 16_384,
                  openRouterProviderHint: null,
                },
                sessionId: payload.sessionId ?? payload.translationId,
              }
            ),
          request
        );
      const repair = await repairScriptResidue(
        sourceSections,
        draftSections,
        guarded && !manual ? runCorrection : (request) => runRepair(() => provider, request),
        reviewer
          ? (request) =>
              runRepair(
                () =>
                  createTranslationProvider(
                    reviewer.modelName,
                    payload.globalPrompt,
                    payload.glossary,
                    {
                      userId:
                        payload.providerUserId ??
                        resolveTranslationSettingsOwnerUserId(payload.ownerUserId),
                      providerKind: reviewer.providerKind,
                      runtimeProfile: reviewer,
                    }
                  ),
                request
              )
          : undefined,
        { guarded, confirmedTerms: confirmedEntries, contextualReview: !!manual }
      );
      if (repair.metadata.lines) residueMetadata = repair.metadata;
      if (manual && !repair.metadata.lines) throw new ResidueConflict('No matching issue remains.');
      if (manual && !repair.metadata.adopted) {
        if (providerFailed)
          throw new ResidueConflict('Targeted repair failed; the previous edition was retained.');
        throw new ResidueOutputRejected(
          'The targeted repair could not be verified; the previous edition was retained.'
        );
      }

      if (residueMetadata) {
        qualityRepair = { ...(qualityRepair ?? {}), scriptResidue: residueMetadata };
      }
      if (repair.metadata.adopted && repair.edition.body) {
        finalTranslatedText = repair.edition.body;
        translatedPreface = repair.edition.preface;
        translatedAfterword = repair.edition.afterword;
      }
      qualityWarnings = validateTranslation({
        sourceText: payload.sourceText,
        translatedText: finalTranslatedText,
        prefaceText: payload.prefaceText,
        translatedPreface,
        afterwordText: payload.afterwordText,
        translatedAfterword,
        chunkCount: isChunked ? chunks.length : null,
        confirmedTerms: confirmedEntries,
      });
    } else if (manual) {
      throw new ResidueConflict('No matching issue remains.');
    }

    if (hadTruncation) {
      qualityWarnings.push({
        code: 'API_TRUNCATION',
        message:
          'Provider reported an output limit during an attempt. The selected output completed.',
        severity: 'info',
      });
    }

    await jobGuard?.assertLease();
    if (bodyIncomplete || notesIncomplete) {
      throw new Error('Provider output is incomplete after length-limit recovery');
    }
    const aggregatedUsage =
      providerResults.length > 0 ? combineCompleteTranslationUsage(providerResults) : {};
    const finalized = await finalizeTranslationAvailable(
      {
        translationId: payload.translationId,
        episodeId: payload.episodeId,
        novelId: payload.novelId,
        sessionId: payload.sessionId,
        residueRepair: payload.residueRepair,
        leaseToken,
        source: sourceSections,
        translatedText: finalTranslatedText,
        translatedPreface,
        translatedAfterword,
        glossaryOccurrences: collectGlossaryOccurrenceLinks(
          sourceSections,
          { body: finalTranslatedText, preface: translatedPreface, afterword: translatedAfterword },
          confirmedEntries.flatMap((term) => (term.id ? [{ ...term, id: term.id }] : []))
        ),
        inputTokens: aggregatedUsage.inputTokens ?? null,
        outputTokens: aggregatedUsage.outputTokens ?? null,
        chunkCount: isChunked ? chunks.length : null,
        qualityWarnings: qualityWarnings.length > 0 ? qualityWarnings : null,
        qualityRepair,
        durationMs: Date.now() - providerStartTime,
        ownerUserId:
          payload.providerUserId ?? resolveTranslationSettingsOwnerUserId(payload.ownerUserId),
      },
      jobGuard
    );
    if (!finalized) return getCurrentTranslationOutcome(payload.translationId);

    const completedAt = new Date().toISOString();
    try {
      await publishNovelEvent(payload.novelId, {
        type: 'novel.episodes.changed',
        novelId: payload.novelId,
        reason: 'translation.completed',
        at: completedAt,
      });
    } catch (error) {
      logger.warn('Translation committed but completion event publish failed', {
        translationId: payload.translationId,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }

    return 'available';
  } catch (err) {
    if (err instanceof JobLeaseLostError) throw err;
    await jobGuard?.assertLease();
    const message = err instanceof Error ? err.message : 'Unknown error';
    const failureRecordedAt = new Date();
    const errorCode =
      err instanceof ResidueOutputRejected
        ? 'RESIDUE_REPAIR_REJECTED'
        : payload.residueRepair
          ? 'RESIDUE_REPAIR_FAILED'
          : 'TRANSLATION_ERROR';

    const failed = await db
      .update(translations)
      .set({
        status: 'failed',
        durationMs: providerStartTime ? Date.now() - providerStartTime : null,
        errorCode,
        ...(residueMetadata && { qualityRepair: { scriptResidue: residueMetadata } }),
        errorMessage: message.slice(0, 1000),
        processingToken: null,
        processingLeaseExpiresAt: null,
        updatedAt: failureRecordedAt,
      })
      .where(
        and(
          eq(translations.id, payload.translationId),
          eq(translations.status, 'processing'),
          eq(translations.processingToken, leaseToken),
          gt(translations.processingLeaseExpiresAt, failureRecordedAt)
        )
      )
      .returning({ id: translations.id });

    if (failed.length === 0) return getCurrentTranslationOutcome(payload.translationId);

    const failedAt = new Date().toISOString();
    try {
      await publishNovelEvent(payload.novelId, {
        type: 'novel.episodes.changed',
        novelId: payload.novelId,
        reason: 'translation.failed',
        at: failedAt,
      });
    } catch (eventError) {
      logger.warn('Translation failure event publish failed', {
        translationId: payload.translationId,
        error: eventError instanceof Error ? eventError.message : 'Unknown error',
      });
    }

    if (payload.residueRepair) throw new TerminalJobError(message, errorCode);
    throw err;
  } finally {
    stopLeaseHeartbeat();
  }
}

function translationOutcomeFromRow(input: {
  status: string;
  errorCode?: string | null;
  errorMessage?: string | null;
}): 'available' | 'not-owned' | 'retry' {
  if (input.status === 'available') return 'available';
  if (
    input.status === 'failed' &&
    (input.errorCode === 'RESIDUE_REPAIR_REJECTED' || input.errorCode === 'RESIDUE_REPAIR_FAILED')
  ) {
    throw new TerminalJobError(input.errorMessage ?? 'Targeted repair failed.', input.errorCode);
  }
  if (canClaimTranslationForProcessing(input.status, input.errorCode ?? null)) {
    return 'retry';
  }
  return 'not-owned';
}

async function getCurrentTranslationOutcome(
  translationId: string
): Promise<'available' | 'not-owned' | 'retry'> {
  const [translation] = await getDb()
    .select({
      status: translations.status,
      errorCode: translations.errorCode,
      errorMessage: translations.errorMessage,
    })
    .from(translations)
    .where(eq(translations.id, translationId))
    .limit(1);
  if (!translation) throw new Error('Translation not found');
  return translationOutcomeFromRow(translation);
}

export async function getActiveTranslationLeaseRetryDelay(
  translationId: string,
  now: Date = new Date()
): Promise<number | null> {
  const [translation] = await getDb()
    .select({
      status: translations.status,
      processingLeaseExpiresAt: translations.processingLeaseExpiresAt,
      processingStartedAt: translations.processingStartedAt,
    })
    .from(translations)
    .where(eq(translations.id, translationId))
    .limit(1);

  if (translation?.status !== 'processing') return null;
  return getTranslationLeaseRetryDelayFromState(translation, now);
}

async function finalizeTranslationAvailable(
  input: {
    translationId: string;
    episodeId: string;
    novelId: string;
    sessionId?: string;
    residueRepair?: ResidueReference;
    leaseToken: string;
    source: EditionText;
    translatedText: string;
    translatedPreface: string | null;
    translatedAfterword: string | null;
    glossaryOccurrences: GlossaryOccurrenceLink[];
    inputTokens: number | null;
    outputTokens: number | null;
    chunkCount: number | null;
    qualityWarnings: QualityWarning[] | null;
    qualityRepair: TranslationQualityRepairMetadata | null;
    durationMs: number;
    ownerUserId?: string;
  },
  jobGuard?: JobExecutionGuard
): Promise<boolean> {
  const mixed = input.qualityWarnings?.some((warning) => warning.code === 'UNTRANSLATED_SEGMENTS')
    ? inspectResidue(
        input.source,
        {
          body: input.translatedText,
          preface: input.translatedPreface,
          afterword: input.translatedAfterword,
        },
        { scope: 'mixed' }
      ).findings
    : [];
  try {
    return await withNovelWork(
      input.novelId,
      async (admission) => {
        const tx = admission.db;
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`${input.episodeId}:ko`}))`);

        const originalEdition = input.residueRepair
          ? await requireResidueEdition(input.episodeId, input.residueRepair, tx)
          : null;
        const now = new Date();
        const [owned] = await tx
          .update(translations)
          .set({ isCanonical: false, updatedAt: now })
          .where(
            and(
              eq(translations.id, input.translationId),
              eq(translations.status, 'processing'),
              eq(translations.processingToken, input.leaseToken),
              gt(translations.processingLeaseExpiresAt, now)
            )
          )
          .returning({ sourceChecksum: translations.sourceChecksum });
        if (!owned) throw new TranslationLeaseLostDuringFinalizationError();

        let holdPromotion = false;
        if (!originalEdition && mixed.length && owned.sourceChecksum !== 'unknown') {
          const [previous] = await tx
            .select({
              id: translations.id,
              canonical: translations.isCanonical,
              body: translations.translatedText,
              preface: translations.translatedPreface,
              afterword: translations.translatedAfterword,
            })
            .from(translations)
            .where(
              and(
                eq(translations.id, selectedKoreanEditionId(sql`${input.episodeId}::uuid`)),
                eq(translations.sourceChecksum, owned.sourceChecksum)
              )
            )
            .for('update');
          holdPromotion =
            !!previous?.body?.trim() &&
            introducesMixedResidue(
              mixed,
              inspectResidue(input.source, previous, { scope: 'mixed' }).findings
            );
          if (holdPromotion && previous && !previous.canonical) {
            await tx
              .update(translations)
              .set({ isCanonical: true, updatedAt: now })
              .where(eq(translations.id, previous.id));
          }
        }
        const promote = !holdPromotion && (originalEdition?.canonical ?? true);
        if (promote)
          await tx
            .update(translations)
            .set({ isCanonical: false, updatedAt: now })
            .where(
              and(
                eq(translations.episodeId, input.episodeId),
                eq(translations.targetLanguage, 'ko'),
                eq(translations.isCanonical, true)
              )
            );

        const [committed] = await tx
          .update(translations)
          .set({
            status: 'available',
            translatedText: input.translatedText,
            translatedPreface: input.translatedPreface,
            translatedAfterword: input.translatedAfterword,
            glossaryOccurrences:
              owned.sourceChecksum === 'unknown' ? null : input.glossaryOccurrences,
            inputTokens: input.inputTokens,
            outputTokens: input.outputTokens,
            chunkCount: input.chunkCount,
            qualityWarnings: input.qualityWarnings,
            qualityRepair: holdPromotion
              ? { ...input.qualityRepair, canonicalPromotionHeld: 'new_mixed_residue' }
              : input.qualityRepair,
            durationMs: input.durationMs,
            completedAt: now,
            errorCode: null,
            errorMessage: null,
            processingToken: null,
            processingLeaseExpiresAt: null,
            isCanonical: promote,
            updatedAt: now,
          })
          .where(
            and(
              eq(translations.id, input.translationId),
              eq(translations.status, 'processing'),
              eq(translations.processingToken, input.leaseToken),
              gt(translations.processingLeaseExpiresAt, new Date())
            )
          )
          .returning({ id: translations.id });

        if (!committed) throw new TranslationLeaseLostDuringFinalizationError();

        const [episode] = await tx
          .select({ episodeNumber: episodes.episodeNumber })
          .from(episodes)
          .where(eq(episodes.id, input.episodeId))
          .limit(1);
        if (!episode) {
          throw new Error('Translation episode disappeared before glossary outbox insertion');
        }
        const glossaryExtraction = buildDurableGlossaryExtractionJob({
          sessionId: input.sessionId,
          novelId: input.novelId,
          episodeId: input.episodeId,
          episodeNumber: episode.episodeNumber,
          translationId: input.translationId,
          ownerUserId: input.ownerUserId,
        });
        if (glossaryExtraction && !input.residueRepair && !holdPromotion) {
          await getJobQueue().enqueue('glossary.extract', glossaryExtraction.payload, {
            entityType: 'episode',
            entityId: input.episodeId,
            dedupeKey: glossaryExtraction.dedupeKey,
            admission,
          });
        }

        return true;
      },
      jobGuard
    );
  } catch (error) {
    if (error instanceof TranslationLeaseLostDuringFinalizationError) {
      return false;
    }
    throw error;
  }
}

export function requestMissingTranslation(episodeId: string) {
  return requestTranslation(episodeId, undefined, undefined, undefined, undefined, true);
}

export function requestReviewedTranslation(
  episodeId: string,
  modelName: string | undefined,
  replacesTranslationId: string
) {
  return requestTranslation(
    episodeId,
    modelName,
    undefined,
    replacesTranslationId,
    undefined,
    false,
    undefined,
    true
  );
}

export class EpisodeAlreadyScheduledError extends Error {}

export class TranslationEpisodeNotFoundError extends Error {
  constructor() {
    super('Episode not found');
    this.name = 'TranslationEpisodeNotFoundError';
  }
}

export class TranslationToReplaceNotFoundError extends Error {
  constructor() {
    super('Saved translation to replace not found for this episode');
    this.name = 'TranslationToReplaceNotFoundError';
  }
}

function assertKnownTranslationModel(
  result: FrozenTranslationRuntimeProfileValidationResult,
  modelName: string
): void {
  if (result.status === 'unknown-model') {
    throw new Error(`Model "${modelName}" is not present in the model catalog`);
  }
}

class TranslationLeaseLostDuringFinalizationError extends Error {}

async function renewTranslationLease(translationId: string, leaseToken: string): Promise<boolean> {
  const now = new Date();
  const [renewed] = await getDb()
    .update(translations)
    .set({
      processingLeaseExpiresAt: new Date(now.getTime() + TRANSLATION_LEASE_MS),
      updatedAt: now,
    })
    .where(
      and(
        eq(translations.id, translationId),
        eq(translations.status, 'processing'),
        eq(translations.processingToken, leaseToken),
        gt(translations.processingLeaseExpiresAt, now)
      )
    )
    .returning({ id: translations.id });
  return !!renewed;
}

function createTranslationLeaseHeartbeat(translationId: string, leaseToken: string): () => void {
  const timer = setInterval(() => {
    void renewTranslationLease(translationId, leaseToken).catch((error) => {
      logger.warn('Translation lease heartbeat failed', {
        translationId,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    });
  }, TRANSLATION_LEASE_HEARTBEAT_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}

export async function requestTranslationInSession(payload: TranslationJobPayload) {
  await enqueueTranslationJob(payload);
}
