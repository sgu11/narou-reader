export function stratifiedEpisodeSample<T extends { episodeNumber: number }>(
  rows: T[],
  max = 10,
): T[] {
  if (rows.length === 0) return [];
  const sorted = [...rows].sort((a, b) => a.episodeNumber - b.episodeNumber);
  const limit = Number.isFinite(max) ? Math.max(1, Math.floor(max)) : sorted.length;
  if (sorted.length <= limit) return sorted;

  const n = sorted.length;
  const pickIndexes = new Set<number>();

  if (limit < 8) {
    if (limit === 1) {
      pickIndexes.add(Math.floor((n - 1) / 2));
    } else {
      for (let slot = 0; slot < limit; slot += 1) {
        pickIndexes.add(Math.round((slot * (n - 1)) / (limit - 1)));
      }
    }
  } else {
    for (let index = 0; index < Math.min(3, n); index += 1) pickIndexes.add(index);
    pickIndexes.add(Math.floor(n * 0.3));
    pickIndexes.add(Math.floor(n * 0.6));
    for (let index = Math.max(0, n - 3); index < n; index += 1) pickIndexes.add(index);
  }

  for (let slot = 0; pickIndexes.size < limit && slot < limit; slot += 1) {
    const divisor = Math.max(1, limit - 1);
    pickIndexes.add(Math.round((slot * (n - 1)) / divisor));
  }
  for (let index = 0; pickIndexes.size < limit && index < n; index += 1) {
    pickIndexes.add(index);
  }

  return [...pickIndexes]
    .sort((left, right) => left - right)
    .slice(0, limit)
    .map((index) => sorted[index]!);
}
