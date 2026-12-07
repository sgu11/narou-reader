import {
  index,
  boolean,
  integer,
  jsonb,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import {
  contentLanguageEnum,
  glossaryEntryCategoryEnum,
  glossaryEntryStatusEnum,
  sessionStatusEnum,
  translationStatusEnum,
} from './enums';
import { episodes } from './episodes';
import { users } from './users';
import { novels } from './novels';
import type { FrozenTranslationRuntimeProfile } from '@/modules/translation/domain/provider';
import type {
  ConfirmedTranslationTerm,
  GlossarySuggestionEvidence,
  GlossarySourceEvidence,
} from '@/modules/translation/domain/glossary-entry';
import type { TranslationProviderPreference } from '@/modules/translation/domain/provider-routing';
import type { GlossaryOccurrenceLink } from '@/modules/translation/domain/glossary-usage';

export const translations = pgTable(
  'translations',
  {
    id: uuid().primaryKey().defaultRandom(),
    episodeId: uuid('episode_id')
      .notNull()
      .references(() => episodes.id, { onDelete: 'cascade' }),
    targetLanguage: contentLanguageEnum('target_language').notNull(),
    provider: text('provider').notNull(),
    modelName: text('model_name').notNull(),
    promptVersion: text('prompt_version').notNull(),
    sourceChecksum: text('source_checksum').notNull(),
    status: translationStatusEnum().notNull().default('queued'),
    translatedText: text('translated_text'),
    bodyParagraphCount: integer('body_paragraph_count')
      .generatedAlwaysAs(sql`count_episode_body_paragraphs("translated_text")`)
      .notNull(),
    translatedPreface: text('translated_preface'),
    translatedAfterword: text('translated_afterword'),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    estimatedCostUsd: real('estimated_cost_usd'),
    processingStartedAt: timestamp('processing_started_at', { withTimezone: true }),
    processingToken: uuid('processing_token'),
    processingLeaseExpiresAt: timestamp('processing_lease_expires_at', { withTimezone: true }),
    durationMs: integer('duration_ms'),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    promptFingerprint: text('prompt_fingerprint').notNull().default('legacy'),
    qualityWarnings: jsonb('quality_warnings'),
    qualityRepair: jsonb('quality_repair'),
    glossaryOccurrences: jsonb('glossary_occurrences').$type<GlossaryOccurrenceLink[]>(),
    sessionId: uuid('session_id'),
    replacesTranslationId: uuid('replaces_translation_id'),
    contextSummaryUsed: text('context_summary_used'),
    contextPackUsed: text('context_pack_used'),
    chunkCount: integer('chunk_count'),
    isCanonical: boolean('is_canonical').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (table) => [
    index('translations_episode_language_created_idx').on(
      table.episodeId,
      table.targetLanguage,
      table.createdAt
    ),
    index('translations_status_completed_idx').on(table.status, table.completedAt),
    index('translations_active_status_idx')
      .on(table.episodeId, table.status)
      .where(sql`${table.status} in ('queued', 'processing')`),
    index('translations_processing_lease_idx')
      .on(table.status, table.processingLeaseExpiresAt)
      .where(sql`${table.status} = 'processing'`),
    index('translations_language_status_episode_idx').on(
      table.targetLanguage,
      table.status,
      table.episodeId
    ),
    index('translations_episode_created_ko_idx')
      .on(table.episodeId, table.createdAt.desc())
      .where(sql`${table.targetLanguage} = 'ko'`),
    uniqueIndex('translations_standalone_identity_idx')
      .on(
        table.episodeId,
        table.targetLanguage,
        table.provider,
        table.modelName,
        table.promptVersion,
        table.sourceChecksum,
        table.promptFingerprint
      )
      .where(sql`${table.sessionId} is null and ${table.replacesTranslationId} is null`),
    uniqueIndex('translations_replacement_identity_idx')
      .on(
        table.episodeId,
        table.targetLanguage,
        table.provider,
        table.modelName,
        table.promptVersion,
        table.sourceChecksum,
        table.promptFingerprint,
        table.replacesTranslationId
      )
      .where(sql`${table.sessionId} is null and ${table.replacesTranslationId} is not null`),
    uniqueIndex('translations_session_identity_idx')
      .on(
        table.episodeId,
        table.targetLanguage,
        table.provider,
        table.modelName,
        table.promptVersion,
        table.sourceChecksum,
        table.promptFingerprint,
        table.sessionId
      )
      .where(sql`${table.sessionId} is not null`),
    uniqueIndex('translations_canonical_per_episode_language_idx')
      .on(table.episodeId, table.targetLanguage)
      .where(sql`${table.isCanonical}`),
  ]
);

export const translationSettings = pgTable('translation_settings', {
  id: uuid().primaryKey().defaultRandom(),
  userId: uuid('user_id')
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: 'cascade' }),
  provider: text('provider').$type<TranslationProviderPreference>().notNull().default('auto'),
  modelName: text('model_name').notNull().default('muse-spark-1.3-contributor'),
  globalPrompt: text('global_prompt').notNull().default(''),
  favoriteModels: text('favorite_models')
    .array()
    .notNull()
    .default(sql`'{}'::text[]`),
  workloadOverrides: jsonb('workload_overrides').$type<Partial<Record<string, string>>>(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const translationSessions = pgTable(
  'translation_sessions',
  {
    id: uuid().primaryKey().defaultRandom(),
    novelId: uuid('novel_id')
      .notNull()
      .references(() => novels.id, { onDelete: 'cascade' }),
    status: sessionStatusEnum().notNull().default('active'),
    provider: text('provider').notNull().default('openrouter'),
    modelName: text('model_name').notNull(),
    glossaryVersion: integer('glossary_version').notNull().default(1),
    glossarySnapshot: text('glossary_snapshot'),
    glossaryTermsSnapshot: jsonb('glossary_terms_snapshot').$type<ConfirmedTranslationTerm[]>(),
    runtimeProfileSnapshot: jsonb(
      'runtime_profile_snapshot'
    ).$type<FrozenTranslationRuntimeProfile>(),
    promptFingerprint: text('prompt_fingerprint'),
    contextSummary: text('context_summary'),
    lastEpisodeNumber: integer('last_episode_number'),
    episodeCount: integer('episode_count').notNull().default(0),
    totalCostUsd: real('total_cost_usd').notNull().default(0),
    costBudgetUsd: real('cost_budget_usd'),
    creatorUserId: uuid('creator_user_id'),
    episodePlan: uuid('episode_plan').array(),
    isCorrection: boolean('is_correction').notNull().default(false),
    prepareReading: boolean('prepare_reading').notNull().default(false),
    sourceFailedIndexes: integer('source_failed_indexes')
      .array()
      .notNull()
      .default(sql`'{}'::integer[]`),
    skippedIndexes: integer('skipped_indexes')
      .array()
      .notNull()
      .default(sql`'{}'::integer[]`),
    expectedNextIndex: integer('expected_next_index').notNull().default(0),
    leaseToken: uuid('lease_token'),
    leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }),
    globalPrompt: text('global_prompt').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('translation_sessions_novel_status_idx').on(table.novelId, table.status),
    index('translation_sessions_lease_expiry_idx').on(table.status, table.leaseExpiresAt),
    uniqueIndex('translation_sessions_one_active_per_novel_idx')
      .on(table.novelId)
      .where(sql`${table.status} = 'active'`),
  ]
);

export const novelGlossaries = pgTable('novel_glossaries', {
  id: uuid().primaryKey().defaultRandom(),
  novelId: uuid('novel_id')
    .notNull()
    .unique()
    .references(() => novels.id, { onDelete: 'cascade' }),
  glossary: text('glossary').notNull().default(''),
  glossaryVersion: integer('glossary_version').notNull().default(1),
  modelName: text('model_name'),
  episodeCount: integer('episode_count'),
  estimatedCostUsd: real('estimated_cost_usd'),
  generatedAt: timestamp('generated_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const novelGlossaryEntries = pgTable(
  'novel_glossary_entries',
  {
    id: uuid().primaryKey().defaultRandom(),
    novelId: uuid('novel_id')
      .notNull()
      .references(() => novels.id, { onDelete: 'cascade' }),
    termJa: text('term_ja').notNull(),
    termKo: text('term_ko').notNull(),
    placeBaseId: uuid('place_base_id').references((): AnyPgColumn => novelGlossaryEntries.id, {
      onDelete: 'set null',
    }),
    reading: text('reading'),
    category: glossaryEntryCategoryEnum().notNull(),
    notes: text('notes'),
    sourceEpisodeNumber: integer('source_episode_number'),
    status: glossaryEntryStatusEnum().notNull().default('suggested'),
    importance: integer('importance').notNull().default(3),
    confidence: real('confidence'),
    provenanceTranslationId: uuid('provenance_translation_id'),
    sourceEvidence: jsonb('source_evidence').$type<GlossarySourceEvidence>(),
    suggestionHistory: jsonb('suggestion_history')
      .$type<GlossarySuggestionEvidence[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('novel_glossary_entries_place_base_idx').on(table.placeBaseId),
    index('novel_glossary_entries_status_importance_idx').on(
      table.novelId,
      table.status,
      table.importance
    ),
    uniqueIndex('novel_glossary_entries_unique_idx').on(
      table.novelId,
      table.termJa,
      table.category
    ),
  ]
);
