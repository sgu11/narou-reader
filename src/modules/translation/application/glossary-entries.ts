import { eq, and, asc, gte, inArray, sql } from 'drizzle-orm';
import { getDb, type Database } from '@/lib/db/client';
import { novelGlossaryEntries, novelGlossaries } from '@/lib/db/schema';
import type { JobExecutionGuard } from '@/modules/jobs/application/job-queue';
import { logger } from '@/lib/logger';
import type { GlossarySourceEvidence, GlossarySuggestionEvidence } from '../domain/glossary-entry';
import {
  GLOSSARY_NAME_CATEGORIES,
  isGlossaryName,
  isGlossaryNameCategory,
} from '../domain/glossary-entry';
import {
  GLOSSARY_BULK_CONFIRM_CONFIDENCE,
  glossaryKey,
  isBulkConfirmableGlossaryEntry,
  mergeGlossaryEvidence,
} from '../domain/glossary-evidence';
import { glossaryPlaceSuffix, matchesComposedSpelling } from '../domain/glossary-usage';
import {
  assertNoActiveGlossarySession,
  lockGlossaryMutation,
  lockGlossaryMutationAndAssertNoActiveSession,
} from './glossary-session-guard';

export interface GlossaryEntryInput {
  termJa: string;
  termKo: string;
  reading?: string;
  category: 'character' | 'place' | 'term' | 'skill' | 'honorific';
  notes?: string;
  sourceEpisodeNumber?: number;
  status?: 'confirmed' | 'suggested' | 'rejected';
  importance?: number;
  confidence?: number;
  provenanceTranslationId?: string;
  sourceEvidence?: GlossarySourceEvidence;
}

export interface ExistingGlossaryEntryForImport {
  id: string;
  termJa: string;
  termKo: string;
  category: GlossaryEntryInput['category'];
  status: NonNullable<GlossaryEntryInput['status']>;
  importance: number;
  confidence: number | null;
  reading?: string | null;
  notes?: string | null;
  sourceEpisodeNumber?: number | null;
  provenanceTranslationId?: string | null;
  suggestionHistory?: GlossarySuggestionEvidence[];
  sourceEvidence?: GlossarySourceEvidence | null;
}

interface AutomaticGlossaryImportPlan {
  updates: Array<{
    id: string;
    existing: ExistingGlossaryEntryForImport;
    input: GlossaryEntryInput & { status: 'suggested' };
  }>;
  inserts: Array<GlossaryEntryInput & { status: 'suggested' }>;
  imported: number;
  skipped: number;
  conflicts: Array<{
    id: string;
    termJa: string;
    category: GlossaryEntryInput['category'];
    existingTermKo: string;
    candidateTermKo: string;
  }>;
  conflictEvidence: Array<{
    id: string;
    evidence: GlossarySuggestionEvidence;
    sourceEvidence?: GlossarySourceEvidence;
  }>;
  contextUpdates: Array<{ id: string; evidence: GlossarySourceEvidence }>;
}

