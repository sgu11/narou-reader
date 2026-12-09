import { getCachedRanking } from '@/lib/ranking-cache';
import { getRankingSections, type RankingSectionOptions } from './get-ranking-sections';

export function getCachedRankingSections(options: RankingSectionOptions) {
  const { scope, period, limit, ctx } = options;
  const audience = ctx?.adultContentEnabled ? 'adult' : 'sfw';
  return getCachedRanking(`sections-with-synopses:${scope}:${period}:${limit}:${audience}`, () =>
    getRankingSections(options)
  );
}
