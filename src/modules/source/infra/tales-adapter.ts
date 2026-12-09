import { createHash } from 'node:crypto';
import { load } from 'cheerio';
import { z } from 'zod';
import { RANKING_BROWSE_LIMIT } from '../domain/ranking-limits';
import { extractNormalizedParagraphText } from '../domain/ruby-normalizer';
import {
  SourceHttpError,
  type SourceAdapter,
  type NovelMetadata,
  type TocEntry,
} from '../domain/source-adapter';
import {
  buildTalesWorkUrl,
  matchTalesId,
  matchTalesUrl,
  parseTalesPath,
  talesRankingUrl,
} from '../domain/tales-url';

const rankingSort = {
  daily: 'DAILY_RANKING',
  weekly: 'WEEKLY_RANKING',
  monthly: 'MONTHLY_RANKING',
  entire: 'TOTAL_RANKING',
} as const;
const supportedPeriods = ['daily', 'weekly', 'monthly', 'entire'] as const;
const userAgent = 'ShosetuReader/0.1';

const rankingQuery = `
  query PublicRanking($input: WorkSearchInput!, $first: Int!, $after: String) {
    searchWorks(input: $input, first: $first, after: $after) {
      edges {
        node {
          slug title introduction latestEpisodePublishedAt isCompleted episodeCount
          creator { noteUserInfo { urlname nickname } }
        }
      }
      pageInfo { endCursor hasNextPage }
    }
  }
`;

const rankingResponse = z.object({
  data: z.object({
    searchWorks: z.object({
      edges: z.array(
        z.object({
          node: z.object({
            slug: z.string(),
            title: z.string().min(1),
            introduction: z.string().nullish(),
            latestEpisodePublishedAt: z.number().nullish(),
            isCompleted: z.boolean(),
            episodeCount: z.number().int().nonnegative(),
            creator: z.object({
              noteUserInfo: z.object({ urlname: z.string(), nickname: z.string() }),
            }),
          }),
        })
      ),
      pageInfo: z.object({ endCursor: z.string().nullable(), hasNextPage: z.boolean() }),
    }),
  }),
});

