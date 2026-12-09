import { RANKING_BROWSE_LIMIT } from '../domain/ranking-limits';
import * as cheerio from 'cheerio';
import { createHash } from 'crypto';
import { SourceHttpError } from '../domain/source-adapter';
import type {
  EpisodeContent,
  EpisodeRef,
  NovelMetadata,
  RankingPeriod,
  SourceAdapter,
  TocEntry,
} from '../domain/source-adapter';
import { parseAlphaPolisBody } from './alphapolis-body-parser';

const NOVEL_HOST = 'https://www.alphapolis.co.jp';
const BROWSER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
  'Accept-Language': 'ja,en-US;q=0.9,en;q=0.8',
  'Accept-Encoding': 'gzip, deflate, br',
};
const URL_HOST = 'alphapolis.co.jp';

const SUPPORTED_PERIODS: readonly RankingPeriod[] = ['hot'];

const COMPOSITE_ID_PATTERN = /^(\d+)\/(\d+)$/;
const URL_PATTERN = /^https?:\/\/(?:www\.)?alphapolis\.co\.jp\/novel\/(\d+)\/(\d+)/i;

function buildNovelUrl(id: string) {
  return `${NOVEL_HOST}/novel/${id}`;
}

function buildEpisodeUrl(id: string, ep: { sourceEpisodeId: string }) {
  return `${NOVEL_HOST}/novel/${id}/episode/${ep.sourceEpisodeId}`;
}

interface AlphaPolisCoverData {
  content: {
    id: number;
    title: string;
    user: { name: string };
  };
  chapterEpisodes: Array<{
    title: string | null;
    chapterId: number | null;
    episodes: Array<{
      episodeNo: number;
      url: string;
      mainTitle: string;
      isPublic: boolean;
      dispOrder: number;
      upTime?: string;
      counterText?: string;
    }>;
  }>;
}

function extractCoverData(html: string): AlphaPolisCoverData {
  const match = html.match(/<script[^>]*id="app-cover-data"[^>]*>([\s\S]*?)<\/script>/);
  if (!match) {
    throw new Error('alphapolis: app-cover-data script tag not found');
  }
  return JSON.parse(match[1].trim()) as AlphaPolisCoverData;
}

interface WorkPageInfo {
  cover: AlphaPolisCoverData;
  summary: string;
  isCompleted: boolean | null;
}

export function parseWorkPage(html: string): WorkPageInfo {
  const cover = extractCoverData(html);
  const $ = cheerio.load(html);

  const summary = $('.p-content-info__abstract, .content-info .abstract, .abstract')
    .first()
    .text()
    .trim();

  let isCompleted: boolean | null = null;
  $('.content-status').each((_i, el) => {
    const text = $(el).text().trim();
    if (text === '完結') isCompleted = true;
    if (text === '連載中') isCompleted = false;
  });

  return { cover, summary, isCompleted };
}

interface EpisodePageContext {
  token: string;
  csrfToken: string;
  cookies: string;
  title: string;
}

async function fetchEpisodeContext(url: string): Promise<EpisodePageContext> {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(20_000),
    headers: BROWSER_HEADERS,
  });
  if (!res.ok) {
    throw new Error(`alphapolis: GET ${url} returned ${res.status}`);
  }
  const html = await res.text();
  return parseEpisodePageContext(html, res.headers.get('set-cookie') ?? '');
}

export function parseEpisodePageContext(html: string, rawCookies: string): EpisodePageContext {
  const tokenMatch = html.match(/'token':\s*'([a-f0-9]{20,})'/);
  if (!tokenMatch) {
    throw new Error('alphapolis: episode body token not found in episode page');
  }
  const csrfMatch = html.match(/X-CSRF-TOKEN['":\s]+['"]([A-Za-z0-9]{20,})['"]/);
  if (!csrfMatch) {
    throw new Error('alphapolis: CSRF token not found in episode page');
  }
  const $ = cheerio.load(html);
  const title = $('.episode-title').first().text().trim();

  // Node fetch combines Set-Cookie values in headers.get().
  // Cookie attributes can also contain commas.
  const cookies = rawCookies
    .split(/,(?=[^ ]+=)/)
    .map((c) => c.split(';')[0].trim())
    .filter(Boolean)
    .join('; ');

  return {
    token: tokenMatch[1],
    csrfToken: csrfMatch[1],
    cookies,
    title,
  };
}

async function fetchEpisodeBody(
  episodeId: number,
  ctx: EpisodePageContext,
  refererUrl: string
): Promise<string> {
  // AlphaPolis rejects the body POST unless it carries the episode page's body token,
  // CSRF token and session cookie.
  const body = new URLSearchParams({
    episode: String(episodeId),
    token: ctx.token,
  });
  const res = await fetch(`${NOVEL_HOST}/novel/episode_body`, {
    method: 'POST',
    signal: AbortSignal.timeout(20_000),
    headers: {
      ...BROWSER_HEADERS,
      'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
      'X-CSRF-TOKEN': ctx.csrfToken,
      'X-Requested-With': 'XMLHttpRequest',
      Referer: refererUrl,
      Cookie: ctx.cookies,
    },
    body: body.toString(),
  });
  if (!res.ok) {
    throw new Error(`alphapolis: POST /novel/episode_body returned ${res.status}`);
  }
  return res.text();
}