export function planAutomaticGlossaryImport(
  entries: GlossaryEntryInput[],
  existingRows: ExistingGlossaryEntryForImport[]
): AutomaticGlossaryImportPlan {
  const existingByKey = new Map<string, ExistingGlossaryEntryForImport>();
  for (const row of existingRows) {
    if (!isGlossaryName(row)) continue;
    const key = glossaryKey(row.termJa);
    const previous = existingByKey.get(key);
    if (
      !previous ||
      (previous.status !== 'confirmed' && row.status === 'confirmed') ||
      (previous.status === 'suggested' && row.status === 'rejected')
    )
      existingByKey.set(key, row);
  }

  const seenInputs = new Set<string>();
  const places = [
    ...existingRows.filter((entry) => entry.status === 'confirmed'),
    ...entries.filter((entry) => !existingByKey.has(glossaryKey(entry.termJa))),
  ].filter((entry) => entry.category === 'place');
  const updates: AutomaticGlossaryImportPlan['updates'] = [];
  const inserts: AutomaticGlossaryImportPlan['inserts'] = [];
  const conflicts: AutomaticGlossaryImportPlan['conflicts'] = [];
  const conflictEvidence: AutomaticGlossaryImportPlan['conflictEvidence'] = [];
  const contextUpdates: AutomaticGlossaryImportPlan['contextUpdates'] = [];
  let skipped = 0;

  for (const entry of entries) {
    if (!isGlossaryName(entry)) {
      skipped += 1;
      continue;
    }
    const key = glossaryKey(entry.termJa);
    if (seenInputs.has(key)) {
      skipped += 1;
      continue;
    }
    seenInputs.add(key);

    const existing = existingByKey.get(key);
    if (existing?.status === 'confirmed' || existing?.status === 'rejected') {
      if (entry.sourceEvidence && sameAutomaticTermKo(existing.termKo, entry.termKo)) {
        contextUpdates.push({ id: existing.id, evidence: entry.sourceEvidence });
      } else if (
        existing.status === 'confirmed' &&
        entry.sourceEvidence?.occurrences.some(
          (row) => row.ko && glossaryKey(row.ko).includes(glossaryKey(entry.termKo))
        )
      ) {
        conflictEvidence.push({
          id: existing.id,
          evidence: toSuggestionEvidence(entry),
        });
      }
      skipped += 1;
      continue;
    }

    if (
      !existing &&
      places.some((base) => {
        const suffix = glossaryPlaceSuffix(base.termJa, entry.termJa);
        return suffix && matchesComposedSpelling(entry.termKo, base.termKo, suffix);
      })
    ) {
      skipped += 1;
      continue;
    }

    const automaticInput = { ...entry, status: 'suggested' as const };
    if (existing) {
      if (!sameAutomaticTermKo(existing.termKo, automaticInput.termKo)) {
        conflicts.push({
          id: existing.id,
          termJa: entry.termJa,
          category: entry.category,
          existingTermKo: existing.termKo,
          candidateTermKo: automaticInput.termKo,
        });
        conflictEvidence.push({
          id: existing.id,
          evidence: toSuggestionEvidence(automaticInput),
          sourceEvidence: automaticInput.sourceEvidence,
        });
        skipped += 1;
        continue;
      }
      updates.push({
        id: existing.id,
        existing,
        input: {
          ...automaticInput,
          termKo: existing.termKo,
          importance: Math.max(existing.importance, automaticInput.importance ?? 3),
          confidence: maxConfidence(existing.confidence, automaticInput.confidence),
        },
      });
    } else {
      inserts.push(automaticInput);
    }
  }

  return {
    updates,
    inserts,
    imported: updates.length + inserts.length,
    skipped,
    conflicts,
    conflictEvidence,
    contextUpdates,
  };
}

function toSuggestionEvidence(input: GlossaryEntryInput): GlossarySuggestionEvidence {
  return {
    termKo: input.termKo,
    reading: input.reading ?? null,
    notes: input.notes ?? null,
    sourceEpisodeNumber: input.sourceEpisodeNumber ?? null,
    provenanceTranslationId: input.provenanceTranslationId ?? null,
    confidence: input.confidence ?? null,
    ...(input.sourceEvidence?.review?.source && { source: input.sourceEvidence.review.source }),
  };
}

export function appendSuggestionEvidence(
  history: GlossarySuggestionEvidence[] | undefined,
  evidence: GlossarySuggestionEvidence
): GlossarySuggestionEvidence[] {
  const current = history ?? [];
  const alreadyRecorded = current.some(
    (item) =>
      item.termKo === evidence.termKo &&
      item.reading === evidence.reading &&
      item.notes === evidence.notes &&
      item.sourceEpisodeNumber === evidence.sourceEpisodeNumber &&
      item.provenanceTranslationId === evidence.provenanceTranslationId &&
      item.confidence === evidence.confidence &&
      item.modelName === evidence.modelName &&
      item.source?.url === evidence.source?.url
  );
  return alreadyRecorded ? current : [...current, evidence];
}