function publicationTime(value?: string | number | null) {
  if (value == null) return null;
  const timestamp =
    typeof value === 'string' && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(value)
      ? value.replace(' ', 'T') + '+09:00'
      : value;
  const date = new Date(timestamp);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

async function fetchHtml(url: string) {
  const response = await fetch(url, {
    headers: { 'User-Agent': userAgent },
    redirect: 'error',
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok)
    throw new SourceHttpError(`Tales page returned HTTP ${response.status}`, response.status);
  return response.text();
}

function readWork(html: string, requestedId: string) {
  const $ = load(html);
  const id = matchTalesUrl($('meta[property="og:url"]').attr('content') ?? '') ?? requestedId;
  const title = $('main h1').first().text().trim();
  if (!title) throw new Error('Tales work title not found');
  const handle = id.split('/')[0];
  const authorName =
    $('[data-sentry-component="WorkCreatorProfile"] a')
      .filter((_index, element) => $(element).attr('href') === `/${handle}`)
      .map((_index, element) => $(element).text().trim())
      .get()
      .find(Boolean) ?? '';
  const seen = new Set<string>();
  const toc: TocEntry[] = [];
  const published: string[] = [];
  $('[data-sentry-component="TableOfContents"] [data-sentry-component="TableOfContentItem"]').each(
    (_index, element) => {
      const link = $(element).find('a[href*="/episodes/"]').first();
      const path = parseTalesPath(link.attr('href') ?? '');
      if (path?.id !== id || !path.episodeId || seen.has(path.episodeId)) return;
      seen.add(path.episodeId);
      const chapterTitle = link.find('span > span').first().text().trim();
      const timestamp = publicationTime(link.find('time').attr('datetime'));
      if (timestamp) published.push(timestamp);
      toc.push({
        episodeNumber: toc.length + 1,
        sourceEpisodeId: path.episodeId,
        sourceUrl: `${buildTalesWorkUrl(id)}/episodes/${path.episodeId}`,
        title: chapterTitle,
      });
    }
  );
  const stats = $('[data-sentry-component="WorkStats"] li')
    .map((_index, element) => $(element).text().trim())
    .get();
  const count = stats.map((stat) => /^([\d,]+)話$/.exec(stat)).find(Boolean)?.[1];
  const totalEpisodes = count ? Number(count.replaceAll(',', '')) : toc.length;
  if (toc.length < totalEpisodes)
    throw new Error('Tales work returned an incomplete table of contents');
  published.sort();
  const metadata: NovelMetadata = {
    id,
    title,
    authorName,
    summary: $('[data-sentry-component="WorkIntroduction"]').text().trim(),
    firstPublishedAt: published[0] ?? null,
    lastUpdatedAt: published.at(-1) ?? null,
    isCompleted: stats.includes('完結'),
    totalEpisodes,
    totalLength: null,
    novelUpdatedAt: null,
    raw: { id, totalEpisodes },
  };
  return { metadata, toc };
}

function parseEpisode(html: string) {
  const $ = load(html);
  const article = $('article[data-sentry-component="EpisodeDetail"]');
  const title = article.find('header h1').first().text().trim();
  const body = article.find('[data-sentry-component="EpisodeBody"] > div').first();
  if (!title || !body.length) throw new Error('Tales episode body not found');
  const blocks = body
    .find('p,h2,h3,li,blockquote')
    .filter((_index, element) => !$(element).find('p,h2,h3,li,blockquote').length);
  const rawParagraphs: string[] = [];
  const lines: string[] = [];
  const checksumLines: string[] = [];
  blocks.each((_index, element) => {
    const paragraph = $(element).clone();
    paragraph.find('script,style,noscript').remove();
    const breaks = paragraph.find('br');
    if (!paragraph.text().trim() && breaks.length === 1) breaks.remove();
    else breaks.replaceWith('\n');
    const node = $('<p>').append(paragraph.contents());
    if (!node[0]) return;
    rawParagraphs.push($.html(node));
    lines.push(extractNormalizedParagraphText($, node[0]));
    checksumLines.push(node.text());
  });
  const normalizedText = lines.join('\n');
  if (!normalizedText.trim()) throw new Error('Tales episode has no readable text');
  return {
    title,
    rawHtml: rawParagraphs.join('\n'),
    normalizedText,
    checksum: createHash('sha256').update(checksumLines.join('\n')).digest('hex').slice(0, 16),
    prefaceText: null,
    afterwordText: null,
  };
}

export const talesAdapter: SourceAdapter = {
  site: 'tales',
  isAdult: false,
  supportedPeriods,
  matchUrl: matchTalesUrl,
  matchBareId: matchTalesId,
  buildNovelUrl: buildTalesWorkUrl,
  buildEpisodeUrl: (id, episode) =>
    `${buildTalesWorkUrl(id)}/episodes/${encodeURIComponent(episode.sourceEpisodeId)}`,
  async fetchNovelMetadata(id) {
    return readWork(await fetchHtml(buildTalesWorkUrl(id)), id).metadata;
  },
  async fetchEpisodeList(id) {
    return readWork(await fetchHtml(buildTalesWorkUrl(id)), id).toc;
  },
  async fetchEpisodeContent(id, episode) {
    return parseEpisode(await fetchHtml(this.buildEpisodeUrl(id, episode)));
  },
  async fetchRanking(period, limit) {
    const sortBy = rankingSort[period as keyof typeof rankingSort];
    if (!sortBy) throw new Error(`Tales does not support ${period} rankings`);
    const target = Math.min(limit, RANKING_BROWSE_LIMIT);
    const signal = AbortSignal.timeout(7_500);
    const items: NovelMetadata[] = [];
    const seen = new Set<string>();
    let after: string | undefined;
    while (items.length < target) {
      const response = await fetch(talesRankingUrl, {
        method: 'POST',
        headers: {
          'User-Agent': userAgent,
          'Content-Type': 'application/json',
          Accept: 'application/graphql-response+json, application/json',
        },
        body: JSON.stringify({
          query: rankingQuery,
          variables: { input: { sortBy }, first: Math.min(50, target - items.length), after },
        }),
        signal,
        redirect: 'error',
      });
      if (!response.ok)
        throw new SourceHttpError(
          `Tales rankings returned HTTP ${response.status}`,
          response.status
        );
      const result = rankingResponse.safeParse(await response.json());
      if (!result.success) throw new Error('Tales returned an invalid ranking response');
      const { edges, pageInfo } = result.data.data.searchWorks;
      for (const { node } of edges) {
        const { urlname, nickname } = node.creator.noteUserInfo;
        const id = `${urlname}/${node.slug}`;
        if (!matchTalesId(id)) throw new Error('Tales returned an invalid ranked work ID');
        if (seen.has(id)) continue;
        seen.add(id);
        items.push({
          id,
          title: node.title,
          authorName: nickname,
          summary: node.introduction ?? '',
          firstPublishedAt: null,
          lastUpdatedAt: publicationTime(node.latestEpisodePublishedAt),
          isCompleted: node.isCompleted,
          totalEpisodes: node.episodeCount,
          totalLength: null,
          novelUpdatedAt: null,
          raw: node,
        });
      }
      if (
        !pageInfo.hasNextPage ||
        edges.length === 0 ||
        !pageInfo.endCursor ||
        pageInfo.endCursor === after
      )
        break;
      after = pageInfo.endCursor;
    }
    return items.slice(0, target);
  },
};
