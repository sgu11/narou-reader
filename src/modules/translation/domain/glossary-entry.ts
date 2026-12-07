export const GLOSSARY_NAME_CATEGORIES = ['character', 'place'] as const;
export type GlossaryNameCategory = (typeof GLOSSARY_NAME_CATEGORIES)[number];

export function isGlossaryNameCategory(
  category: string | null | undefined
): category is GlossaryNameCategory {
  return category === 'character' || category === 'place';
}

export function isGlossaryName(entry: { category?: string; termJa: string }) {
  return (
    isGlossaryNameCategory(entry.category) &&
    !(entry.category === 'place' && entry.termJa.trim().endsWith('防衛戦'))
  );
}

/** Alternative renderings gathered for review, separate from the selected termKo. */
export interface GlossarySuggestionEvidence {
  termKo: string;
  reading: string | null;
  notes: string | null;
  sourceEpisodeNumber: number | null;
  provenanceTranslationId: string | null;
  confidence: number | null;
  modelName?: string;
  source?: GlossaryOfficialSource;
}

export interface ConfirmedTranslationTerm {
  id?: string;
  placeBaseId?: string | null;
  termJa: string;
  termKo: string;
  category: string;
  importance: number;
  reading?: string | null;
  notes?: string | null;
}

export interface GlossaryOfficialSource {
  url: string;
  title: string;
  termKo: string;
  checkedAt: string;
}

export interface GlossaryOccurrence {
  episodeId: string;
  episodeNumber: number;
  sourceChecksum: string | null;
  line: number;
  ja: string;
  ko?: string;
  previousJa?: string;
  nextJa?: string;
  ruby?: string;
  translationId?: string;
}

export interface GlossarySourceEvidence {
  occurrences: GlossaryOccurrence[];
  review?: {
    runId?: string;
    proposed?: boolean;
    searchAttempted?: boolean;
    modelName: string;
    decision: 'keep' | 'needs_review' | 'trivial' | 'duplicate';
    reason?: string;
    source?: GlossaryOfficialSource;
  };
}