function sameAutomaticTermKo(left: string, right: string): boolean {
  return glossaryKey(left) === glossaryKey(right);
}

function maxConfidence(existing: number | null, incoming: number | undefined): number | undefined {
  if (existing == null && incoming == null) return undefined;
  return Math.max(existing ?? 0, incoming ?? 0);
}

export async function listGlossaryEntries(novelId: string, statusFilter?: string) {
  const db = getDb();
  const conditions = [
    eq(novelGlossaryEntries.novelId, novelId),
    inArray(novelGlossaryEntries.category, GLOSSARY_NAME_CATEGORIES),
  ];
  if (statusFilter === 'confirmed' || statusFilter === 'suggested' || statusFilter === 'rejected') {
    conditions.push(eq(novelGlossaryEntries.status, statusFilter));
  }
  const entries = await db
    .select()
    .from(novelGlossaryEntries)
    .where(and(...conditions))
    .orderBy(asc(novelGlossaryEntries.category), asc(novelGlossaryEntries.termJa));
  return entries.filter(isGlossaryName);
}

export async function createGlossaryEntry(novelId: string, input: GlossaryEntryInput) {
  if (!isGlossaryName(input)) return null;
  const db = getDb();
  const entry = await db.transaction(async (tx) => {
    await lockGlossaryMutation(tx, novelId);
    if (input.status === 'confirmed') {
      await assertNoActiveGlossarySession(novelId, tx);
    }
    const [created] = await tx
      .insert(novelGlossaryEntries)
      .values({
        novelId,
        termJa: input.termJa,
        termKo: input.termKo,
        reading: input.reading?.trim() || null,
        category: input.category,
        notes: input.notes?.trim() || null,
        sourceEpisodeNumber: input.sourceEpisodeNumber ?? null,
        status: input.status ?? 'suggested',
        importance: input.importance ?? 3,
        confidence: input.confidence ?? null,
        provenanceTranslationId: input.provenanceTranslationId ?? null,
      })
      .onConflictDoNothing()
      .returning();
    if (created && input.status === 'confirmed') {
      await bumpGlossaryVersionInTransaction(tx, novelId);
    }
    return created ?? null;
  });

  return entry ?? null;
}

