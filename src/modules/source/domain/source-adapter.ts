export type SourceSite = 'syosetu' | 'nocturne' | 'kakuyomu' | 'alphapolis' | 'tales';

export type RankingPeriod =
  'daily' | 'weekly' | 'monthly' | 'quarterly' | 'yearly' | 'entire' | 'hot';

export class SourceHttpError extends Error {
  constructor(
    message: string,
    public readonly statusCode?: number
  ) {
    super(message);
    this.name = 'SourceHttpError';
  }
}

export interface EpisodeRef {
  episodeNumber: number;
  /**
   * The decimal episode ordinal on Syosetu, Nocturne and AlphaPolis, or the opaque
   * TOC ID on Kakuyomu and Tales.
   */
  sourceEpisodeId: string;
}

export interface TocEntry {
  episodeNumber: number;
  sourceEpisodeId: string;
  title: string;
  sourceUrl: string;
  /**
   * Only populated for sources with per-episode timestamps. A matching timestamp permits
   * skipping the body fetch.
   */
  sourceUpdatedAt?: string | null;
}

export interface NovelMetadata {
  id: string;
  title: string;
  authorName: string;
  summary: string;
  firstPublishedAt: string | null;
  lastUpdatedAt: string | null;
  isCompleted: boolean | null;
  totalEpisodes: number | null;
  totalLength: number | null;
  novelUpdatedAt: string | null;
  raw: unknown;
}

export interface EpisodeContent {
  title: string;
  rawHtml: string;
  normalizedText: string;
  checksum: string;
  prefaceText: string | null;
  afterwordText: string | null;
}

export interface SourceAdapter {
  readonly site: SourceSite;
  readonly isAdult: boolean;
  readonly supportedPeriods: readonly RankingPeriod[];

  matchUrl(input: string): string | null;
  matchBareId(input: string): string | null;

  buildNovelUrl(id: string): string;
  buildEpisodeUrl(id: string, ep: EpisodeRef): string;

  fetchNovelMetadata(id: string): Promise<NovelMetadata>;
  fetchEpisodeList(id: string): Promise<TocEntry[]>;
  fetchEpisodeContent(id: string, ep: EpisodeRef): Promise<EpisodeContent>;
  fetchRanking(period: RankingPeriod, limit: number): Promise<NovelMetadata[]>;
}
