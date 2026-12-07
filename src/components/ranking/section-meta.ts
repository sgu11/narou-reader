export function formatSectionMeta(
  section: {
    meta?: {
      lastFetchedAt: string | null;
      latencyMs: number | null;
      cacheHit: boolean | null;
      upstreamStatus: number | null;
    } | null;
  },
  sourceLabel: string,
): string {
  const meta = section.meta;
  if (!meta || (!meta.lastFetchedAt && meta.latencyMs == null)) {
    return sourceLabel;
  }
  const parts: string[] = [];
  if (meta.lastFetchedAt) {
    const fetchedAt = Date.parse(meta.lastFetchedAt);
    if (!Number.isNaN(fetchedAt)) {
      const ageSeconds = Math.max(0, Math.round((Date.now() - fetchedAt) / 1000));
      parts.push(meta.cacheHit ? `cached ${formatAge(ageSeconds)} ago` : "just now");
    }
  }
  if (meta.latencyMs != null) {
    parts.push(formatLatency(meta.latencyMs));
  }
  return parts.join(" · ");
}

export function formatAge(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  return `${hours}h`;
}

export function formatLatency(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(2)}s`;
}