/** Bumps glossary_version if the previous or new status is confirmed. */
export async function updateGlossaryEntry(
  entryId: string,
  novelId: string,
  updates: Partial<GlossaryEntryInput>,
  transaction?: DatabaseTransaction
) {
  if (updates.category !== undefined && !isGlossaryNameCategory(updates.category)) return null;
  const apply = async (tx: DatabaseTransaction) => {
    await lockGlossaryMutation(tx, novelId);
    const [current] = await tx
      .select({
        status: novelGlossaryEntries.status,
        termJa: novelGlossaryEntries.termJa,
        termKo: novelGlossaryEntries.termKo,
        category: novelGlossaryEntries.category,
      })
      .from(novelGlossaryEntries)
      .where(and(eq(novelGlossaryEntries.id, entryId), eq(novelGlossaryEntries.novelId, novelId)))
      .limit(1);

    if (
      !current ||
      !isGlossaryName(current) ||
      !isGlossaryName({
        category: updates.category ?? current.category,
        termJa: updates.termJa ?? current.termJa,
      })
    )
      return null;
    if (current.status === 'confirmed' || updates.status === 'confirmed') {
      await assertNoActiveGlossarySession(novelId, tx);
    }

    const [updated] = await tx
      .update(novelGlossaryEntries)
      .set({
        ...((updates.termJa !== undefined && updates.termJa !== current?.termJa) ||
        (updates.termKo !== undefined && updates.termKo !== current?.termKo) ||
        (updates.category !== undefined && updates.category !== current?.category) ||
        (updates.status !== undefined && updates.status !== 'confirmed')
          ? { placeBaseId: null }
          : {}),
        ...(updates.termJa !== undefined && {
          termJa: updates.termJa,
          ...(updates.termJa !== current?.termJa && {
            sourceEvidence: null,
            suggestionHistory: [],
          }),
        }),
        ...(updates.termKo !== undefined && { termKo: updates.termKo }),
        ...(updates.reading !== undefined && { reading: updates.reading?.trim() || null }),
        ...(updates.category !== undefined && { category: updates.category }),
        ...(updates.notes !== undefined && { notes: updates.notes?.trim() || null }),
        ...(updates.sourceEpisodeNumber !== undefined && {
          sourceEpisodeNumber: updates.sourceEpisodeNumber,
        }),
        ...(updates.status !== undefined && { status: updates.status }),
        ...(updates.importance !== undefined && {
          importance: updates.importance,
        }),
        ...(updates.confidence !== undefined && {
          confidence: updates.confidence,
        }),
        updatedAt: new Date(),
      })
      .where(and(eq(novelGlossaryEntries.id, entryId), eq(novelGlossaryEntries.novelId, novelId)))
      .returning();
    if (updated) {
      if (current?.category === 'place') {
        const dependents = and(
          eq(novelGlossaryEntries.novelId, novelId),
          eq(novelGlossaryEntries.placeBaseId, entryId),
          inArray(novelGlossaryEntries.category, GLOSSARY_NAME_CATEGORIES)
        );
        if (
          updated.status !== 'confirmed' ||
          updated.category !== 'place' ||
          current.termJa !== updated.termJa
        ) {
          await tx.update(novelGlossaryEntries).set({ placeBaseId: null }).where(dependents);
        } else if (current.termKo !== updated.termKo) {
          const forms = await tx
            .select({
              id: novelGlossaryEntries.id,
              termJa: novelGlossaryEntries.termJa,
            })
            .from(novelGlossaryEntries)
            .where(dependents);
          for (const form of forms) {
            const suffix = glossaryPlaceSuffix(updated.termJa, form.termJa);
            await tx
              .update(novelGlossaryEntries)
              .set(
                suffix
                  ? { termKo: updated.termKo + ' ' + suffix, updatedAt: new Date() }
                  : { placeBaseId: null }
              )
              .where(eq(novelGlossaryEntries.id, form.id));
          }
        }
      }
      const wasConfirmed = current?.status === 'confirmed';
      const isConfirmed = (updates.status ?? current?.status) === 'confirmed';
      if (wasConfirmed || isConfirmed) {
        await bumpGlossaryVersionInTransaction(tx, novelId);
      }
    }
    return updated ?? null;
  };
  return transaction ? apply(transaction) : getDb().transaction(apply);
}

export async function deleteGlossaryEntry(entryId: string, novelId: string) {
  const db = getDb();
  const deleted = await db.transaction(async (tx) => {
    await lockGlossaryMutation(tx, novelId);
    const [current] = await tx
      .select({
        status: novelGlossaryEntries.status,
        category: novelGlossaryEntries.category,
        termJa: novelGlossaryEntries.termJa,
      })
      .from(novelGlossaryEntries)
      .where(and(eq(novelGlossaryEntries.id, entryId), eq(novelGlossaryEntries.novelId, novelId)))
      .limit(1);
    if (!current || !isGlossaryName(current)) return false;
    if (current.status === 'confirmed') {
      await assertNoActiveGlossarySession(novelId, tx);
    }
    const [removed] = await tx
      .delete(novelGlossaryEntries)
      .where(and(eq(novelGlossaryEntries.id, entryId), eq(novelGlossaryEntries.novelId, novelId)))
      .returning({ status: novelGlossaryEntries.status });
    if (removed?.status === 'confirmed') {
      await bumpGlossaryVersionInTransaction(tx, novelId);
    }
    return removed;
  });

  return deleted != null;
}

