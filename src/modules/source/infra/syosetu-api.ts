import { RANKING_BROWSE_LIMIT } from '../domain/ranking-limits';
import { z } from 'zod';
import { SourceHttpError } from '../domain/source-adapter';

const DEFAULT_API_BASE = 'https://api.syosetu.com/novelapi/api/';
const USER_AGENT = 'ShosetuReader/0.1';

const OUTPUT_FIELDS = 't-n-w-s-gf-ga-e-nu-gl-l';

export interface SyosetuFetchConfig {
  apiBase?: string;
  cookieHeader?: string;
}

const DEFAULT_CONFIG: Required<Pick<SyosetuFetchConfig, 'apiBase'>> = {
  apiBase: DEFAULT_API_BASE,
};

function resolveConfig(
  config?: SyosetuFetchConfig
): Required<Pick<SyosetuFetchConfig, 'apiBase'>> & SyosetuFetchConfig {
  return { ...DEFAULT_CONFIG, ...(config ?? {}) };
}

function buildHeaders(cookieHeader?: string): Record<string, string> {
  const headers: Record<string, string> = { 'User-Agent': USER_AGENT };
  if (cookieHeader) headers.Cookie = cookieHeader;
  return headers;
}

export type RankingPeriod = 'daily' | 'weekly' | 'monthly' | 'quarterly';

const RANKING_ORDER_MAP: Record<RankingPeriod, string> = {
  daily: 'dailypoint',
  weekly: 'weeklypoint',
  monthly: 'monthlypoint',
  quarterly: 'quarterpoint',
};

const syosetuNovelSchema = z.object({
  title: z.string(),
  ncode: z.string(),
  writer: z.string(),
  story: z.string(),
  general_firstup: z.string(),
  general_lastup: z.string(),
  end: z.number(),
  general_all_no: z.number(),
  length: z.number(),
  novelupdated_at: z.string(),
});

type SyosetuNovelRaw = z.infer<typeof syosetuNovelSchema>;

export interface SyosetuNovelMetadata {
  ncode: string;
  title: string;
  authorName: string;
  summary: string;
  firstPublishedAt: string;
  lastUpdatedAt: string;
  isCompleted: boolean;
  totalEpisodes: number;
  totalLength: number;
  novelUpdatedAt: string;
  raw: SyosetuNovelRaw;
}

export class SyosetuApiError extends SourceHttpError {
  constructor(message: string, statusCode?: number) {
    super(message, statusCode);
    this.name = 'SyosetuApiError';
  }
}

function adaptRow(rawNovel: SyosetuNovelRaw): SyosetuNovelMetadata {
  return {
    ncode: rawNovel.ncode.toLowerCase(),
    title: rawNovel.title,
    authorName: rawNovel.writer,
    summary: rawNovel.story,
    firstPublishedAt: rawNovel.general_firstup,
    lastUpdatedAt: rawNovel.general_lastup,
    isCompleted: rawNovel.end === 0 && rawNovel.general_all_no > 0,
    totalEpisodes: rawNovel.general_all_no,
    totalLength: rawNovel.length,
    novelUpdatedAt: rawNovel.novelupdated_at,
    raw: rawNovel,
  };
}

export async function fetchNovelMetadata(
  ncode: string,
  config?: SyosetuFetchConfig
): Promise<SyosetuNovelMetadata> {
  const cfg = resolveConfig(config);
  const url = new URL(cfg.apiBase);
  url.searchParams.set('ncode', ncode.toLowerCase());
  url.searchParams.set('of', OUTPUT_FIELDS);
  url.searchParams.set('out', 'json');
  url.searchParams.set('lim', '1');

  const res = await fetch(url.toString(), {
    signal: AbortSignal.timeout(20_000),
    headers: buildHeaders(cfg.cookieHeader),
  });

  if (!res.ok) {
    throw new SyosetuApiError(`Syosetu API returned ${res.status}`, res.status);
  }

  const json = await res.json();

  if (!Array.isArray(json) || json.length < 2) {
    throw new SyosetuApiError(
      `Novel not found for ncode: ${ncode}. The Syosetu API returned no results.`
    );
  }

  // Syosetu puts allcount before the novel rows. https://dev.syosetu.com/man/api/
  return adaptRow(syosetuNovelSchema.parse(json[1]));
}

export async function fetchRanking(
  period: RankingPeriod = 'daily',
  limit: number = 20,
  config?: SyosetuFetchConfig
): Promise<SyosetuNovelMetadata[]> {
  const cfg = resolveConfig(config);
  const order = RANKING_ORDER_MAP[period];
  const url = new URL(cfg.apiBase);
  url.searchParams.set('order', order);
  // Syosetu type=r selects serialized works. https://dev.syosetu.com/man/api/
  url.searchParams.set('type', 'r');
  url.searchParams.set('of', OUTPUT_FIELDS);
  url.searchParams.set('out', 'json');
  url.searchParams.set('lim', String(Math.min(limit, RANKING_BROWSE_LIMIT)));

  const res = await fetch(url.toString(), {
    signal: AbortSignal.timeout(20_000),
    headers: buildHeaders(cfg.cookieHeader),
  });

  if (!res.ok) {
    throw new SyosetuApiError(`Syosetu ranking API returned ${res.status}`, res.status);
  }

  const json = await res.json();

  if (!Array.isArray(json) || json.length < 2) {
    return [];
  }

  const results: SyosetuNovelMetadata[] = [];
  for (let i = 1; i < json.length; i++) {
    const parsed = syosetuNovelSchema.safeParse(json[i]);
    if (parsed.success) {
      results.push(adaptRow(parsed.data));
    }
  }

  return results;
}
