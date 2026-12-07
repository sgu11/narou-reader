export function readerHref(
  episodeId: string,
  { primary, compare, review }: { primary?: string; compare?: string; review?: string }
) {
  const params = new URLSearchParams();
  if (primary) params.set('primary', primary);
  if (compare) params.set('compare', compare);
  if (review) params.set('review', review);
  return `/reader/${episodeId}${params.size ? `?${params}` : ''}`;
}