export function parseRankingPage(html: string, limit: number): NovelMetadata[] {
  const $ = cheerio.load(html);
  const items: NovelMetadata[] = [];
  const seen = new Set<string>();

  const rankedLinks = $(
    '.p-hot-ranking__contents > .c-content .c-content__title a, ' +
      '.section.novels:has(> .head.is-rank) .content-title .title a'
  );
  rankedLinks.each((_i, el) => {
    if (items.length >= limit) return false;
    const href = $(el).attr('href') ?? '';
    const m = href.match(/\/novel\/(\d+)\/(\d+)(?:\b|\/?$)/);
    if (!m) return;
    const composite = `${m[1]}/${m[2]}`;
    if (seen.has(composite)) return;
    const title = $(el).text().trim();
    if (!title) return;
    seen.add(composite);
    items.push({
      id: composite,
      title,
      authorName: '',
      summary: $(el)
        .closest('.c-content, .section.novels')
        .find('.c-content__abstract, .abstract')
        .first()
        .text()
        .trim(),
      firstPublishedAt: null,
      lastUpdatedAt: null,
      isCompleted: null,
      totalEpisodes: null,
      totalLength: null,
      novelUpdatedAt: null,
      raw: { source: 'ranking', href },
    });
  });

  return items;
}

export const alphapolisAdapter: SourceAdapter = {
  site: 'alphapolis',
  isAdult: false,
  supportedPeriods: SUPPORTED_PERIODS,

  matchUrl(input) {
    const trimmed = input.trim();
    if (!trimmed.toLowerCase().includes(URL_HOST)) return null;
    const m = trimmed.match(URL_PATTERN);
    return m ? `${m[1]}/${m[2]}` : null;
  },

  matchBareId(input) {
    const trimmed = input.trim();
    return COMPOSITE_ID_PATTERN.test(trimmed) ? trimmed : null;
  },

  buildNovelUrl,

  buildEpisodeUrl(id, ep) {
    return buildEpisodeUrl(id, ep);
  },

  async fetchNovelMetadata(id): Promise<NovelMetadata> {
    const res = await fetch(buildNovelUrl(id), {
      signal: AbortSignal.timeout(20_000),
      headers: BROWSER_HEADERS,
    });
    if (!res.ok) {
      throw new Error(`alphapolis: GET work ${id} returned ${res.status}`);
    }
    const html = await res.text();
    const { cover, summary, isCompleted } = parseWorkPage(html);
    const totalEpisodes = cover.chapterEpisodes.reduce((sum, ch) => sum + ch.episodes.length, 0);
    return {
      id,
      title: cover.content.title.trim(),
      authorName: cover.content.user.name,
      summary,
      firstPublishedAt: null,
      lastUpdatedAt: null,
      isCompleted,
      totalEpisodes,
      totalLength: null,
      novelUpdatedAt: null,
      raw: cover,
    };
  },

  async fetchEpisodeList(id): Promise<TocEntry[]> {
    const res = await fetch(buildNovelUrl(id), {
      signal: AbortSignal.timeout(20_000),
      headers: BROWSER_HEADERS,
    });
    if (!res.ok) {
      throw new Error(`alphapolis: GET work ${id} returned ${res.status}`);
    }
    const html = await res.text();
    const { cover } = parseWorkPage(html);

    const entries: TocEntry[] = [];
    let counter = 1;
    for (const chapter of cover.chapterEpisodes) {
      for (const ep of chapter.episodes) {
        if (!ep.isPublic) continue;
        entries.push({
          episodeNumber: counter++,
          sourceEpisodeId: String(ep.episodeNo),
          title: ep.mainTitle,
          sourceUrl: `${NOVEL_HOST}${ep.url}`,
          sourceUpdatedAt: ep.upTime ?? null,
        });
      }
    }
    return entries;
  },

  async fetchEpisodeContent(id, ep: EpisodeRef): Promise<EpisodeContent> {
    const url = buildEpisodeUrl(id, ep);
    const ctx = await fetchEpisodeContext(url);
    const fragment = await fetchEpisodeBody(Number(ep.sourceEpisodeId), ctx, url);
    const { paragraphs, normalizedText } = parseAlphaPolisBody(fragment);
    const checksum = createHash('sha256').update(normalizedText).digest('hex').slice(0, 16);
    return {
      title: ctx.title || '',
      rawHtml: paragraphs.map((p) => `<p>${p.replace(/\n/g, '<br/>')}</p>`).join('\n'),
      normalizedText,
      checksum,
      prefaceText: null,
      afterwordText: null,
    };
  },

  async fetchRanking(period, limit) {
    if (period !== 'hot') {
      throw new Error(`alphapolis: only "hot" ranking is supported (got ${period})`);
    }
    const url = `${NOVEL_HOST}/novel/ranking/hot`;
    const res = await fetch(url, {
      signal: AbortSignal.timeout(20_000),
      headers: BROWSER_HEADERS,
    });
    if (!res.ok) {
      throw new SourceHttpError(`alphapolis: ranking fetch returned ${res.status}`, res.status);
    }
    const html = await res.text();
    return parseRankingPage(html, Math.min(limit, RANKING_BROWSE_LIMIT));
  },
};
