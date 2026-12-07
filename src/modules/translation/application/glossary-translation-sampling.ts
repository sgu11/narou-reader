export interface GlossaryTranslationCandidate {
  episodeId: string;
  translationId: string;
  isCanonical: boolean;
  completedAt?: Date | null;
  createdAt?: Date | null;
}

export function selectCanonicalGlossaryRows<T extends GlossaryTranslationCandidate>(
  rows: T[],
  limit = Number.POSITIVE_INFINITY,
): T[] {
  const sorted = [...rows].sort((left, right) => {
    if (left.isCanonical !== right.isCanonical) return left.isCanonical ? -1 : 1;
    const completed = timestamp(right.completedAt) - timestamp(left.completedAt);
    if (completed !== 0) return completed;
    const created = timestamp(right.createdAt) - timestamp(left.createdAt);
    if (created !== 0) return created;
    return left.translationId.localeCompare(right.translationId);
  });

  const seenEpisodes = new Set<string>();
  const selected: T[] = [];
  for (const row of sorted) {
    if (seenEpisodes.has(row.episodeId)) continue;
    seenEpisodes.add(row.episodeId);
    selected.push(row);
    if (selected.length >= limit) break;
  }
  return selected;
}

function timestamp(value: Date | null | undefined): number {
  return value?.getTime() ?? 0;
}