export async function bulkConfirmGlossaryEntries(
  novelId: string,
  options?: { minConfidence?: number; entryIds?: string[] }
) {
  const db = getDb();
  const minConfidence = Math.max(
    GLOSSARY_BULK_CONFIRM_CONFIDENCE,
    options?.minConfidence ?? GLOSSARY_BULK_CONFIRM_CONFIDENCE
  );
  const entryIds = options?.entryIds?.length ? Array.from(new Set(options.entryIds)) : undefined;

  return db.transaction(async (tx) => {
    await lockGlossaryMutation(tx, novelId);
    await assertNoActiveGlossarySession(novelId, tx);

    const conditions = [
      eq(novelGlossaryEntries.novelId, novelId),
      eq(novelGlossaryEntries.status, 'suggested'),
      inArray(novelGlossaryEntries.category, GLOSSARY_NAME_CATEGORIES),
    ];
    const candidates = await tx
      .select()
      .from(novelGlossaryEntries)
      .where(
        and(
          ...conditions,
          entryIds
            ? inArray(novelGlossaryEntries.id, entryIds)
            : gte(novelGlossaryEntries.confidence, minConfidence)
        )
      );
    const selectedIds = candidates
      .filter(
        (entry) =>
          isGlossaryName(entry) &&
          (entryIds || isBulkConfirmableGlossaryEntry(entry, minConfidence))
      )
      .map(({ id }) => id);
    if (!selectedIds.length) return { confirmed: 0, entries: [] };
    conditions.push(inArray(novelGlossaryEntries.id, selectedIds));

    const updated = await tx
      .update(novelGlossaryEntries)
      .set({
        status: 'confirmed',
        confidence: 1,
        updatedAt: new Date(),
      })
      .where(and(...conditions))
      .returning();

    if (updated.length > 0) {
      await bumpGlossaryVersionInTransaction(tx, novelId);
    }

    return { confirmed: updated.length, entries: updated };
  });
}

/** Imports machine suggestions while preserving confirmed and rejected entries. */
export async function importGlossaryEntries(
  novelId: string,
  entries: GlossaryEntryInput[],
  guard?: JobExecutionGuard
): Promise<{ imported: number; skipped: number }> {
  const db = getDb();
  if (entries.length === 0) return { imported: 0, skipped: 0 };

  return db.transaction(async (tx) => {
    await lockGlossaryMutationAndAssertNoActiveSession(tx, novelId);

    return importGlossaryEntriesInTransaction(tx, novelId, entries, guard);
  });
}

type DatabaseTransaction = Parameters<Parameters<Database['transaction']>[0]>[0];

