import {
  GLOSSARY_NAME_CATEGORIES,
  type GlossaryNameCategory,
} from '@/modules/translation/domain/glossary-entry';
import type { TranslationKey } from '@/lib/i18n/dictionaries';
import {
  GLOSSARY_BULK_CONFIRM_CONFIDENCE,
  isBulkConfirmableGlossaryEntry,
} from '@/modules/translation/domain/glossary-evidence';
import type {
  GlossarySourceEvidence,
  GlossarySuggestionEvidence,
} from '@/modules/translation/domain/glossary-entry';

export interface GlossaryEntry {
  id: string;
  novelId: string;
  termJa: string;
  termKo: string;
  placeBaseId?: string | null;
  reading: string | null;
  category: string;
  notes: string | null;
  importance: number;
  sourceEpisodeNumber: number | null;
  status: 'confirmed' | 'suggested' | 'rejected';
  confidence: number | null;
  suggestionHistory?: GlossarySuggestionEvidence[];
  sourceEvidence?: GlossarySourceEvidence | null;
  createdAt: string;
  updatedAt: string;
}

export type Category = GlossaryNameCategory;
export type FilterTab = 'suggested' | Category | 'rejected';

export const READY_TO_CONFIRM_CONFIDENCE = GLOSSARY_BULK_CONFIRM_CONFIDENCE;

export function glossaryAlternativeSpellings(
  entry: Pick<GlossaryEntry, 'termKo' | 'suggestionHistory'>
) {
  const current = entry.termKo.trim();
  return [...new Set((entry.suggestionHistory ?? []).map((item) => item.termKo.trim()))].filter(
    (term) => term && term !== current
  );
}

export function hasSuggestionConflicts(entry: {
  suggestionHistory?: GlossarySuggestionEvidence[];
}): boolean {
  return Array.isArray(entry.suggestionHistory) && entry.suggestionHistory.length > 0;
}

export function isReadyToConfirm(
  entry: Parameters<typeof isBulkConfirmableGlossaryEntry>[0] & { status: string }
): boolean {
  return entry.status === 'suggested' && isBulkConfirmableGlossaryEntry(entry);
}

export function sortSuggestedEntries<
  T extends {
    confidence: number | null;
    importance: number;
    termJa: string;
    category?: string;
    reading?: string | null;
    suggestionHistory?: GlossarySuggestionEvidence[];
    sourceEvidence?: GlossarySourceEvidence | null;
  },
>(entries: readonly T[]): T[] {
  return [...entries].sort((a, b) => {
    const aPriority = hasSuggestionConflicts(a) ? 2 : isBulkConfirmableGlossaryEntry(a) ? 1 : 0;
    const bPriority = hasSuggestionConflicts(b) ? 2 : isBulkConfirmableGlossaryEntry(b) ? 1 : 0;
    if (bPriority !== aPriority) return bPriority - aPriority;
    const confDiff = (b.confidence ?? 0) - (a.confidence ?? 0);
    if (Math.abs(confDiff) > 1e-6) return confDiff;
    if (b.importance !== a.importance) return b.importance - a.importance;
    return a.termJa.localeCompare(b.termJa);
  });
}

export interface GlossaryEditorProps {
  novelId: string;
}

export const CATEGORIES = GLOSSARY_NAME_CATEGORIES;

export const CATEGORY_I18N_KEYS: Record<Category, TranslationKey> = {
  character: 'glossary.character',
  place: 'glossary.place',
};

export function categoryColor(cat: string): string {
  switch (cat) {
    case 'character':
      return 'bg-blue-500/15 text-blue-700 dark:text-blue-300';
    case 'place':
      return 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300';
    default:
      return 'bg-surface-strong text-muted';
  }
}

export const PAGE_SIZE = 30;