/** Requires the caller to hold the novel’s glossary mutation lock within the transaction. */
export async function importGlossaryEntriesInTransaction(
  tx: DatabaseTransaction,
  novelId: string,
  entries: GlossaryEntryInput[],
  guard?: JobExecutionGuard
): Promise<{ imported: number; skipped: number }> {
  if (entries.length === 0) return { imported: 0, skipped: 0 };

  await guard?.assertLease(tx);
  const existingRows = await tx
    .select({
      id: novelGlossaryEntries.id,
      termJa: novelGlossaryEntries.termJa,
      termKo: novelGlossaryEntries.termKo,
      category: novelGlossaryEntries.category,
      status: novelGlossaryEntries.status,
      importance: novelGlossaryEntries.importance,
      confidence: novelGlossaryEntries.confidence,
      reading: novelGlossaryEntries.reading,
      notes: novelGlossaryEntries.notes,
      sourceEpisodeNumber: novelGlossaryEntries.sourceEpisodeNumber,
      provenanceTranslationId: novelGlossaryEntries.provenanceTranslationId,
      suggestionHistory: novelGlossaryEntries.suggestionHistory,
      sourceEvidence: novelGlossaryEntries.sourceEvidence,
    })
    .from(novelGlossaryEntries)
    .where(
      and(
        eq(novelGlossaryEntries.novelId, novelId),
        inArray(novelGlossaryEntries.category, GLOSSARY_NAME_CATEGORIES)
      )
    )
    .orderBy(asc(novelGlossaryEntries.createdAt), asc(novelGlossaryEntries.id));
  const plan = planAutomaticGlossaryImport(entries, existingRows);

  if (plan.conflicts.length > 0) {
    logger.warn('Glossary suggestion conflicts require human review', {
      novelId,
      conflictCount: plan.conflicts.length,
      conflicts: plan.conflicts.slice(0, 5),
    });
  }

  for (const { id, input, existing } of plan.updates) {
    await tx
      .update(novelGlossaryEntries)
      .set({
        termKo: input.termKo,
        sourceEvidence: mergeGlossaryEvidence(existing.sourceEvidence, input.sourceEvidence),
        reading: input.reading ?? existing.reading ?? null,
        notes: input.notes ?? existing.notes ?? null,
        sourceEpisodeNumber: input.sourceEpisodeNumber ?? existing.sourceEpisodeNumber ?? null,
        status: 'suggested',
        importance: input.importance ?? 3,
        confidence: input.confidence ?? null,
        provenanceTranslationId:
          input.provenanceTranslationId ?? existing.provenanceTranslationId ?? null,
        updatedAt: new Date(),
      })
      .where(eq(novelGlossaryEntries.id, id));
  }

  for (const { id, evidence } of plan.contextUpdates) {
    const existing = existingRows.find((row) => row.id === id);
    if (!existing) continue;
    await tx
      .update(novelGlossaryEntries)
      .set({ sourceEvidence: mergeGlossaryEvidence(existing.sourceEvidence, evidence) })
      .where(eq(novelGlossaryEntries.id, id));
  }

  for (const { id, evidence, sourceEvidence } of plan.conflictEvidence) {
    const existing = existingRows.find((row) => row.id === id);
    if (!existing) continue;
    await tx
      .update(novelGlossaryEntries)
      .set({
        suggestionHistory: appendSuggestionEvidence(existing.suggestionHistory, evidence),
        sourceEvidence: mergeGlossaryEvidence(existing.sourceEvidence, sourceEvidence),
        updatedAt: new Date(),
      })
      .where(eq(novelGlossaryEntries.id, id));
  }

  let insertedCount = 0;
  if (plan.inserts.length > 0) {
    const inserted = await tx
      .insert(novelGlossaryEntries)
      .values(
        plan.inserts.map((input) => ({
          novelId,
          termJa: input.termJa,
          termKo: input.termKo,
          reading: input.reading ?? null,
          category: input.category,
          notes: input.notes ?? null,
          sourceEpisodeNumber: input.sourceEpisodeNumber ?? null,
          status: 'suggested' as const,
          sourceEvidence: input.sourceEvidence,
          importance: input.importance ?? 3,
          confidence: input.confidence ?? null,
          provenanceTranslationId: input.provenanceTranslationId ?? null,
        }))
      )
      .onConflictDoNothing()
      .returning({ id: novelGlossaryEntries.id });
    insertedCount = inserted.length;
  }

  const imported = plan.updates.length + insertedCount;
  return {
    imported,
    skipped: entries.length - imported,
  };
}

export async function bumpGlossaryVersionInTransaction(tx: DatabaseTransaction, novelId: string) {
  await tx
    .insert(novelGlossaries)
    .values({
      novelId,
      glossary: '',
      glossaryVersion: 2,
    })
    .onConflictDoUpdate({
      target: novelGlossaries.novelId,
      set: {
        glossaryVersion: sql`${novelGlossaries.glossaryVersion} + 1`,
        updatedAt: new Date(),
      },
    });
}
